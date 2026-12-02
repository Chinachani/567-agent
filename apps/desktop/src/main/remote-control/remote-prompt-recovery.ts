import { createHash } from "node:crypto";
import { mergeTextSources, type TextSource } from "@567agent/ai/protocol";
import type { RemoteError } from "@567agent/remote-control";
import { getAppLogger } from "../logger.js";
import type { DesktopRemotePromptEvent } from "./desktop-remote-connector.js";
import { RemoteOperationError } from "./remote-error-mapping.js";
import {
	isRemotePromptTerminal,
	type RemotePromptLedger,
	type RemotePromptTerminalState,
} from "./remote-prompt-ledger.js";

const log = getAppLogger("remote-prompt-recovery");

interface Turn {
	readonly sessionId: string;
	readonly fingerprint: string;
	readonly owner?: string;
	text: string;
	sources: readonly TextSource[];
	state: string;
	tools: Map<string, Record<string, unknown>>;
	input: unknown;
	usage: unknown;
	error: RemoteError | null;
}

/** Keeps authoritative progress when a phone loses its event subscription. */
export class RemotePromptRecovery {
	private readonly turns = new Map<string, Turn>();
	private readonly admissions = new Map<string, Promise<void>>();

	constructor(private readonly ledger?: RemotePromptLedger) {}

	fingerprint(payload: unknown): string {
		return createHash("sha256")
			.update(JSON.stringify(payload) ?? "null")
			.digest("hex");
	}

	async serializeAdmission<T>(turnId: string, operation: () => Promise<T>): Promise<T> {
		const previous = this.admissions.get(turnId) ?? Promise.resolve();
		const result = previous.then(operation);
		const settled = result.then(
			() => undefined,
			() => undefined,
		);
		this.admissions.set(turnId, settled);
		try {
			return await result;
		} finally {
			if (this.admissions.get(turnId) === settled) this.admissions.delete(turnId);
		}
	}

	findSession(turnId: string, fingerprint: string, sessionId?: string, owner?: string): string | undefined {
		const turn = this.turns.get(turnId) ?? this.ledger?.read(turnId);
		if (!turn) return undefined;
		if (
			(sessionId !== undefined && turn.sessionId !== sessionId) ||
			(turn.owner !== undefined && turn.owner !== owner) ||
			turn.fingerprint !== fingerprint
		) {
			throw new RemoteOperationError("invalid_frame", "Recovery turn identifier belongs to a different request");
		}
		return turn.sessionId;
	}

	findOwnedSession(turnId: string, owner: string | undefined): string | undefined {
		if (!owner) return undefined;
		const turn = this.turns.get(turnId) ?? this.ledger?.read(turnId);
		return turn?.owner === owner ? turn.sessionId : undefined;
	}

	start(turnId: string, sessionId: string, fingerprint: string, owner?: string): void {
		this.ledger?.write(turnId, { sessionId, fingerprint, owner });
		this.turns.set(turnId, {
			sessionId,
			fingerprint,
			owner,
			text: "",
			sources: [],
			state: "waiting_response",
			tools: new Map(),
			input: null,
			usage: null,
			error: null,
		});
	}

	record(turnId: string, event: DesktopRemotePromptEvent): void {
		const turn = this.turns.get(turnId);
		if (!turn) return;
		if (event.type === "delta") {
			turn.text = (turn.text + (event.text ?? "")).slice(0, 1_000_000);
			if (event.sources?.length) turn.sources = mergeTextSources(turn.sources, event.sources);
			if (event.text) turn.input = null;
		}
		const payload = event.payload;
		if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
		const value = payload as Record<string, unknown>;
		if (event.type === "tool" && typeof value.toolCallId === "string") {
			const bounded = Object.fromEntries(
				Object.entries(value).map(([key, item]) => [key, typeof item === "string" ? item.slice(0, 8_000) : item]),
			);
			if (JSON.stringify(bounded).length <= 32_000) {
				turn.tools.set(value.toolCallId, { ...turn.tools.get(value.toolCallId), ...bounded });
				if (turn.tools.size > 32) turn.tools.delete(turn.tools.keys().next().value ?? "");
			}
			turn.input = null;
		} else if (event.type === "input") turn.input = payload;
		else if (event.type === "state") {
			if (value.state === "usage") turn.usage = payload;
			else if (typeof value.state === "string") turn.state = value.state;
			if (isRemotePromptTerminal(turn.state)) this.finish(turnId, turn, turn.state);
		}
	}

	answered(sessionId: string, requestId: string): void {
		for (const turn of this.turns.values()) {
			const input = turn.input;
			if (
				turn.sessionId === sessionId &&
				input &&
				typeof input === "object" &&
				"requestId" in input &&
				input.requestId === requestId
			)
				turn.input = null;
		}
	}

	fail(turnId: string, error: RemoteError): void {
		const turn = this.turns.get(turnId);
		if (turn) {
			turn.error = error;
			this.finish(turnId, turn, "error");
		}
	}

	private finish(turnId: string, turn: Turn, state: RemotePromptTerminalState): void {
		turn.state = state;
		turn.input = null;
		try {
			this.ledger?.write(turnId, {
				sessionId: turn.sessionId,
				fingerprint: turn.fingerprint,
				owner: turn.owner,
				state,
			});
		} catch {
			// A terminal write failure leaves the durable admission intact.
			log.warn("Could not save remote prompt terminal receipt");
		}
		// Active tasks stay available; retain the 16 most recently submitted finished turns.
		const finished = [...this.turns].filter(([, turn]) => isRemotePromptTerminal(turn.state));
		for (const [id] of finished.slice(0, Math.max(0, finished.length - 16))) this.turns.delete(id);
	}

	read(turnId: string, sessionId: string, owner?: string) {
		const turn = this.turns.get(turnId);
		if (!turn) {
			const receipt = this.ledger?.read(turnId);
			if (!receipt || receipt.sessionId !== sessionId || (receipt.owner !== undefined && receipt.owner !== owner))
				return { found: false as const };
			if (!receipt.state) return { found: false as const, accepted: true as const };
			return {
				found: true as const,
				turnId,
				state: receipt.state,
				historyRequired: true,
				truncated: true, // Older phones use this flag to fetch conversation history.
				text: "",
				tools: [],
				input: null,
				usage: null,
				error: null,
			};
		}
		if (turn.sessionId !== sessionId || (turn.owner !== undefined && turn.owner !== owner))
			return { found: false as const };
		const snapshot = {
			found: true as const,
			truncated: false,
			turnId,
			text: turn.text,
			...(turn.sources.length ? { sources: turn.sources } : {}),
			state: turn.state,
			tools: [...turn.tools.values()],
			input: turn.input,
			usage: turn.usage,
			error: turn.error,
		};
		// Budget the serialized response, including escaping and UTF-8. Leave
		// room for the RPC envelope and event cursor beneath the 1 MiB relay cap.
		const budget = 900_000;
		const size = () => Buffer.byteLength(JSON.stringify(snapshot), "utf8");
		if (snapshot.sources && size() > budget) {
			delete snapshot.sources;
			snapshot.truncated = true;
		}
		while (size() > budget && snapshot.tools.length > 0) {
			snapshot.tools.shift();
			snapshot.truncated = true;
		}
		if (size() > budget) {
			snapshot.truncated = true;
			let low = 0,
				high = snapshot.text.length;
			const original = snapshot.text;
			while (low < high) {
				const mid = Math.ceil((low + high) / 2);
				snapshot.text = original.slice(0, mid);
				if (size() <= budget) low = mid;
				else high = mid - 1;
			}
			snapshot.text = original.slice(0, low).replace(/[\uD800-\uDBFF]$/, "");
		}
		if (size() > budget)
			throw new Error("Task recovery metadata is too large. Open the desktop conversation to continue.");
		return snapshot;
	}
}
