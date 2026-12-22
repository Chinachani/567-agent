import type { AgentApproval, RequestAgentApproval } from "./approval.js";
import type { AgentEvent } from "./contracts.js";
import { AgentRequestRejected, type JsonRpcLineClient, toError, type WireRecord } from "./process.js";
import type { AgentTurnUsage } from "./usage.js";

export interface ExternalTurnResult {
	readonly status: "completed" | "failed" | "cancelled" | "unconfirmed";
	readonly text?: string;
	readonly usage?: AgentTurnUsage;
	readonly errorMessage?: string;
	readonly errorCode?: "session_writer_conflict";
	readonly resumable?: false;
}

export interface AgentTurnObserver {
	readonly signal: AbortSignal;
	readonly timeoutMs: number;
	readonly emit: (event: AgentEvent) => void;
	readonly onAdmitted?: (receipt: string) => void;
	readonly onStatus?: (status: "running" | "waiting_user" | "waiting_external") => void;
}

export function writerConflictCode(error: unknown): "session_writer_conflict" | undefined {
	if (error instanceof Error && "agentErrorCode" in error && error.agentErrorCode === "session_writer_conflict") {
		return error.agentErrorCode;
	}
}

export interface ExternalAgentSession {
	readonly externalSessionId: string;
	readonly model?: string;
	prompt(prompt: string, observer: AgentTurnObserver): Promise<ExternalTurnResult>;
	close(): Promise<void>;
}

export interface TurnHooks {
	start(admit: (receipt: string) => void): Promise<string>;
	update(frame: WireRecord, receipt: string): boolean;
	interrupt(receipt: string): Promise<unknown>;
	result(): ExternalTurnResult;
	readonly killOnCancel?: boolean;
	readonly approvals?: {
		request: RequestAgentApproval;
		resolve(method: string, params: WireRecord, receipt: string): AgentApproval | undefined;
	};
	settledOnAdmission?(): boolean;
}

const MAX_EARLY_FRAME_CHARS = 2 * 1024 * 1024;
const INTERRUPT_TIMEOUT_MS = 5_000;

/** Subscribe before submission. Replay early frames only after obtaining the correlation receipt. */
export async function runTurn(
	client: JsonRpcLineClient,
	observer: AgentTurnObserver,
	hooks: TurnHooks,
): Promise<ExternalTurnResult> {
	const buffered: WireRecord[] = [];
	let bufferedChars = 0;
	let receipt: string | undefined;
	let terminal = false;
	let stopApprovals: (() => void) | undefined;
	let settle!: () => void;
	const completion = new Promise<void>((resolve) => {
		settle = resolve;
	});
	let cancel!: () => void;
	const cancelled = new Promise<void>((resolve) => {
		cancel = resolve;
	});
	const onAbort = () => {
		stopApprovals?.();
		cancel();
	};
	const applyFrame = (frame: WireRecord, id: string) => {
		if (!terminal && hooks.update(frame, id)) {
			terminal = true;
			stopApprovals?.();
			settle();
		}
	};
	const admit = (id: string) => {
		if (receipt !== undefined) return;
		observer.onAdmitted?.(id);
		receipt = id;
		for (const frame of buffered) applyFrame(frame, id);
		buffered.length = 0;
	};
	const unsubscribe = client.onFrame((frame) => {
		if (receipt !== undefined) applyFrame(frame, receipt);
		else {
			bufferedChars += JSON.stringify(frame).length;
			if (bufferedChars > MAX_EARLY_FRAME_CHARS)
				throw new Error("Too much external agent output before prompt receipt");
			buffered.push(frame);
		}
	});
	observer.signal.addEventListener("abort", onAbort, { once: true });
	try {
		if (observer.signal.aborted) return { status: "cancelled", resumable: false };
		const approvals = hooks.approvals;
		if (approvals) {
			stopApprovals = client.watchApprovals(
				(method, params) => (receipt === undefined ? undefined : approvals.resolve(method, params, receipt)),
				approvals.request,
				observer.timeoutMs,
			);
		}
		const admission = await Promise.race([
			hooks.start(admit).then((id) => ({ id })),
			cancelled.then(() => undefined),
		]);
		const admittedId = receipt ?? admission?.id;
		if (!admittedId) {
			await client.kill();
			return { status: "unconfirmed", errorMessage: "Stopped the process before it confirmed prompt admission" };
		}
		admit(admittedId);
		if (terminal || hooks.settledOnAdmission?.()) return hooks.result();
		const end = await client.untilExit(
			Promise.race([completion.then(() => "terminal"), cancelled.then(() => "cancel")]),
			observer.timeoutMs,
			"External agent turn",
		);
		if (end === "cancel" && !terminal) {
			if (hooks.killOnCancel) {
				await client.kill();
				return {
					status: "unconfirmed",
					text: hooks.result().text,
					errorMessage: "Stopped the client connection without a protocol cancellation receipt",
				};
			}
			await client.untilExit(
				Promise.race([completion, hooks.interrupt(admittedId).then(() => completion)]),
				INTERRUPT_TIMEOUT_MS,
				"External agent interrupt",
			);
		}
		return hooks.result();
	} catch (error) {
		if (terminal) return hooks.result();
		const errorCode = writerConflictCode(error);
		return {
			status:
				receipt === undefined &&
				buffered.length === 0 &&
				(error instanceof AgentRequestRejected || errorCode !== undefined)
					? "failed"
					: "unconfirmed",
			text: hooks.result().text,
			resumable: false,
			errorMessage: toError(error).message,
			errorCode,
		};
	} finally {
		stopApprovals?.();
		unsubscribe();
		observer.signal.removeEventListener("abort", onAbort);
	}
}

export function appendOutput(current: string, delta: string): string {
	return (current + delta).slice(0, 64 * 1024);
}
