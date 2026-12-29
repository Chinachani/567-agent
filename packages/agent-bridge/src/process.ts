import type { RequestAgentApproval, ResolveAgentApproval } from "./approval.js";

export interface LineProcess {
	writeLine(line: string): Promise<void>;
	onLine(listener: (line: string) => void): () => void;
	onExit(listener: (exit: LineProcessExit) => void): () => void;
	close(): Promise<void>;
	kill(): Promise<void>;
}

export interface LineProcessExit {
	readonly code: number | null;
	readonly signal?: string | null;
	readonly error?: string;
}

export type WireRecord = Record<string, unknown>;

export function record(value: unknown): WireRecord {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as WireRecord) : {};
}

export function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function contentText(value: unknown): string | undefined {
	if (!Array.isArray(value)) return undefined;
	return text(
		value
			.map((item) => {
				const block = record(item);
				return block.type === "text" ? (text(block.text) ?? "") : "";
			})
			.join(""),
	);
}

export type AgentWireDialect = "jsonrpc" | "codex" | "pi";
export interface JsonRpcRequestOptions {
	readonly timeoutMs?: number;
	/** A caller-managed inactivity deadline in place of the fixed request timeout. */
	readonly timeoutSignal?: AbortSignal;
	readonly onSettled?: () => void;
	readonly onResult?: (result: unknown) => void;
}

export class AgentRequestRejected extends Error {
	readonly requestCode?: number;

	constructor(message: string, requestCode?: number) {
		super(message);
		this.name = "AgentRequestRejected";
		this.requestCode = requestCode;
	}
}

const REQUEST_TIMEOUT_MS = 30_000;
const APPROVAL_TIMEOUT_MS = 120_000;
const MAX_APPROVAL_IDS = 4096;

type RpcId = string | number;

function watchTimeout(timeout: number | AbortSignal, label: string, expire: (error: Error) => void) {
	if (typeof timeout === "number") {
		const timer = setTimeout(() => expire(new Error(`${label} timed out`)), timeout);
		return () => clearTimeout(timer);
	}
	timeout.throwIfAborted();
	const abort = () => expire(toError(timeout.reason));
	timeout.addEventListener("abort", abort, { once: true });
	return () => timeout.removeEventListener("abort", abort);
}

interface PendingApproval {
	readonly id: RpcId;
	readonly threadId: unknown;
	readonly operationId: string;
	readonly controller: AbortController;
}

export class JsonRpcLineClient {
	private readonly pending = new Map<string, (error?: Error, result?: unknown) => void>();
	private readonly subscribers = new Set<(frame: WireRecord) => void>();
	private readonly deniedInteractionListeners = new Set<(sessionId?: string) => void>();
	private readonly lineCleanup: () => void;
	private readonly exitCleanup: () => void;
	private readonly failureListeners = new Set<(error: Error) => void>();
	private readonly approvalIds = new Set<RpcId>();
	private readonly approvalOperations = new Set<string>();
	private trackApprovalIds = false;
	private approvalScope?: {
		resolve: ResolveAgentApproval;
		request: RequestAgentApproval;
		deadline: number;
	};
	private pendingApproval?: PendingApproval;
	private nextId = 0;
	private closedError: Error | undefined;

	constructor(
		private readonly process: LineProcess,
		private readonly dialect: AgentWireDialect = "jsonrpc",
	) {
		this.lineCleanup = process.onLine((line) => this.handleLine(line));
		this.exitCleanup = process.onExit((exit) => {
			this.fail(
				new Error(
					exit.error ??
						`agent process exited with code ${String(exit.code)}${exit.signal ? ` (${exit.signal})` : ""}`,
				),
			);
		});
	}

	async request(method: string, params: WireRecord = {}, options: JsonRpcRequestOptions = {}): Promise<unknown> {
		if (this.closedError) throw this.closedError;
		const id = `567-agent-${++this.nextId}`;
		const timeout = options.timeoutSignal ?? options.timeoutMs ?? REQUEST_TIMEOUT_MS;
		return await new Promise((resolve, reject) => {
			const finish = (error?: Error, result?: unknown) => {
				if (!this.pending.delete(id)) return;
				stopTimeout();
				try {
					options.onSettled?.();
					if (error) {
						reject(error);
						return;
					}
					options.onResult?.(result);
					resolve(result);
				} catch (error) {
					reject(error);
				}
			};
			const stopTimeout = watchTimeout(timeout, method, finish);
			this.pending.set(id, finish);
			void this.write(this.dialect === "pi" ? { ...params, type: method, id } : { id, method, params }).catch(
				(error: unknown) => {
					this.fail(toError(error));
				},
			);
		});
	}

	async notify(method: string, params: WireRecord = {}): Promise<void> {
		await this.untilExit(this.write({ method, params }), REQUEST_TIMEOUT_MS, method);
	}

	onFrame(listener: (frame: WireRecord) => void): () => void {
		this.subscribers.add(listener);
		return () => {
			this.subscribers.delete(listener);
		};
	}

	onDeniedInteraction(listener: (sessionId?: string) => void): () => void {
		this.deniedInteractionListeners.add(listener);
		return () => {
			this.deniedInteractionListeners.delete(listener);
		};
	}

	trackServerApprovals(): void {
		this.trackApprovalIds = true;
	}

	watchApprovals(resolve: ResolveAgentApproval, request: RequestAgentApproval, timeoutMs: number): () => void {
		if (this.approvalScope) throw new Error("This connection already has an active approval scope");
		this.trackServerApprovals();
		const scope = { resolve, request, deadline: performance.now() + timeoutMs };
		this.approvalScope = scope;
		return () => {
			if (this.approvalScope === scope) this.stopApprovals();
		};
	}

	stopApprovals(): void {
		this.approvalScope = undefined;
		this.pendingApproval?.controller.abort();
	}

	revokeApproval(operationId: string): void {
		if (this.pendingApproval?.operationId === operationId) this.pendingApproval.controller.abort();
	}

	async untilExit<T>(work: Promise<T>, timeout: number | AbortSignal, label: string): Promise<T> {
		let stopTimeout: (() => void) | undefined;
		let onFailure: ((error: Error) => void) | undefined;
		try {
			return await Promise.race([
				work,
				new Promise<never>((_, reject) => {
					if (this.closedError) {
						reject(this.closedError);
						return;
					}
					onFailure = reject;
					this.failureListeners.add(reject);
					stopTimeout = watchTimeout(timeout, label, reject);
				}),
			]);
		} finally {
			if (onFailure) this.failureListeners.delete(onFailure);
			stopTimeout?.();
		}
	}

	async close(): Promise<void> {
		this.dispose();
		await this.process.close();
	}

	async kill(): Promise<void> {
		this.dispose();
		await this.process.kill();
	}

	dispose(): void {
		this.lineCleanup();
		this.exitCleanup();
		this.subscribers.clear();
		this.deniedInteractionListeners.clear();
		this.fail(new Error("agent process closed"));
	}

	private async write(frame: WireRecord): Promise<void> {
		if (this.closedError) throw this.closedError;
		const json = JSON.stringify(this.dialect === "jsonrpc" ? { jsonrpc: "2.0", ...frame } : frame);
		// Some line readers also recognize Unicode line and paragraph separators.
		await this.process.writeLine(json.replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029"));
	}

	private handleLine(line: string): void {
		if (!line.trim() || this.closedError) return;
		try {
			const parsed: unknown = JSON.parse(line);
			const frame = record(parsed);
			if (frame !== parsed) throw new Error("External agent sent an invalid JSON frame");
			if (this.dialect === "pi" ? frame.type === "response" : typeof frame.method !== "string") {
				this.handleResponse(frame);
				return;
			}
			if (this.dialect !== "pi" && (typeof frame.id === "string" || typeof frame.id === "number")) {
				this.respondToServer(frame.id, frame.method as string, record(frame.params));
				return;
			}
			const approval = this.pendingApproval;
			if (approval) {
				const params = record(frame.params);
				if (
					params.requestId === approval.id &&
					((this.dialect === "jsonrpc" && frame.method === "$/cancel_request") ||
						(this.dialect === "codex" &&
							frame.method === "serverRequest/resolved" &&
							params.threadId === approval.threadId))
				)
					approval.controller.abort();
			}
			if (this.dialect === "pi" && frame.type === "extension_ui_request") {
				if (
					typeof frame.id === "string" &&
					["select", "confirm", "input", "editor"].includes(String(frame.method))
				) {
					this.writeResponse({ type: "extension_ui_response", id: frame.id, cancelled: true });
				}
				return;
			}
			for (const notify of this.subscribers) notify(frame);
		} catch (error) {
			this.fail(error instanceof SyntaxError ? new Error("External agent sent malformed JSON") : toError(error));
		}
	}

	private handleResponse(frame: WireRecord): void {
		const reply = typeof frame.id === "string" ? this.pending.get(frame.id) : undefined;
		if (!reply) return;
		if (this.dialect === "pi") {
			if (frame.success === true) reply(undefined, frame.data);
			else if (frame.success === false)
				reply(new AgentRequestRejected(text(frame.error) ?? "Pi rejected the command"));
			else reply(new Error("Pi response has no success flag"));
			return;
		}
		const error = record(frame.error);
		if (typeof error.message === "string" && typeof error.code === "number") {
			reply(new AgentRequestRejected(`${error.message} (${error.code})`, error.code));
		} else if ("result" in frame && !("error" in frame)) {
			reply(undefined, frame.result);
		} else {
			reply(new Error("External agent sent an invalid JSON-RPC response"));
		}
	}

	private respondToServer(id: RpcId, method: string, params: WireRecord): void {
		if (this.approvalIds.has(id)) return;
		let result: WireRecord | undefined;
		if (this.dialect === "jsonrpc" && method === "approval/request") result = { outcome: "rejected" };
		if (this.dialect === "jsonrpc" && method === "user-question/ask") result = { cancelled: true };
		if (this.dialect === "jsonrpc" && method === "session/request_permission") {
			this.respondToApproval(id, method, params, { outcome: { outcome: "cancelled" } });
			return;
		}
		if (
			this.dialect === "codex" &&
			(method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval")
		) {
			this.respondToApproval(id, method, params, { decision: "decline" });
			return;
		}
		if (result) {
			this.denyInteraction(id, params, result);
			return;
		}
		this.writeResponse({
			id,
			error: { code: -32601, message: "Interactive requests are unavailable in this host" },
		});
	}

	private denyInteraction(id: RpcId, params: WireRecord, result: WireRecord): void {
		this.writeResponse({ id, result });
		if (this.dialect === "jsonrpc") {
			const sessionId = text(params.sessionId);
			for (const listener of this.deniedInteractionListeners) listener(sessionId);
		}
	}

	private respondToApproval(id: RpcId, method: string, params: WireRecord, declined: WireRecord): void {
		const boundedId = typeof id === "number" ? Number.isSafeInteger(id) : id.length > 0 && id.length <= 512;
		if (!this.trackApprovalIds || !boundedId || this.approvalIds.size >= MAX_APPROVAL_IDS) {
			this.denyInteraction(id, params, declined);
			return;
		}
		this.approvalIds.add(id);
		const scope = this.approvalScope;
		const now = performance.now();
		const approval =
			scope && !this.pendingApproval && now < scope.deadline ? scope.resolve(method, params) : undefined;
		if (!scope || !approval || this.approvalOperations.has(approval.request.operationId)) {
			this.denyInteraction(id, params, declined);
			return;
		}
		this.approvalOperations.add(approval.request.operationId);
		const controller = new AbortController();
		const pending = { id, threadId: params.threadId, operationId: approval.request.operationId, controller };
		this.pendingApproval = pending;
		const expiresAt = Math.min(now + APPROVAL_TIMEOUT_MS, scope.deadline);
		const finish = (allowed: boolean) => {
			if (this.pendingApproval !== pending) return;
			this.pendingApproval = undefined;
			clearTimeout(timer);
			controller.signal.removeEventListener("abort", onAbort);
			if (this.closedError) return;
			if (allowed && this.approvalScope === scope && !controller.signal.aborted && performance.now() < expiresAt) {
				this.writeResponse({ id, result: approval.accept });
			} else {
				this.denyInteraction(id, params, declined);
			}
		};
		const onAbort = () => finish(false);
		const timer = setTimeout(() => controller.abort(), Math.max(0, expiresAt - performance.now()));
		controller.signal.addEventListener("abort", onAbort, { once: true });
		void Promise.resolve()
			.then(() => {
				if (performance.now() >= expiresAt) controller.abort();
				return controller.signal.aborted ? false : scope.request(approval.request, controller.signal);
			})
			.then(
				(allowed) => {
					if (performance.now() >= expiresAt) controller.abort();
					finish(allowed === true);
				},
				() => finish(false),
			);
	}

	private writeResponse(frame: WireRecord): void {
		void this.untilExit(this.write(frame), REQUEST_TIMEOUT_MS, "Interactive request response").catch(
			(error: unknown) => {
				this.fail(toError(error));
			},
		);
	}

	private fail(error: Error): void {
		if (this.closedError) return;
		this.closedError = error;
		this.stopApprovals();
		for (const reject of this.failureListeners) reject(error);
		for (const reply of this.pending.values()) reply(error);
	}
}

export function toError(error: unknown): Error {
	return error instanceof Error ? error : new Error(String(error));
}
