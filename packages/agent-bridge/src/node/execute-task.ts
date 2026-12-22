import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	type SubagentChildHandle,
	SubagentCoordinator,
	type SubagentDeliveryMarker,
	SubagentTypeRegistry,
} from "@567agent/runtime-subagents";
import {
	type AgentApprovalRequest,
	type AgentEvent,
	buildAgentProcess,
	type ExternalTurnResult,
	type LineProcess,
	type LocalAgentClientId,
	type OpenExternalAgentOptions,
	openExternalAgentSession,
	type SequencedAgentEvent,
} from "../index.js";
import { writerConflictCode } from "../turn.js";
import { spawnAgentLineProcess } from "./node-line-process.js";
import { type AgentAttempt, type AgentTaskStore, nativeRecovery } from "./task-store.js";

interface ExecuteOptions {
	readonly client: LocalAgentClientId;
	readonly cwd: string;
	readonly dshProvider?: string;
	readonly dshModel?: string;
	readonly acpModel?: string;
	readonly codexModel?: string;
	readonly reasoningEffort?: string;
	readonly readOnlyAntigravity?: boolean;
	readonly taskId: string;
	readonly requestId: string;
	readonly prompt: string;
	readonly timeoutMs: number;
	readonly signal: AbortSignal;
	readonly requestApproval?: (request: AgentApprovalRequest, signal: AbortSignal) => Promise<boolean>;
	readonly previous?: AgentAttempt;
	readonly existing?: {
		readonly targetId: string;
		readonly externalSessionId: string;
		readonly openProcess: () => Promise<LineProcess>;
		readonly checkCwd: NonNullable<OpenExternalAgentOptions["checkCwd"]>;
		readonly checkPiSessionFile?: OpenExternalAgentOptions["checkPiSessionFile"];
		readonly localManagedCodex?: boolean;
		readonly captureDshReceipt?: boolean;
	};
	readonly emit: (event: SequencedAgentEvent, attempt: AgentAttempt) => void;
}

export function executeAgentTask(store: AgentTaskStore, options: ExecuteOptions): Promise<AgentAttempt> {
	const { client, cwd, requestId, taskId, previous, existing } = options;
	const now = Date.now();
	const childId = previous?.task.sessionId ?? randomUUID();
	const attempt: AgentAttempt = {
		version: 1,
		attempt: (previous?.attempt ?? 0) + 1,
		client,
		cwd,
		dshProvider: options.dshProvider,
		dshModel: options.dshModel,
		acpModel: options.acpModel,
		reasoningEffort: options.reasoningEffort,
		readOnlyAntigravity: options.readOnlyAntigravity,
		task: {
			taskId,
			requestId,
			executionId: randomUUID(),
			targetId: existing?.targetId ?? `${client}:local:${cwd}`,
			status: "starting",
			prompt: options.prompt,
			createdAt: previous?.task.createdAt ?? now,
			updatedAt: now,
			sessionId: previous?.task.sessionId,
			externalSessionId: previous?.task.externalSessionId ?? existing?.externalSessionId,
			ackStage: "persisted_local",
			lastBridgeSequence: 0,
			stateFreshness: "live_rpc",
			replayState: "idle",
		},
		resumable: false,
	};
	store.claim(attempt);
	return runAgentTask(store, options, attempt, childId);
}

async function runAgentTask(
	store: AgentTaskStore,
	options: ExecuteOptions,
	attempt: AgentAttempt,
	childId: string,
): Promise<AgentAttempt> {
	const { client, cwd, taskId, previous, signal, existing } = options;
	let sequence = 0;
	let outcome: ExternalTurnResult | undefined;
	let lastCheckpoint = 0;
	const publish = (event: AgentEvent) => {
		const nextSequence = sequence + 1;
		attempt.task.lastBridgeSequence = nextSequence;
		attempt.task.stateFreshness = "live_stream";
		if (attempt.task.status === "running") attempt.task.ackStage = "streaming";
		if (existing && event.type === "text_delta") {
			attempt.finalText = ((attempt.finalText ?? "") + event.text).slice(0, 64 * 1024);
			if (Date.now() - lastCheckpoint >= 1_000) {
				attempt.task.updatedAt = Date.now();
				store.save(attempt);
				lastCheckpoint = attempt.task.updatedAt;
			}
		}
		options.emit({ sequence: nextSequence, at: Date.now(), event }, attempt);
		sequence = nextSequence;
	};
	const delivered: SubagentDeliveryMarker[] = [...(previous?.native?.delivered ?? [])];
	const registry = new SubagentTypeRegistry<LocalAgentClientId>().register({
		id: client,
		label: client,
		description: "Local external agent",
		profile: client,
	});
	const coordinator = new SubagentCoordinator<LocalAgentClientId>({
		parentSessionId: taskId,
		maxConcurrent: 1,
		formatInitialMessage: (_snapshot, prompt) => prompt,
		typeRegistry: registry,
		factory: { create: () => open(), reopen: () => open() },
		onDeliveryClaimed: (marker) => {
			delivered.push(marker);
		},
	});
	async function open(): Promise<SubagentChildHandle> {
		signal.throwIfAborted();
		const external = attempt.task.externalSessionId;
		const piSessionDir = join(store.root, taskId, "pi-sessions");
		if (!existing && client === "pi") mkdirSync(piSessionDir, { recursive: true, mode: 0o700 });
		const child = existing
			? await existing.openProcess()
			: spawnAgentLineProcess(
					buildAgentProcess({
						client,
						cwd,
						piSessionDir,
						resumeExternalSessionId: external,
						newClaudeSessionId: childId,
						sandboxAntigravity: true,
						readOnlyAntigravity: options.readOnlyAntigravity,
					}),
				);
		const onAbort = () => {
			void child.kill();
		};
		signal.addEventListener("abort", onAbort, { once: true });
		let session: Awaited<ReturnType<typeof openExternalAgentSession>>;
		try {
			if (signal.aborted) await child.kill();
			session = await openExternalAgentSession(child, {
				client,
				cwd,
				sessionId: childId,
				resumeExternalSessionId: external,
				checkCwd: existing?.checkCwd,
				checkPiSessionFile: existing?.checkPiSessionFile,
				dshProvider: options.dshProvider,
				dshModel: options.dshModel,
				acpModel: options.acpModel,
				codexModel: options.codexModel,
				reasoningEffort: options.reasoningEffort,
				idempotencyKey: options.requestId,
				localManagedCodex: existing?.localManagedCodex,
				requestApproval: options.requestApproval,
			});
			attempt.task.sessionId = childId;
			attempt.task.externalSessionId = session.externalSessionId;
			attempt.task.ackStage = "dispatched";
			attempt.task.stateFreshness = "live_rpc";
			attempt.reportedModel = session.model;
			store.save(attempt);
			publish({
				type: "session_started",
				session: {
					sessionId: childId,
					externalSessionId: session.externalSessionId,
					targetId: attempt.task.targetId,
					cwd,
					status: "idle",
					lastEventSequence: sequence + 1,
				},
			});
		} catch (error) {
			attempt.task.errorCode = writerConflictCode(error);
			await child.kill();
			throw error;
		} finally {
			signal.removeEventListener("abort", onAbort);
		}
		const abort = new AbortController();
		let running: Promise<ExternalTurnResult> | undefined;
		const cancel = () => {
			abort.abort();
		};
		const unsupported = async () => {
			throw new Error("Wait for the current external turn before sending another prompt");
		};
		return {
			sessionId: childId,
			async prompt(prompt) {
				attempt.task.status = "running";
				attempt.task.updatedAt = Date.now();
				attempt.native = nativeRecovery(coordinator.list(), delivered);
				store.save(attempt);
				publish({ type: "status", status: "running" });
				const onStatus = (status: "running" | "waiting_user" | "waiting_external") => {
					if (attempt.task.status === status) return;
					attempt.task.status = status;
					attempt.task.updatedAt = Date.now();
					store.save(attempt);
					publish({ type: "status", status });
				};
				if (signal.aborted) cancel();
				signal.addEventListener("abort", cancel, { once: true });
				try {
					running = session.prompt(prompt, {
						signal: abort.signal,
						timeoutMs: options.timeoutMs,
						emit: publish,
						onStatus,
						onAdmitted:
							(existing?.localManagedCodex || existing?.captureDshReceipt) &&
							(client === "codex" || client === "dsh")
								? (receipt) => {
										if (client === "codex") {
											attempt.task.codexTurnId = receipt;
											attempt.task.externalTurnId = receipt;
										} else {
											attempt.task.dshMessageId = receipt;
											attempt.task.externalMessageId = receipt;
										}
										attempt.task.ackStage = "accepted_by_agent";
										attempt.task.stateFreshness = "live_stream";
										attempt.task.updatedAt = Date.now();
										store.save(attempt);
										publish({ type: "status", status: "running" });
									}
								: undefined,
					});
					outcome = await running;
					if (outcome.status === "cancelled") coordinator.interrupt(childId);
					else if (outcome.status !== "completed")
						throw new Error(outcome.errorMessage ?? "External agent did not complete");
				} finally {
					running = undefined;
					signal.removeEventListener("abort", cancel);
				}
			},
			sendMessage: unsupported,
			followUp: unsupported,
			abort: cancel,
			async waitForIdle() {
				await running;
			},
			isStreaming: () => running !== undefined,
			getLastAssistantText: () => outcome?.text,
			dispose: () => session.close(),
			// prompt() resolves at session-level settlement. The native coordinator owns the terminal transition.
			subscribe: () => () => {},
		};
	}
	let errorMessage: string | undefined;
	try {
		if (previous?.native) {
			coordinator.restore(previous.native);
			await coordinator.followUp("external", options.prompt);
		} else {
			await coordinator.spawn({ taskName: "external", agentType: client, message: options.prompt });
		}
		while ((await coordinator.wait({ targets: ["external"] })).timedOut) {
			// The adapter owns the turn deadline. Native wait windows are capped independently.
		}
	} catch (error) {
		errorMessage = error instanceof Error ? error.message : String(error);
	} finally {
		await coordinator.dispose();
	}
	const agents = coordinator.list();
	attempt.native = nativeRecovery(agents, delivered);
	attempt.task.status = outcome?.status ?? (signal.aborted ? "cancelled" : "failed");
	attempt.task.errorMessage = outcome?.errorMessage ?? errorMessage ?? agents[0]?.errorMessage;
	attempt.task.errorCode = outcome?.errorCode ?? attempt.task.errorCode;
	attempt.task.endedAt = Date.now();
	attempt.task.updatedAt = attempt.task.endedAt;
	attempt.finalText = outcome?.text || attempt.finalText;
	attempt.usage = outcome?.usage;
	attempt.task.ackStage =
		attempt.task.status === "completed"
			? "completed"
			: attempt.task.status === "cancelled"
				? "cancelled"
				: attempt.task.status === "unconfirmed"
					? "unconfirmed"
					: "failed";
	attempt.task.replayState = attempt.task.status === "unconfirmed" ? "unavailable" : "complete";
	attempt.task.stateFreshness = attempt.task.status === "unconfirmed" ? "replayed" : "cached_snapshot";
	const confirmedSession = outcome && outcome.status !== "unconfirmed" && outcome.resumable !== false;
	attempt.resumable = Boolean(
		attempt.task.externalSessionId &&
			attempt.task.status !== "unconfirmed" &&
			(confirmedSession || previous?.resumable),
	);
	store.save(attempt);
	return attempt;
}
