import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { openAcp, readAcpCatalog, readAcpHistory } from "../src/acp.js";
import { openClaude, readClaudeHistory } from "../src/claude.js";
import { openCodex, readCodexHistory } from "../src/codex.js";
import type { AgentApprovalRequest } from "../src/index.js";
import { AgentTaskStore, executeAgentTask } from "../src/node/index.js";
import { JsonRpcLineClient, type LineProcess, type LineProcessExit } from "../src/process.js";

class FakeLineProcess implements LineProcess {
	readonly writes: Record<string, unknown>[] = [];
	private readonly lines = new Set<(line: string) => void>();
	private readonly exits = new Set<(exit: LineProcessExit) => void>();

	async writeLine(line: string): Promise<void> {
		const frame = JSON.parse(line) as Record<string, unknown>;
		this.writes.push(frame);
	}

	onLine(listener: (line: string) => void): () => void {
		this.lines.add(listener);
		return () => this.lines.delete(listener);
	}

	onExit(listener: (exit: LineProcessExit) => void): () => void {
		this.exits.add(listener);
		return () => this.exits.delete(listener);
	}

	async close(): Promise<void> {}
	async kill(): Promise<void> {}

	emit(frame: Record<string, unknown>): void {
		const line = JSON.stringify({ jsonrpc: "2.0", ...frame });
		for (const listener of this.lines) listener(line);
	}

	exit(): void {
		for (const listener of this.exits) listener({ code: 1 });
	}

	responses(id: string | number): unknown[] {
		return this.writes.filter((frame) => frame.id === id && !frame.method).map((frame) => frame.result);
	}
}

async function replyTo(
	process: FakeLineProcess,
	method: string,
	result: unknown,
	matches?: (params: Record<string, unknown>) => boolean,
): Promise<void> {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		const request = process.writes.find(
			(frame) => frame.method === method && (!matches || matches(frame.params as Record<string, unknown>)),
		);
		if (request) {
			process.emit({ id: request.id, result });
			return;
		}
		await flush();
	}
	throw new Error(`No request written for ${method}`);
}

async function flush(): Promise<void> {
	await new Promise<void>((resolve) => setImmediate(resolve));
}

function observer(signal = new AbortController().signal) {
	const events: unknown[] = [];
	return {
		events,
		value: {
			signal,
			timeoutMs: 1_000,
			emit: (event: unknown) => events.push(event),
		},
	};
}

function initializeResult() {
	return {
		protocolVersion: 1,
		agentCapabilities: {
			loadSession: true,
			sessionCapabilities: { list: {}, resume: {} },
		},
	};
}

const approveAcp = { outcome: { outcome: "selected", optionId: "once" } };
const denyAcp = { outcome: { outcome: "cancelled" } };

function acpPermission(overrides: Record<string, unknown> = {}) {
	return {
		sessionId: "session-1",
		toolCall: {
			toolCallId: "op-1",
			kind: "execute",
			name: "shell",
			status: "pending",
			title: "printf hello",
			locations: [{ path: "/work" }],
			rawInput: { command: "printf hello", cwd: "/work" },
		},
		options: [
			{ optionId: "once", kind: "allow_once", name: "Allow once" },
			{ optionId: "always", kind: "allow_always", name: "Always allow" },
			{ optionId: "reject", kind: "reject_once", name: "Reject" },
		],
		...overrides,
	};
}

function requestAcpApproval(process: FakeLineProcess, id: string | number, params = acpPermission()) {
	process.emit({ id, method: "session/request_permission", params });
}

function deferredApproval() {
	let decide!: (value: boolean) => void;
	const result = new Promise<boolean>((resolve) => {
		decide = resolve;
	});
	const callback = vi.fn((_request: AgentApprovalRequest, _signal: AbortSignal) => result);
	return { callback, decide };
}

async function openAcpApprovalSession(
	process: FakeLineProcess,
	requestApproval: ReturnType<typeof deferredApproval>["callback"],
) {
	const opening = openAcp(new JsonRpcLineClient(process), "opencode", {
		cwd: "/work",
		externalSessionId: "session-1",
		checkCwd: async (cwd) => {
			expect(cwd).toBe("/work");
		},
		requestApproval,
	});
	await replyTo(process, "initialize", initializeResult());
	await replyTo(process, "session/resume", { cwd: "/work" });
	return opening;
}

describe("external ACP approvals", () => {
	it("passes an explicit, one-time decision through executeAgentTask and keeps the interrupted receipt without resending", async () => {
		const root = await mkdtemp(join(tmpdir(), "agent-bridge-approval-"));
		try {
			const taskId = "a5e7bae2-2154-4c67-a70e-11d14c7d6425";
			const store = new AgentTaskStore(root);
			const process = new FakeLineProcess();
			const approval = deferredApproval();
			const running = executeAgentTask(store, {
				client: "opencode",
				cwd: "/work",
				taskId,
				requestId: taskId,
				prompt: "Make a report",
				timeoutMs: 5_000,
				signal: new AbortController().signal,
				requestApproval: approval.callback,
				emit: () => {},
				existing: {
					targetId: "fixture",
					externalSessionId: "session-1",
					openProcess: async () => process,
					checkCwd: async () => {},
				},
			});
			await replyTo(process, "initialize", initializeResult());
			requestAcpApproval(process, "setup");
			await replyTo(process, "session/resume", { configOptions: [] });
			await replyTo(process, "session/list", { sessions: [{ sessionId: "session-1", cwd: "/work" }] });
			await flush();
			expect(process.writes.filter(({ method }) => method === "session/prompt")).toHaveLength(1);
			requestAcpApproval(process, "setup");
			requestAcpApproval(process, 21);
			requestAcpApproval(process, 21);
			await flush();
			expect(process.responses("setup")).toEqual([denyAcp]);
			expect(process.responses(21)).toEqual([]);
			expect(approval.callback).toHaveBeenCalledExactlyOnceWith(
				{
					kind: "command",
					operationId: "op-1",
					title: "Run command",
					details: JSON.stringify({ command: "printf hello", cwd: "/work" }, null, 2),
				},
				expect.any(AbortSignal),
			);
			approval.decide(true);
			await flush();
			requestAcpApproval(process, 22);
			requestAcpApproval(process, 21);
			expect(process.responses(21)).toEqual([approveAcp]);
			expect(process.responses(22)).toEqual([denyAcp]);
			process.emit({
				method: "session/update",
				params: {
					sessionId: "session-1",
					update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Partial report" } },
				},
			});
			process.exit();
			await expect(running).resolves.toMatchObject({ task: { status: "unconfirmed" }, finalText: "Partial report" });
			expect(store.read(taskId, taskId)).toMatchObject({
				task: { requestId: taskId, status: "unconfirmed" },
				finalText: "Partial report",
			});
			expect(process.writes.filter(({ method }) => method === "session/prompt")).toHaveLength(1);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("declines foreign, ambiguous, and incomplete tool calls before asking the host", async () => {
		const process = new FakeLineProcess();
		const approval = deferredApproval();
		const session = await openAcpApprovalSession(process, approval.callback);
		const turn = session.prompt("Review files", observer().value);
		const invalid = [
			acpPermission({ sessionId: "different" }),
			acpPermission({ options: [{ optionId: "always", kind: "allow_always" }] }),
			acpPermission({
				options: [
					{ optionId: "a", kind: "allow_once" },
					{ optionId: "b", kind: "allow_once" },
				],
			}),
			acpPermission({
				options: [
					{ optionId: "a", kind: "allow_once" },
					{ optionId: "a", kind: "allow_always" },
				],
			}),
			acpPermission({ toolCall: { ...acpPermission().toolCall, rawInput: { command: "printf hello" } } }),
			acpPermission({
				toolCall: { ...acpPermission().toolCall, rawInput: { command: "printf hello", cwd: "/outside" } },
			}),
			acpPermission({
				toolCall: { ...acpPermission().toolCall, rawInput: { command: "printf hello", cwd: "/work", extra: true } },
			}),
			acpPermission({ toolCall: { ...acpPermission().toolCall, args: { command: "different", cwd: "/work" } } }),
			acpPermission({ toolCall: { ...acpPermission().toolCall, name: "unrecognized" } }),
			acpPermission({
				toolCall: { toolCallId: "unassociated", status: "pending", kind: "execute", title: "printf hello" },
			}),
			acpPermission({
				toolCall: { ...acpPermission().toolCall, _meta: { "opencode/child-session": { id: "child" } } },
			}),
			acpPermission({
				toolCall: {
					...acpPermission().toolCall,
					rawInput: { command: "printf hello", workdir: ".", background: true },
				},
			}),
		];
		for (const [id, params] of invalid.entries()) {
			requestAcpApproval(process, id, params);
			expect(process.responses(id)).toEqual([denyAcp]);
		}
		expect(approval.callback).not.toHaveBeenCalled();
		requestAcpApproval(
			process,
			"read",
			acpPermission({
				toolCall: {
					toolCallId: "read-1",
					name: "read",
					kind: "read",
					status: "pending",
					rawInput: { path: "/work/README.md" },
				},
			}),
		);
		await flush();
		expect(approval.callback.mock.calls[0]?.[0]).toMatchObject({ kind: "tool", operationId: "read-1" });
		approval.decide(false);
		await flush();
		expect(process.responses("read")).toEqual([denyAcp]);
		await replyTo(process, "session/prompt", { stopReason: "cancelled" });
		await expect(turn).resolves.toMatchObject({ status: "cancelled" });
		await session.close();
	});

	it.each([
		"omitted cwd",
		"foreign cwd",
		"wrong session",
		"rejected cwd",
		"no checkCwd",
		"no existing session",
		"antigravity",
	])("keeps ACP prompt and default denial available with %s", async (scenario) => {
		const process = new FakeLineProcess();
		const approval = deferredApproval();
		const checkCwd = vi.fn(async () => {
			if (scenario === "rejected cwd") throw new Error("Host path verification failed");
		});
		const opening = openAcp(new JsonRpcLineClient(process), scenario === "antigravity" ? "antigravity" : "opencode", {
			cwd: "/work",
			externalSessionId: scenario === "no existing session" ? undefined : "session-1",
			checkCwd: scenario === "no checkCwd" ? undefined : checkCwd,
			requestApproval: approval.callback,
		});
		await replyTo(process, "initialize", initializeResult());
		if (scenario === "no existing session")
			await replyTo(process, "session/new", { sessionId: "session-1", cwd: "/work" });
		else await replyTo(process, "session/resume", { configOptions: [] });
		if (!["no checkCwd", "no existing session", "antigravity"].includes(scenario)) {
			await replyTo(process, "session/list", {
				sessions: [
					{
						sessionId: scenario === "wrong session" ? "other" : "session-1",
						cwd: scenario === "omitted cwd" ? undefined : scenario === "foreign cwd" ? "/elsewhere" : "/work",
					},
				],
			});
		}
		const session = await opening;
		const turn = session.prompt("Original prompt", observer().value);
		requestAcpApproval(process, 21);
		await replyTo(process, "session/prompt", { stopReason: "cancelled" });
		await expect(turn).resolves.toMatchObject({ status: "cancelled" });
		expect(process.responses(21)).toEqual([denyAcp]);
		expect(approval.callback).not.toHaveBeenCalled();
		await session.close();
	});

	it.each(["terminal", "cancel", "withdraw", "disconnect", "close", "timeout"] as const)(
		"revokes a live approval on %s and ignores a late positive answer",
		async (ending) => {
			const process = new FakeLineProcess();
			const approval = deferredApproval();
			const session = await openAcpApprovalSession(process, approval.callback);
			const controller = new AbortController();
			if (ending === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
			try {
				const turn = session.prompt("Open a file", { ...observer(controller.signal).value, timeoutMs: 180_000 });
				requestAcpApproval(process, 21);
				await flush();
				const request = process.writes.find(({ method }) => method === "session/prompt");
				const signal = approval.callback.mock.calls[0]?.[1];
				expect(signal?.aborted).toBe(false);
				const terminal = () => process.emit({ id: request?.id, result: { stopReason: "cancelled" } });
				if (ending === "terminal") terminal();
				if (ending === "cancel") controller.abort();
				if (ending === "withdraw") process.emit({ method: "$/cancel_request", params: { requestId: 21 } });
				if (ending === "disconnect") process.exit();
				if (ending === "close") await session.close();
				if (ending === "timeout") await vi.advanceTimersByTimeAsync(120_000);
				expect(signal?.aborted).toBe(true);
				approval.decide(true);
				await flush();
				expect(process.responses(21)).toEqual(ending === "disconnect" || ending === "close" ? [] : [denyAcp]);
				terminal();
				await turn;
				requestAcpApproval(process, 22);
				expect(approval.callback).toHaveBeenCalledOnce();
				expect(process.writes.filter(({ method }) => method === "session/prompt")).toHaveLength(1);
			} finally {
				vi.useRealTimers();
				await session.close();
			}
		},
	);
});

const codexCommandApproval = "item/commandExecution/requestApproval";
const codexFileApproval = "item/fileChange/requestApproval";
const codexTarget = { threadId: "thread-a", turnId: "turn-a" };

async function openCodexApprovalSession(
	process: FakeLineProcess,
	requestApproval?: (request: AgentApprovalRequest, signal: AbortSignal) => Promise<boolean>,
	verify = true,
) {
	const opening = openCodex(
		new JsonRpcLineClient(process, "codex"),
		"/work",
		"thread-a",
		verify
			? async (cwd) => {
					expect(cwd).toBe("/work");
				}
			: undefined,
		false,
		requestApproval,
	);
	await replyTo(process, "initialize", {});
	if (verify) await replyTo(process, "thread/list", { data: [{ id: "thread-a", cwd: "/work" }] });
	await replyTo(process, "thread/resume", { thread: { id: "thread-a", cwd: "/work" } });
	return opening;
}

describe("external Codex approvals", () => {
	it.each([undefined, null, "local"])(
		"accepts a verified command once with environmentId %s",
		async (environmentId) => {
			const process = new FakeLineProcess();
			const approval = deferredApproval();
			const session = await openCodexApprovalSession(process, approval.callback);
			expect(process.writes.find(({ method }) => method === "thread/resume")?.params).toMatchObject({
				sandbox: "read-only",
				approvalPolicy: "never",
				excludeTurns: true,
			});
			const turn = session.prompt("Run a command", observer().value);
			const params = { ...codexTarget, itemId: "command-1", cwd: "/work", command: "printf hello", environmentId };
			process.emit({ method: codexCommandApproval, id: 1, params });
			expect(process.writes.find(({ method }) => method === "turn/start")?.params).toMatchObject({
				approvalPolicy: "on-request",
			});
			const invalid = [
				{ ...params, threadId: "other" },
				{ ...params, turnId: "other" },
				{ ...params, cwd: "/elsewhere" },
				{ ...params, command: undefined },
				{ ...params, kind: "writeStdin" },
				{ ...params, environmentId: "remote" },
				{ ...params, environmentId: "custom-local" },
				{ ...params, additionalPermissions: { network: { enabled: true } } },
				{ ...params, availableDecisions: ["acceptForSession"] },
			];
			const admission = replyTo(process, "turn/start", { turn: { id: "turn-a" } });
			// Real line readers dispatch adjacent lines in a chunk without yielding to promises.
			for (const [index, invalidParams] of invalid.entries()) {
				process.emit({ method: codexCommandApproval, id: index + 2, params: invalidParams });
				expect(process.responses(index + 2)).toEqual([{ decision: "decline" }]);
			}
			expect(process.responses(1)).toEqual([{ decision: "decline" }]);
			expect(approval.callback).not.toHaveBeenCalled();
			process.emit({
				method: codexCommandApproval,
				id: "verified",
				params: { ...params, availableDecisions: ["acceptForSession", "accept"] },
			});
			await admission;
			await flush();
			expect(approval.callback.mock.calls[0]?.[0]).toMatchObject({
				kind: "command",
				operationId: "command-1",
			});
			expect(JSON.parse(approval.callback.mock.calls[0]![0].details)).toEqual({
				command: "printf hello",
				cwd: "/work",
				environmentId,
			});
			approval.decide(true);
			await flush();
			process.emit({ method: codexCommandApproval, id: "verified", params });
			expect(process.responses("verified")).toEqual([{ decision: "accept" }]);
			process.emit({
				method: "turn/completed",
				params: { threadId: "thread-a", turn: { id: "turn-a", status: "completed" } },
			});
			process.emit({ method: codexCommandApproval, id: "late", params: { ...params, itemId: "another" } });
			expect(process.responses("late")).toEqual([{ decision: "decline" }]);
			await expect(turn).resolves.toMatchObject({ status: "completed" });
			await session.close();
		},
	);

	it("declines an immediate approval when the admitted turn could not be recorded", async () => {
		const process = new FakeLineProcess();
		const approval = deferredApproval();
		const session = await openCodexApprovalSession(process, approval.callback);
		const turn = session.prompt("Run a command", {
			...observer().value,
			onAdmitted: () => {
				throw new Error("could not persist the receipt");
			},
		});
		const admission = replyTo(process, "turn/start", { turn: { id: "turn-a" } });
		process.emit({
			method: codexCommandApproval,
			id: "not-recorded",
			params: { ...codexTarget, itemId: "command-1", cwd: "/work", command: "printf hello" },
		});
		await admission;
		await expect(turn).resolves.toMatchObject({
			status: "unconfirmed",
			errorMessage: "could not persist the receipt",
		});
		expect(approval.callback).not.toHaveBeenCalled();
		expect(process.responses("not-recorded")).toEqual([{ decision: "decline" }]);
		await session.close();
	});

	it.each(["missing callback", "unverified cwd"])("keeps the old wire policy with %s", async (reason) => {
		const process = new FakeLineProcess();
		const approval = deferredApproval();
		const session = await openCodexApprovalSession(
			process,
			reason === "missing callback" ? undefined : approval.callback,
			reason === "missing callback",
		);
		const turn = session.prompt("Keep defaults", observer().value);
		await replyTo(process, "turn/start", { turn: { id: "turn-a" } });
		await flush();
		expect(process.writes.find(({ method }) => method === "turn/start")?.params).not.toHaveProperty("approvalPolicy");
		process.emit({
			method: codexCommandApproval,
			id: 1,
			params: { ...codexTarget, itemId: "command-1", cwd: "/work", command: "printf hello" },
		});
		expect(process.responses(1)).toEqual([{ decision: "decline" }]);
		expect(approval.callback).not.toHaveBeenCalled();
		process.emit({
			method: "turn/completed",
			params: { threadId: "thread-a", turn: { id: "turn-a", status: "completed" } },
		});
		await turn;
		await session.close();
	});

	it("reviews the full diff only from a matching live file item and drops the decision at turn completion", async () => {
		const process = new FakeLineProcess();
		const approval = deferredApproval();
		const session = await openCodexApprovalSession(process, approval.callback);
		const turn = session.prompt("Edit a file", observer().value);
		await replyTo(process, "turn/start", { turn: { id: "turn-a" } });
		await flush();
		const changes = [
			{
				path: "notes.txt",
				kind: { type: "update", move_path: "renamed.txt" },
				diff: "@@ -1 +1 @@\n-before\n+after\n\nMoved to: renamed.txt",
			},
		];
		const item = (id: string, payload: unknown = changes, turnId = "turn-a") =>
			process.emit({
				method: "item/started",
				params: {
					...codexTarget,
					turnId,
					item: { id, type: "fileChange", status: "inProgress", changes: payload },
				},
			});
		const request = (id: string, itemId: string, grantRoot?: string) =>
			process.emit({
				method: codexFileApproval,
				id,
				params: { ...codexTarget, itemId, grantRoot },
			});
		item("foreign", changes, "another-turn");
		item("malformed", [{ path: "notes.txt", kind: { type: "update" } }]);
		item("too-large", [{ ...changes[0], diff: "a".repeat(16_384) }]);
		item("complete");
		item("updated");
		item("interrupted");
		for (const id of ["foreign", "malformed", "too-large", "missing"]) {
			request(id, id);
			expect(process.responses(id)).toEqual([{ decision: "decline" }]);
		}
		request("wide", "complete", "/work");
		expect(process.responses("wide")).toEqual([{ decision: "decline" }]);
		request("exact", "complete");
		await flush();
		const [details, signal] = approval.callback.mock.calls[0]!;
		expect(details).toMatchObject({ kind: "file_change", operationId: "complete" });
		expect(JSON.parse(details.details)).toEqual({ cwd: "/work", changes });
		approval.decide(true);
		await flush();
		expect(process.responses("exact")).toEqual([{ decision: "accept" }]);
		expect(signal.aborted).toBe(false);
		const updated = deferredApproval();
		approval.callback.mockImplementationOnce(updated.callback);
		request("patch-update", "updated");
		await flush();
		const updatedSignal = updated.callback.mock.calls[0]?.[1];
		process.emit({
			method: "item/fileChange/patchUpdated",
			params: { ...codexTarget, itemId: "updated", changes: [{ ...changes[0], diff: "new diff" }] },
		});
		expect(updatedSignal?.aborted).toBe(true);
		updated.decide(true);
		await flush();
		expect(process.responses("patch-update")).toEqual([{ decision: "decline" }]);
		const another = deferredApproval();
		approval.callback.mockImplementationOnce(another.callback);
		request("pending", "interrupted");
		await flush();
		const pendingSignal = another.callback.mock.calls[0]?.[1];
		another.decide(true);
		process.emit({
			method: "turn/completed",
			params: { threadId: "thread-a", turn: { id: "turn-a", status: "completed" } },
		});
		await turn;
		expect(pendingSignal?.aborted).toBe(true);
		expect(process.responses("pending")).toEqual([{ decision: "decline" }]);
		await session.close();
	});
});

describe("Codex usage", () => {
	it("reports the admitted turn's request deltas once and ignores unrelated notifications", async () => {
		const process = new FakeLineProcess();
		const connection = openCodex(new JsonRpcLineClient(process, "codex"), "/work");
		await replyTo(process, "initialize", {});
		await replyTo(process, "thread/start", { thread: { id: "thread-a", cwd: "/work" } });
		const session = await connection;
		const { value } = observer();
		const result = session.prompt("Run this turn", value);
		const notify = (threadId: string, turnId: string, inputTokens: number, totalTokens: number) =>
			process.emit({
				method: "thread/tokenUsage/updated",
				params: {
					threadId,
					turnId,
					tokenUsage: {
						last: { inputTokens, cachedInputTokens: 0, outputTokens: 2, totalTokens: inputTokens + 2 },
						total: { totalTokens },
					},
				},
			});
		notify("thread-a", "turn-a", 5, 1007);
		notify("thread-b", "turn-a", 9000, 9002);
		notify("thread-a", "turn-b", 8000, 8002);
		notify("thread-a", "turn-a", 5, 1007);
		await replyTo(process, "turn/start", { turn: { id: "turn-a" } });
		notify("thread-a", "turn-a", 10, 1019);
		process.emit({
			method: "turn/completed",
			params: { threadId: "thread-a", turn: { id: "turn-a", status: "completed" } },
		});
		const completed = await result;
		expect(completed).toMatchObject({
			status: "completed",
			usage: { inputTokens: 15, outputTokens: 4, cachedReadTokens: 0, totalTokens: 19 },
		});
		expect(completed.usage?.cachedWriteTokens).toBeUndefined();
		await session.close();
	});

	it("matches saved requests to one reply per turn and counts verified descendants without inherited costs", async () => {
		const process = new FakeLineProcess();
		const filesRead: string[] = [];
		const history = readCodexHistory(process, "/work", "root", true, async ({ threadId }) => {
			filesRead.push(threadId);
			const events = [
				{
					type: "session_meta",
					payload: { id: threadId, cwd: "/work", ...(threadId === "child" && { parent_thread_id: "root" }) },
				},
				{ type: "event_msg", payload: { type: "task_started", turn_id: "turn1" } },
				{
					type: "token_usage_record",
					payload: {
						thread_id: threadId,
						turn_id: "turn1",
						response_id: `${threadId}-response`,
						model: "original-model",
						usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
					},
				},
				{ type: "event_msg", payload: { type: "task_complete", turn_id: "turn1" } },
			];
			// Forked children can carry parent records. The persisted request identity distinguishes them.
			const inherited = {
				type: "token_usage_record",
				payload: { thread_id: "other", turn_id: "turn1", response_id: "external", usage: { total_tokens: 999 } },
			};
			return {
				jsonl: [...events, events[2], inherited].map((event) => JSON.stringify(event)).join("\n"),
				complete: true,
			};
		});
		await replyTo(process, "initialize", {});
		await replyTo(process, "thread/list", { data: [{ id: "root", cwd: "/work" }] });
		await replyTo(process, "thread/read", {
			thread: { id: "root", cwd: "/work", path: "/root.jsonl", modelProvider: "openai" },
		});
		await replyTo(process, "thread/items/list", {
			data: [
				{ turnId: "turn1", item: { type: "agentMessage", text: "Final" } },
				{ turnId: "turn1", item: { type: "agentMessage", text: "Earlier" } },
			],
		});
		await replyTo(
			process,
			"thread/list",
			{
				nextCursor: "more",
				data: [
					{ id: "grandchild", parentThreadId: "child", cwd: "/work", path: "/grandchild.jsonl" },
					{ id: "loop-a", parentThreadId: "loop-b", cwd: "/work", path: "/loop-a.jsonl" },
					{ id: "loop-b", parentThreadId: "loop-a", cwd: "/work", path: "/loop-b.jsonl" },
					{ id: "outside", parentThreadId: "root", cwd: "/outside", path: "/outside.jsonl" },
				],
			},
			(params) => params.ancestorThreadId === "root" && params.currentAccountOnly === true && params.cwd === "/work",
		);
		const child = { id: "child", parentThreadId: "root", cwd: "/work", path: "/child.jsonl" };
		await replyTo(process, "thread/list", { data: [child, child] }, (params) => params.cursor === "more");
		await replyTo(process, "thread/list", { data: [] }, (params) => params.archived === true);
		const result = await history;
		expect(filesRead).toEqual(["root", "grandchild", "child"]);
		expect(result.messages[0]).not.toHaveProperty("usage");
		expect(result.messages[1]).toMatchObject({ text: "Final", model: "original-model", usage: { totalTokens: 7 } });
		expect(result.usageSummary).toMatchObject({
			own: { usage: { totalTokens: 7 }, turnsWithUsage: 1, complete: true },
			withSubagents: { usage: { totalTokens: 21 }, subagents: 2, turnsWithUsage: 3, complete: false },
		});
	});
});

describe("ACP adapter", () => {
	it("lists only sessions for the requested project", async () => {
		const process = new FakeLineProcess();
		const promise = readAcpCatalog(process, "opencode", "/work");
		await replyTo(process, "initialize", initializeResult());
		await flush();
		await replyTo(process, "session/list", {
			sessions: [
				{ sessionId: "keep", cwd: "/work", title: "Keep" },
				{ sessionId: "other", cwd: "/other", title: "Other" },
				{ sessionId: "child", cwd: "/work", _meta: { "opencode/child-session": { parentID: "keep" } } },
			],
		});
		await expect(promise).resolves.toMatchObject({ sessions: [{ externalSessionId: "keep" }] });
	});

	it("captures replayed history before the load response", async () => {
		const process = new FakeLineProcess();
		const promise = readAcpHistory(process, "opencode", "/work", "session-1");
		await replyTo(process, "initialize", initializeResult());
		await flush();
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "继续检查" } },
			},
		});
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "已读取" } },
			},
		});
		await replyTo(process, "session/load", { model: "gpt-6.2-sol", provider: "openai" });
		await expect(promise).resolves.toMatchObject({
			model: "gpt-6.2-sol",
			modelProvider: "openai",
			messages: [
				{ role: "user", text: "继续检查" },
				{ role: "assistant", text: "已读取" },
			],
		});
	});

	it("loads the latest ACP history within its bound and reads model configuration from the session", async () => {
		const process = new FakeLineProcess();
		const history = readAcpHistory(process, "opencode", "/work", "session-1");
		await replyTo(process, "initialize", initializeResult());
		await flush();
		for (const value of ["A".repeat(128 * 1024), "Recent answer"]) {
			process.emit({
				method: "session/update",
				params: {
					sessionId: "session-1",
					update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } },
				},
			});
		}
		await replyTo(process, "session/load", {
			configOptions: [{ id: "model", category: "model", currentValue: "new-model" }],
		});
		await expect(history).resolves.toMatchObject({
			model: "new-model",
			messages: [{ role: "assistant", text: "Recent answer" }],
			truncated: true,
		});
	});

	it("selects an advertised OpenCode model via ACP configuration before starting the prompt", async () => {
		const process = new FakeLineProcess();
		const result = openAcp(new JsonRpcLineClient(process), "opencode", { cwd: "/work", model: "vendor/model" });
		await replyTo(process, "initialize", initializeResult());
		const option = {
			category: "model",
			id: "model-setting",
			type: "select",
			currentValue: "default",
			options: [{ group: "Vendor", options: [{ value: "vendor/model" }] }],
		};
		await replyTo(process, "session/new", { sessionId: "session-1", configOptions: [option] });
		await replyTo(process, "session/set_config_option", {
			configOptions: [{ ...option, currentValue: "vendor/model" }],
		});
		const session = await result;
		expect(session.model).toBe("vendor/model");
		expect(process.writes.find((frame) => frame.method === "session/set_config_option")?.params).toEqual({
			sessionId: "session-1",
			configId: "model-setting",
			value: "vendor/model",
		});
		await session.close();
	});

	it("reads the resumed Antigravity model from its own configuration notification without restoring permissions", async () => {
		const process = new FakeLineProcess();
		const result = openAcp(new JsonRpcLineClient(process), "antigravity", {
			cwd: "/work",
			externalSessionId: "session-1",
		});
		await replyTo(process, "initialize", initializeResult());
		await flush();
		for (const [sessionId, currentValue] of [
			["session-1", "gemini-model"],
			["other-session", "unrelated-model"],
		]) {
			process.emit({
				method: "session/update",
				params: {
					sessionId,
					update: {
						sessionUpdate: "config_option_update",
						configOptions: [
							{ id: "model", category: "model", type: "select", currentValue },
							{ id: "mode", category: "mode", type: "select", currentValue: "full-access" },
						],
					},
				},
			});
		}
		await replyTo(process, "session/resume", {});
		const session = await result;
		expect(session.model).toBe("gemini-model");
		expect(process.writes.map(({ method }) => method)).toEqual(["initialize", "session/resume"]);
		await session.close();
	});

	it("waits for the prompt stop reason and sends cancellation as a notification", async () => {
		const process = new FakeLineProcess();
		const client = new JsonRpcLineClient(process);
		const sessionPromise = openAcp(client, "opencode", { cwd: "/work", externalSessionId: "session-1" });
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/resume", { cwd: "/work" });
		const session = await sessionPromise;
		const run = observer();
		const prompt = session.prompt("继续", run.value);
		await Promise.resolve();
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "处理中" } },
			},
		});
		let settled = false;
		void prompt.then(() => {
			settled = true;
		});
		await Promise.resolve();
		expect(settled).toBe(false);
		const request = process.writes.find((frame) => frame.method === "session/prompt");
		process.emit({ id: request?.id as string, result: { stopReason: "end_turn" } });
		await expect(prompt).resolves.toMatchObject({ status: "completed", text: "处理中" });
		expect(run.events).toHaveLength(1);

		const abortController = new AbortController();
		const cancelled = observer(abortController.signal);
		const second = session.prompt("停止", cancelled.value);
		await Promise.resolve();
		abortController.abort();
		await Promise.resolve();
		expect(process.writes.some((frame) => frame.method === "session/cancel")).toBe(true);
		await expect(second).resolves.toMatchObject({ status: "unconfirmed" });
		await session.close();
	});

	it("keeps a live Antigravity thinking stream past the inactivity window", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		try {
			const process = new FakeLineProcess();
			const opening = openAcp(new JsonRpcLineClient(process), "antigravity", { cwd: "/work" });
			await replyTo(process, "initialize", initializeResult());
			await replyTo(process, "session/new", { sessionId: "session-1" });
			const session = await opening;
			const run = observer();
			const prompt = session.prompt("审查 UI", { ...run.value, timeoutMs: 120_000 });
			const request = process.writes.find((frame) => frame.method === "session/prompt");
			for (let i = 0; i < 3; i++) {
				vi.advanceTimersByTime(119_000);
				await flush();
				process.emit({
					method: "session/update",
					params: {
						sessionId: "session-1",
						update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: `检查 ${i}` } },
					},
				});
			}
			process.emit({
				method: "session/update",
				params: {
					sessionId: "session-1",
					update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "完成" } },
				},
			});
			process.emit({ id: request?.id as string, result: { stopReason: "end_turn" } });
			await expect(prompt).resolves.toMatchObject({ status: "completed", text: "完成" });
			await session.close();
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([false, true])(
		"does not report an empty ACP answer as successful (permission request: %s)",
		async (permission) => {
			const process = new FakeLineProcess();
			const opening = openAcp(new JsonRpcLineClient(process), "antigravity", { cwd: "/work" });
			await replyTo(process, "initialize", initializeResult());
			await replyTo(process, "session/new", { sessionId: "session-1" });
			const session = await opening;
			const run = observer();
			const turn = session.prompt("请汇报进展", run.value);
			process.emit({
				method: "session/update",
				params: {
					sessionId: "session-1",
					update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking" } },
				},
			});
			if (permission) {
				process.emit({ method: "session/request_permission", id: 17, params: { sessionId: "session-1" } });
				expect(process.writes).toContainEqual({
					jsonrpc: "2.0",
					id: 17,
					result: { outcome: { outcome: "cancelled" } },
				});
			}
			await replyTo(process, "session/prompt", { stopReason: "end_turn" });
			await expect(turn).resolves.toMatchObject({
				status: "failed",
				errorMessage: expect.stringContaining(permission ? "interactive request" : "without a final answer"),
			});
			expect(run.events).toEqual([{ type: "thinking_delta", text: "Checking" }]);
			await session.close();
		},
	);
});

describe("Claude adapter", () => {
	it("parses model, tool content, and skips sidechains", () => {
		const history = readClaudeHistory(
			[
				JSON.stringify({ type: "system", session_id: "session-1", model: "claude-sonnet-4" }),
				JSON.stringify({
					type: "user",
					sessionId: "session-1",
					message: { role: "user", content: "检查项目" },
				}),
				JSON.stringify({
					type: "assistant",
					session_id: "session-1",
					message: {
						model: "claude-sonnet-4",
						content: [
							{ type: "thinking", thinking: "先查看目录" },
							{ type: "text", text: "我开始检查。" },
							{ type: "tool_use", name: "ls", input: { path: "." } },
						],
					},
				}),
				JSON.stringify({
					type: "assistant",
					session_id: "session-1",
					isSidechain: true,
					message: { content: [{ type: "text", text: "旁支内容" }] },
				}),
			],
			"session-1",
			"/work",
		);
		expect(history).toMatchObject({
			model: "claude-sonnet-4",
			modelProvider: "anthropic",
			messages: [
				{ role: "user", text: "检查项目" },
				{ role: "thinking", text: "先查看目录" },
				{ role: "assistant", text: "我开始检查。" },
				{ role: "tool", text: 'ls\n{"path":"."}' },
			],
		});
	});

	it("does not complete a turn until Claude emits result", async () => {
		const process = new FakeLineProcess();
		const session = await openClaude(process, { externalSessionId: "session-1" });
		const run = observer();
		const prompt = session.prompt("继续", run.value);
		await Promise.resolve();
		process.emit({
			type: "assistant",
			session_id: "session-1",
			message: { role: "assistant", content: [{ type: "text", text: "正在处理" }] },
		});
		expect(process.writes).toContainEqual({
			type: "user",
			message: { role: "user", content: [{ type: "text", text: "继续" }] },
		});
		let settled = false;
		void prompt.then(() => {
			settled = true;
		});
		await Promise.resolve();
		expect(settled).toBe(false);
		process.emit({ type: "result", subtype: "success", session_id: "session-1", result: "正在处理" });
		await expect(prompt).resolves.toMatchObject({ status: "completed", text: "正在处理" });
		expect(run.events).toEqual([{ type: "text_delta", text: "正在处理" }]);
		await session.close();
	});
});
