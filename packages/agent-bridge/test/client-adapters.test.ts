import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { openAcp, readAcpCatalog, readAcpHistory, readAcpModels } from "../src/acp.js";
import { openClaude, readClaudeHistory } from "../src/claude.js";
import { openCodex, readCodexCatalog, readCodexHistory, readCodexModels } from "../src/codex.js";
import { type AgentApprovalRequest, type AgentEvent, openExternalAgentSession } from "../src/index.js";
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
	const events: AgentEvent[] = [];
	const statuses: string[] = [];
	return {
		events,
		statuses,
		value: {
			signal,
			timeoutMs: 1_000,
			emit: (event: AgentEvent) => events.push(event),
			onStatus: (status: "running" | "waiting_user" | "waiting_external") => statuses.push(status),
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

function initializeV2Result() {
	return {
		protocolVersion: 2,
		capabilities: { session: {} },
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
	it("uses the ACP-provided option id and marks verified reads as reviewable", async () => {
		const process = new FakeLineProcess();
		const requestApproval = vi.fn(async (request: AgentApprovalRequest) => request.reviewable === true);
		const session = await openAcpApprovalSession(process, requestApproval);
		const turn = session.prompt("Review files", observer().value);
		requestAcpApproval(
			process,
			"read-custom",
			acpPermission({
				options: [{ optionId: "read-project-once", kind: "allow_once" }],
				toolCall: {
					toolCallId: "read-custom-operation",
					name: "read",
					kind: "read",
					status: "pending",
					rawInput: { path: "/work/README.md" },
				},
			}),
		);
		await flush();
		expect(requestApproval).toHaveBeenCalledWith(
			expect.objectContaining({ operationId: "read-custom-operation", reviewable: true }),
			expect.any(AbortSignal),
		);
		expect(process.responses("read-custom")).toEqual([
			{ outcome: { outcome: "selected", optionId: "read-project-once" } },
		]);
		await replyTo(process, "session/prompt", { stopReason: "cancelled" });
		await expect(turn).resolves.toMatchObject({ status: "cancelled" });
		await session.close();
	});

	it.each(["waiting_user", "waiting_external"] as const)("persists the ACP %s task state", async (status) => {
		const root = await mkdtemp(join(tmpdir(), "agent-bridge-status-"));
		try {
			const taskId = "f11a0f19-d7c8-4be4-8793-fbcfa8a5b0d1";
			const store = new AgentTaskStore(root);
			const attempt = {
				version: 1 as const,
				attempt: 1,
				client: "opencode" as const,
				cwd: "/work",
				task: {
					taskId,
					requestId: taskId,
					executionId: taskId,
					targetId: "fixture",
					status,
					prompt: "Inspect the project",
					createdAt: 1,
					updatedAt: 2,
				},
				resumable: false,
			};

			store.save(attempt);
			expect(store.read(taskId)?.task.status).toBe(status);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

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
				toolCall: {
					toolCallId: "read-outside",
					name: "read",
					kind: "read",
					status: "pending",
					rawInput: { path: "/outside/README.md" },
				},
			}),
			acpPermission({
				toolCall: {
					toolCallId: "read-traversal",
					name: "read",
					kind: "read",
					status: "pending",
					rawInput: { path: "../outside/README.md" },
				},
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

it("reports the active Codex model and fills missing public output once per item", async () => {
	const process = new FakeLineProcess();
	const opening = openCodex(new JsonRpcLineClient(process, "codex"), "/work");
	await replyTo(process, "initialize", {});
	await replyTo(process, "thread/start", { thread: { id: "thread-a", cwd: "/work" }, model: "current" });
	const session = await opening;
	expect(session.model).toBe("current");
	const { value, events } = observer();
	const result = session.prompt("Check", value);
	await replyTo(process, "turn/start", { turn: { id: "turn-a" } });
	const complete = (item: Record<string, unknown>) =>
		process.emit({ method: "item/completed", params: { ...codexTarget, item } });
	const delta = (itemId: string, chunk: string) =>
		process.emit({
			method: "item/commandExecution/outputDelta",
			params: { ...codexTarget, itemId, delta: chunk },
		});
	complete({ type: "reasoning", id: "one", summary: ["summary"], content: ["private"] });
	complete({ type: "reasoning", id: "two", content: ["private"] });
	delta("a", "par");
	delta("b", "done");
	complete({ type: "commandExecution", id: "b", aggregatedOutput: "done" });
	complete({ type: "commandExecution", id: "a", aggregatedOutput: "partial" });
	complete({ type: "commandExecution", id: "c", aggregatedOutput: "only final" });
	process.emit({
		method: "turn/completed",
		params: { threadId: "thread-a", turn: { id: "turn-a", status: "completed" } },
	});
	await expect(result).resolves.toMatchObject({ status: "completed" });
	expect(events).toEqual([
		{ type: "thinking_delta", text: "summary" },
		{ type: "tool_output", callId: "a", text: "par" },
		{ type: "tool_output", callId: "b", text: "done" },
		{ type: "tool_output", callId: "a", text: "tial" },
		{ type: "tool_output", callId: "c", text: "only final" },
	]);
	await session.close();
});

describe("Codex usage", () => {
	it("recovers sessions hidden by an exact cwd filter and normalizes the returned path", async () => {
		const process = new FakeLineProcess();
		const catalog = readCodexCatalog(process, "C:/Work/Project");
		await replyTo(process, "initialize", {});
		await replyTo(process, "thread/list", {
			data: [{ id: "hidden", cwd: "C:/Other/Project" }],
		});
		await replyTo(
			process,
			"thread/list",
			{ nextCursor: "more", data: [{ id: "kept", cwd: "c:/work/project/" }] },
			(params) => params.cwd === undefined,
		);
		await expect(catalog).resolves.toMatchObject({
			sessions: [{ externalSessionId: "kept", cwd: "C:/Work/Project" }],
			nextCursor: "567agent:codex:all:more",
		});
	});

	it("normalizes a Windows file URI returned by the Codex catalog", async () => {
		const process = new FakeLineProcess();
		const reading = readCodexCatalog(process, "C:/Work/Project");
		await replyTo(process, "initialize", {});
		await replyTo(process, "thread/list", {
			data: [{ id: "uri-thread", cwd: "file:///C:/Work/Project/" }],
		});
		expect(await reading).toMatchObject({
			sessions: [{ externalSessionId: "uri-thread", cwd: "C:/Work/Project" }],
		});
	});

	it("switches to an unfiltered cursor when a full filtered page may hide later project sessions", async () => {
		const process = new FakeLineProcess();
		const first = readCodexCatalog(process, "/work");
		await replyTo(process, "initialize", {});
		await replyTo(process, "thread/list", {
			nextCursor: "filtered-more",
			data: Array.from({ length: 50 }, (_, index) => ({ id: `work-${index}`, cwd: "/work" })),
		});
		await replyTo(
			process,
			"thread/list",
			{
				nextCursor: "all-more",
				data: Array.from({ length: 50 }, (_, index) => ({ id: `other-${index}`, cwd: "/other" })),
			},
			(params) => params.cwd === undefined,
		);
		await expect(first).resolves.toMatchObject({ nextCursor: "567agent:codex:all:all-more" });

		const second = readCodexCatalog(process, "/work", "567agent:codex:all:all-more");
		await replyTo(process, "initialize", {});
		await replyTo(
			process,
			"thread/list",
			{ data: [{ id: "later", cwd: "/work" }] },
			(params) => params.cursor === "all-more",
		);
		await expect(second).resolves.toMatchObject({ sessions: [{ externalSessionId: "later" }] });
	});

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
		expect(result.messages[1]).toMatchObject({
			turnId: "turn1",
			text: "Final",
			model: "original-model",
			usage: { totalTokens: 7 },
		});
		expect(result.usageSummary).toMatchObject({
			own: { usage: { totalTokens: 7 }, turnsWithUsage: 1, complete: true },
			withSubagents: { usage: { totalTokens: 21 }, subagents: 2, turnsWithUsage: 3, complete: false },
		});
	});
});

describe("Antigravity ACP search turns", () => {
	async function startSearch(version: 1 | 2, signal?: AbortSignal) {
		const process = new FakeLineProcess();
		const opening = openExternalAgentSession(process, {
			client: "antigravity",
			cwd: "/work",
			sessionId: "local",
			resumeExternalSessionId: "session-1",
		});
		await replyTo(process, "initialize", version === 1 ? initializeResult() : initializeV2Result());
		await replyTo(process, "session/resume", { sessionId: "session-1", cwd: "/work" });
		const session = await opening;
		onTestFinished(() => session.close());
		const run = observer(signal);
		const turn = session.prompt("分批搜索并汇总", { ...run.value, timeoutMs: 600_000 });
		const update = (update: Record<string, unknown>, sessionId = "session-1") => {
			process.emit({ method: "session/update", params: { sessionId, update } });
		};
		return { process, run, turn, update };
	}

	it("streams seven batches of parallel searches on one prompt until the v1 receipt", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const { process, run, turn, update } = await startSearch(1);
		update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "正在查询。" } });
		const started = [];
		for (let batch = 1; batch <= 7; batch++) {
			const left = `${batch}-a`;
			const right = `${batch}-b`;
			for (const toolCallId of [left, right]) {
				update({
					sessionUpdate: "tool_call",
					toolCallId,
					title: "web_search",
					kind: "search",
					status: "pending",
					rawInput: { query: toolCallId },
				});
				started.push({ type: "tool_started", toolName: "web_search", callId: toolCallId });
			}
			update({ sessionUpdate: "tool_call_update", toolCallId: left, status: "in_progress" });
			update({ sessionUpdate: "tool_call_update", toolCallId: right, status: "completed" });
			update({
				sessionUpdate: "tool_call_update",
				toolCallId: right,
				content: [{ type: "content", content: { type: "text", text: "搜索结果" } }],
			});
			update({ sessionUpdate: "usage_update", used: 20, size: 100 });
			// The turn exceeds an hour, but each batch stays within the ten-minute idle window.
			await vi.advanceTimersByTimeAsync(550_000);
			expect(run.statuses.at(-1)).toBe("running");
			update({ sessionUpdate: "tool_call_update", toolCallId: left, status: batch === 2 ? "failed" : "completed" });
		}
		expect(run.statuses).not.toContain("waiting_user");
		expect(run.events.filter((event) => event.type === "tool_started")).toEqual(started);
		expect(run.events).toContainEqual(expect.objectContaining({ type: "tool_output", callId: "2-a", isError: true }));
		expect(run.events).toContainEqual(
			expect.objectContaining({
				type: "tool_output",
				callId: "7-b",
				text: expect.stringMatching(/7-b.*搜索结果/su),
				snapshot: { toolName: "web_search", toolStatus: "completed" },
			}),
		);
		update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "汇总完成。" } });
		await replyTo(process, "session/prompt", { stopReason: "end_turn", usage: { totalTokens: 75 } });
		await expect(turn).resolves.toMatchObject({
			status: "completed",
			text: "正在查询。汇总完成。",
			usage: { totalTokens: 75 },
		});
		expect(process.writes.filter(({ method }) => method === "session/prompt")).toHaveLength(1);
	});

	it.each([false, true])("declines a question and checks for a subsequent answer (reply: %s)", async (replied) => {
		const { process, turn, update } = await startSearch(1);
		update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "需要确认范围。" } });
		process.emit({
			method: "user-question/ask",
			id: 42,
			params: { sessionId: "session-1", question: "搜索哪些来源？" },
		});
		expect(process.responses(42)).toEqual([{ cancelled: true }]);
		if (replied)
			update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "仅汇总现有结果。" } });
		await replyTo(process, "session/prompt", { stopReason: "end_turn" });
		await expect(turn).resolves.toMatchObject(
			replied
				? { status: "completed", text: "需要确认范围。仅汇总现有结果。" }
				: {
						status: "failed",
						text: "需要确认范围。",
						errorMessage: expect.stringContaining("interactive request"),
					},
		);
	});

	it("ignores an initial v2 idle snapshot and merges streamed tool content by ID", async () => {
		const { process, run, turn, update } = await startSearch(2);
		update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
		update({ sessionUpdate: "state_update", state: "running" });
		update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "正在查询。" } });
		await replyTo(process, "session/prompt", { messageId: "input" });
		await flush();
		update({ sessionUpdate: "tool_call_update", toolCallId: "a", title: "web_search", status: "in_progress" });
		update({ sessionUpdate: "state_update", state: "requires_action" });
		update({ sessionUpdate: "tool_call_update", toolCallId: "b", title: "web_search", status: "completed" });
		expect(run.statuses.at(-1)).toBe("waiting_user");
		update({ sessionUpdate: "state_update", state: "running" });
		for (const text of ["第一条", "第二条"]) {
			update({
				sessionUpdate: "tool_call_content_chunk",
				toolCallId: "a",
				content: { type: "content", content: { type: "text", text } },
			});
		}
		update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" });
		update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "汇总完成。" } });
		update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
		await expect(turn).resolves.toMatchObject({ status: "completed", text: "正在查询。汇总完成。" });
		expect(run.events).toContainEqual(
			expect.objectContaining({
				type: "tool_output",
				callId: "a",
				text: expect.stringMatching(/第一条.*第二条/su),
				snapshot: { toolName: "web_search", toolStatus: "completed" },
			}),
		);
	});

	it.each(["before", "after"])(
		"excludes background output when the v2 prompt receipt arrives %s idle in the same read",
		async (order) => {
			const { process, turn, update } = await startSearch(2);
			const request = process.writes.find(({ method }) => method === "session/prompt");
			const receipt = { id: request?.id, result: { messageId: "input" } };
			if (order === "before") process.emit(receipt);
			update({ sessionUpdate: "state_update", state: "running" });
			update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "搜索完成。" } });
			update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
			update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "后台消息。" } });
			if (order === "after") process.emit(receipt);
			await expect(turn).resolves.toMatchObject({ status: "completed", text: "搜索完成。" });
		},
	);

	it("matches a user-only v2 cancellation to the inserted message instead of an earlier idle", async () => {
		const { process, turn, update } = await startSearch(2);
		update({ sessionUpdate: "user_message", messageId: "old", content: [{ type: "text", text: "旧消息" }] });
		update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
		update({
			sessionUpdate: "user_message",
			messageId: "input",
			content: [{ type: "text", text: "分批搜索并汇总" }],
		});
		update({ sessionUpdate: "state_update", state: "idle", stopReason: "cancelled" });
		await replyTo(process, "session/prompt", { messageId: "input" });
		await expect(turn).resolves.toMatchObject({ status: "cancelled" });
	});

	it("keeps the first active search across a long sequence of short tools", async () => {
		const { process, turn, run, update } = await startSearch(1);
		update({
			sessionUpdate: "tool_call",
			toolCallId: "long",
			title: "web_search",
			status: "in_progress",
			rawInput: { query: "慢查询" },
		});
		for (let index = 0; index < 130; index++) {
			update({ sessionUpdate: "tool_call", toolCallId: String(index), title: "read_file", status: "completed" });
		}
		update({ sessionUpdate: "tool_call_update", toolCallId: "long", status: "completed" });
		expect(run.events.at(-1)).toMatchObject({
			type: "tool_output",
			callId: "long",
			text: expect.stringContaining("慢查询"),
			snapshot: { toolName: "web_search", toolStatus: "completed" },
		});
		await replyTo(process, "session/prompt", { stopReason: "end_turn" });
		await expect(turn).resolves.toMatchObject({
			status: "failed",
			errorMessage: expect.stringContaining("without a final answer"),
		});
	});

	it.each([
		["max_turn_requests", "failed"],
		["max_tokens", "failed"],
		["refusal", "failed"],
		["cancelled", "cancelled"],
		["error", "failed"],
		["unknown", "unconfirmed"],
		[undefined, "unconfirmed"],
	] as const)(
		"preserves partial text when v2 stops with %s before the insertion receipt",
		async (stopReason, status) => {
			const { process, turn, update } = await startSearch(2);
			update({ sessionUpdate: "state_update", state: "running" });
			update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "正在查询。" } });
			update({ sessionUpdate: "state_update", state: "idle", stopReason, usage: { totalTokens: 50 } });
			await replyTo(process, "session/prompt", { messageId: "input" });
			await expect(turn).resolves.toMatchObject({ status, text: "正在查询。", usage: { totalTokens: 50 } });
		},
	);

	it.each([1, 2] as const)("treats an Antigravity quota notice as a failure on v%s", async (version) => {
		const { process, turn, update } = await startSearch(version);
		const text =
			"\u26a0 Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 5m30s.";
		update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
		if (version === 2) {
			await replyTo(process, "session/prompt", { messageId: "input" });
			update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
		} else {
			await replyTo(process, "session/prompt", { stopReason: "end_turn" });
		}
		await expect(turn).resolves.toMatchObject({ status: "failed", errorMessage: text, resumable: false });
	});

	it("does not let late search progress prolong an unconfirmed cancellation", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const controller = new AbortController();
		const { process, turn, update } = await startSearch(1, controller.signal);
		update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "正在查询。" } });
		controller.abort();
		await vi.advanceTimersByTimeAsync(500_000);
		update({ sessionUpdate: "tool_call_update", toolCallId: "late", title: "web_search", status: "in_progress" });
		await vi.advanceTimersByTimeAsync(100_000);
		await expect(Promise.race([turn, Promise.resolve("still pending")])).resolves.toMatchObject({
			status: "unconfirmed",
			text: "正在查询。",
		});
		expect(process.writes.filter(({ method }) => method === "session/cancel")).toHaveLength(1);
		expect(process.writes.filter(({ method }) => method === "session/prompt")).toHaveLength(1);
	});

	it.each(["disconnect", "timeout"])("returns partial output on %s after v2 insertion", async (ending) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const { process, turn, update } = await startSearch(2);
		update({ sessionUpdate: "state_update", state: "running" });
		update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "正在查询。" } });
		await replyTo(process, "session/prompt", { messageId: "input" });
		await flush();
		if (ending === "disconnect") process.exit();
		else {
			await vi.advanceTimersByTimeAsync(500_000);
			update({ sessionUpdate: "tool_call_update", toolCallId: "other", status: "in_progress" }, "another-session");
			await vi.advanceTimersByTimeAsync(100_000);
		}
		await flush();
		await expect(Promise.race([turn, Promise.resolve("still pending")])).resolves.toMatchObject({
			status: "unconfirmed",
			text: "正在查询。",
			errorMessage: expect.stringContaining(ending === "disconnect" ? "exited" : "idle timeout"),
		});
		expect(process.writes.filter(({ method }) => method === "session/prompt")).toHaveLength(1);
	});
});

describe("ACP adapter", () => {
	it("negotiates ACP v2 and lists sessions from the baseline session capability", async () => {
		const process = new FakeLineProcess();
		const promise = readAcpCatalog(process, "opencode", "/work");
		await replyTo(process, "initialize", initializeV2Result());
		expect(process.writes.find(({ method }) => method === "initialize")?.params).toMatchObject({
			protocolVersion: 2,
			info: { name: "agent567" },
		});
		await replyTo(process, "session/list", {
			sessions: [{ sessionId: "v2-session", cwd: "/work", title: "ACP v2" }],
		});
		await expect(promise).resolves.toMatchObject({
			sessions: [{ externalSessionId: "v2-session", title: "ACP v2" }],
		});
	});

	it("waits for ACP v2 idle state after prompt insertion and sends an idempotency key", async () => {
		const process = new FakeLineProcess();
		const opening = openAcp(new JsonRpcLineClient(process), "opencode", {
			cwd: "/work",
			idempotencyKey: "request-1",
		});
		await replyTo(process, "initialize", initializeV2Result());
		await replyTo(process, "session/new", { sessionId: "v2-session", cwd: "/work" });
		const session = await opening;
		const run = observer();
		const prompt = session.prompt("检查项目", run.value);
		await replyTo(process, "session/prompt", { messageId: "message-1" });
		process.emit({
			method: "session/update",
			params: {
				sessionId: "v2-session",
				update: { sessionUpdate: "state_update", state: "running" },
			},
		});
		process.emit({
			method: "session/update",
			params: {
				sessionId: "v2-session",
				update: {
					sessionUpdate: "agent_message_chunk",
					messageId: "assistant-1",
					content: { type: "text", text: "已检查" },
				},
			},
		});
		process.emit({
			method: "session/update",
			params: {
				sessionId: "v2-session",
				update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
			},
		});
		await expect(prompt).resolves.toMatchObject({ status: "completed", text: "已检查" });
		expect(process.writes.find(({ method }) => method === "session/prompt")?.params).toMatchObject({
			idempotencyKey: "request-1",
		});
		expect(run.statuses).toContain("running");
		await session.close();
	});

	it("replays ACP v2 history through session/resume until replay_complete", async () => {
		const process = new FakeLineProcess();
		const history = readAcpHistory(process, "opencode", "/work", "v2-session");
		await replyTo(process, "initialize", initializeV2Result());
		await replyTo(process, "session/resume", {
			sessionId: "v2-session",
			cwd: "/work",
			configOptions: [{ id: "model", category: "model", currentValue: "vendor/model" }],
		});
		expect(process.writes.find(({ method }) => method === "session/resume")?.params).toMatchObject({
			replayFrom: { type: "start" },
		});
		for (const update of [
			{ sessionUpdate: "user_message", messageId: "user-1", content: [{ type: "text", text: "检查" }] },
			{ sessionUpdate: "tool_call_update", toolCallId: "a", title: "web_search", status: "in_progress" },
			{
				sessionUpdate: "tool_call_content_chunk",
				toolCallId: "a",
				content: { type: "content", content: { type: "text", text: "查询结果" } },
			},
			{ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" },
			{ sessionUpdate: "agent_message", messageId: "assistant-1", content: [{ type: "text", text: "已读取" }] },
			{ sessionUpdate: "agent_message_chunk", messageId: "assistant-1", content: [{ type: "text", text: "项目" }] },
		]) {
			process.emit({ method: "session/update", params: { sessionId: "v2-session", update } });
		}
		process.emit({
			method: "session/update",
			params: { sessionId: "v2-session", update: { sessionUpdate: "replay_complete" } },
		});
		await expect(history).resolves.toMatchObject({
			model: "vendor/model",
			stateFreshness: "replayed",
			messages: [
				{ role: "user", text: "检查" },
				{ role: "tool", callId: "a", toolName: "web_search", toolStatus: "completed", text: "查询结果" },
				{ role: "assistant", text: "已读取项目" },
			],
		});
	});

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

	it("accepts normalized ACP workspace paths and alternate directory fields", async () => {
		const process = new FakeLineProcess();
		const promise = readAcpCatalog(process, "opencode", "/work");
		await replyTo(process, "initialize", initializeResult());
		await flush();
		await replyTo(process, "session/list", {
			sessions: [
				{ sessionId: "trailing", cwd: "/work/", title: "Trailing slash" },
				{ sessionId: "file-uri", directory: "file:///work", title: "File URI" },
				{ sessionId: "outside", cwd: "/other", title: "Outside" },
			],
		});
		await expect(promise).resolves.toMatchObject({
			sessions: [{ externalSessionId: "trailing" }, { externalSessionId: "file-uri" }],
		});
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

	it("rebuilds ACP history message indexes after trimming old entries", async () => {
		const process = new FakeLineProcess();
		const history = readAcpHistory(process, "opencode", "/work", "session-1");
		await replyTo(process, "initialize", initializeResult());
		await flush();
		for (let index = 1; index <= 513; index += 1) {
			process.emit({
				method: "session/update",
				params: {
					sessionId: "session-1",
					update: {
						sessionUpdate: "user_message",
						messageId: `message-${index}`,
						content: { type: "text", text: `message ${index}` },
					},
				},
			});
		}
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: {
					sessionUpdate: "user_message",
					messageId: "message-2",
					content: { type: "text", text: "message 2 updated" },
				},
			},
		});
		await replyTo(process, "session/load", {});
		const result = await history;
		expect(result.truncated).toBe(true);
		expect(result.messages).toHaveLength(512);
		expect(result.messages[0]).toMatchObject({ role: "user", text: "message 2 updated" });
		expect(result.messages[1]).toMatchObject({ role: "user", text: "message 3" });
	});

	it("keeps ACP model, thinking, and tool details when updates use nested content fields", async () => {
		const process = new FakeLineProcess();
		const opening = openAcp(new JsonRpcLineClient(process), "opencode", { cwd: "/work" });
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/new", {
			sessionId: "session-1",
			configOptions: [{ id: "model", category: "model", currentValue: "openai/gpt-6.2-sol" }],
		});
		const session = await opening;
		const run = observer();
		const prompt = session.prompt("检查", run.value);
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: { sessionUpdate: "agent_thought_chunk", content: [{ type: "text", text: "先读取项目" }] },
			},
		});
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: {
					sessionUpdate: "tool_call_update",
					toolCallId: "call-1",
					name: "read_file",
					rawInput: { filePath: "README.md" },
					content: [{ type: "text", text: "项目说明" }],
					status: "completed",
				},
			},
		});
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: { sessionUpdate: "agent_message_chunk", content: [{ type: "text", text: "检查完成" }] },
			},
		});
		await replyTo(process, "session/prompt", { stopReason: "end_turn" });
		await expect(prompt).resolves.toMatchObject({ status: "completed", text: "检查完成" });
		expect(run.events).toEqual([
			{ type: "thinking_delta", text: "先读取项目" },
			{ type: "tool_started", toolName: "read_file", callId: "call-1" },
			expect.objectContaining({ type: "tool_output", callId: "call-1", text: expect.stringContaining("项目说明") }),
			{ type: "text_delta", text: "检查完成" },
		]);
		await session.close();
	});

	it("retains sparse tool state and legacy model notifications when reopening ACP history", async () => {
		const process = new FakeLineProcess();
		const history = readAcpHistory(process, "opencode", "/work", "session-1");
		await replyTo(process, "initialize", initializeResult());
		await flush();
		for (const update of [
			{ sessionUpdate: "current_model_update", currentModelId: "vendor/current-model" },
			{ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Check files" } },
			{
				sessionUpdate: "tool_call",
				toolCallId: "call-1",
				title: "read_file",
				status: "pending",
				rawInput: { path: "README.md" },
			},
			{ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" },
			{
				sessionUpdate: "tool_call_update",
				toolCallId: "call-1",
				content: [{ type: "content", content: { type: "text", text: "Project description" } }],
			},
			{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checked" } },
		]) {
			process.emit({ method: "session/update", params: { sessionId: "session-1", update } });
		}
		await replyTo(process, "session/load", {});
		await expect(history).resolves.toMatchObject({
			model: "vendor/current-model",
			messages: [
				{ role: "user", text: "Check files" },
				{
					role: "tool",
					toolName: "read_file",
					toolStatus: "completed",
					text: expect.stringContaining("Project description"),
				},
				{ role: "assistant", text: "Checked", model: "vendor/current-model" },
			],
		});
	});

	it("merges sequential ACP tool updates when the adapter omits tool call IDs", async () => {
		const process = new FakeLineProcess();
		const opening = openAcp(new JsonRpcLineClient(process), "opencode", { cwd: "/work" });
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/new", { sessionId: "session-1" });
		const session = await opening;
		const run = observer();
		const prompt = session.prompt("检查", run.value);
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: {
					sessionUpdate: "tool_call",
					title: "read_file",
					status: "pending",
					rawInput: { path: "README.md" },
				},
			},
		});
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: {
					sessionUpdate: "tool_call_update",
					status: "completed",
					content: [{ type: "text", text: "Project description" }],
				},
			},
		});
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "完成" } },
			},
		});
		await replyTo(process, "session/prompt", { stopReason: "end_turn" });
		await expect(prompt).resolves.toMatchObject({ status: "completed", text: "完成" });
		expect(run.events).toEqual([
			{ type: "tool_started", toolName: "read_file", callId: "acp:tool:1" },
			expect.objectContaining({
				type: "tool_output",
				callId: "acp:tool:1",
				text: expect.stringContaining("README.md"),
			}),
			expect.objectContaining({
				type: "tool_output",
				callId: "acp:tool:1",
				text: expect.stringContaining("Project description"),
			}),
			{ type: "text_delta", text: "完成" },
		]);
		await session.close();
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

	it("reports ACP approval and background waiting states while the prompt remains open", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		try {
			const process = new FakeLineProcess();
			const approval = deferredApproval();
			const sessionPromise = openAcpApprovalSession(process, approval.callback);
			const session = await sessionPromise;
			const run = observer();
			const prompt = session.prompt("继续", { ...run.value, timeoutMs: 10_000 });
			await flush();
			process.emit({
				method: "session/update",
				params: {
					sessionId: "session-1",
					update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "已开始" } },
				},
			});
			process.emit({
				method: "session/update",
				params: { sessionId: "session-1", update: { sessionUpdate: "usage_update", used: 10, size: 100 } },
			});
			await vi.advanceTimersByTimeAsync(1_500);
			expect(run.statuses).toContain("waiting_external");
			requestAcpApproval(process, 21);
			await flush();
			expect(run.statuses).toContain("waiting_user");
			approval.decide(true);
			await flush();
			expect(run.statuses.at(-1)).toBe("running");
			const request = process.writes.find((frame) => frame.method === "session/prompt");
			process.emit({ id: request?.id as string, result: { stopReason: "cancelled" } });
			await expect(prompt).resolves.toMatchObject({ status: "cancelled" });
			await session.close();
		} finally {
			vi.useRealTimers();
		}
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

describe("external reasoning selection", () => {
	const repeatedEfforts = [
		...Array.from({ length: 32 }, () => ({ reasoningEffort: "low" })),
		{ reasoningEffort: "high" },
	];
	const effortOption = {
		id: "effort",
		category: "thought_level",
		type: "select",
		currentValue: "low",
		options: [
			{ value: "low", name: "Low" },
			{ value: "high", name: "High" },
		],
	};
	it("bounds ACP names and counts distinct effort IDs across groups before applying the limit", async () => {
		const process = new FakeLineProcess();
		const result = readAcpModels(process, "antigravity", "/work", "session-1");
		const id = "m".repeat(512);
		const label = "名".repeat(255);
		const longLabel = `${label}\u{1F50D}extra`;
		const invalidId = `${id}x`;
		const low = { value: "low", name: "Low" };
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/resume", {
			configOptions: [
				{
					id: "model",
					type: "select",
					currentValue: invalidId,
					options: [{ value: id, name: longLabel }, { value: invalidId }],
				},
				{
					...effortOption,
					currentValue: "e".repeat(129),
					options: [
						{ options: Array.from({ length: 32 }, () => low) },
						{
							options: [
								{ value: "low", name: "Duplicate" },
								{ value: "high", name: longLabel },
								{ value: "max", name: longLabel },
							],
						},
					],
				},
			],
		});
		const catalog = await result;
		expect(catalog.current).toBeUndefined();
		expect(catalog.options).toEqual([{ id, label }]);
		expect(catalog.reasoning?.current).toBeUndefined();
		expect(catalog.reasoning?.options).toEqual([
			{ id: "low", label: "Low" },
			{ id: "high", label },
			{ id: "max", label },
		]);
	});

	it("keeps the advertised Codex default when earlier levels repeat", async () => {
		const process = new FakeLineProcess();
		const result = readCodexModels(process, "/work", "thread-1");
		await replyTo(process, "initialize", {});
		await replyTo(process, "thread/list", { data: [{ id: "thread-1", cwd: "/work", model: "m".repeat(513) }] });
		await replyTo(process, "model/list", {
			data: [{ id: "m", defaultReasoningEffort: "high", supportedReasoningEfforts: repeatedEfforts }],
		});
		const catalog = await result;
		expect(catalog.current).toBeUndefined();
		expect(catalog.options).toMatchObject([
			{ id: "m", reasoning: { default: "high", options: [{ id: "low" }, { id: "high" }] } },
		]);
	});

	it.each(["antigravity", "codex"] as const)("omits an oversized model reported by %s at startup", async (client) => {
		const process = new FakeLineProcess();
		const opening = openExternalAgentSession(process, { client, cwd: "/work", sessionId: "local" });
		const model = "m".repeat(513);
		await replyTo(process, "initialize", client === "codex" ? {} : initializeResult());
		if (client === "codex") await replyTo(process, "thread/start", { thread: { id: "thread-1" }, model });
		else await replyTo(process, "session/new", { sessionId: "session-1", models: { currentModelId: model } });
		const session = await opening;
		onTestFinished(() => session.close());
		expect(session.model).toBeUndefined();
	});

	it("reads ACP levels without changing settings", async () => {
		const process = new FakeLineProcess();
		const result = readAcpModels(process, "opencode", "/work", "session-1");
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/resume", { configOptions: [effortOption] });
		await expect(result).resolves.toMatchObject({
			reasoning: { current: "low", options: [{ id: "low" }, { id: "high" }] },
		});
		expect(process.writes.some((frame) => frame.method === "session/set_config_option")).toBe(false);
	});
	it("selects ACP effort and waits for confirmation before sending the prompt", async () => {
		const process = new FakeLineProcess();
		const opening = openAcp(new JsonRpcLineClient(process), "antigravity", { cwd: "/work", reasoningEffort: "high" });
		await replyTo(process, "initialize", initializeResult());
		const options = [...Array.from({ length: 32 }, () => effortOption.options[0]), effortOption.options[1]];
		await replyTo(process, "session/new", { sessionId: "session-1", configOptions: [{ ...effortOption, options }] });
		await replyTo(process, "session/set_config_option", {
			configOptions: [{ ...effortOption, currentValue: "high" }],
		});
		const session = await opening;
		expect(process.writes.find((frame) => frame.method === "session/set_config_option")?.params).toEqual({
			sessionId: "session-1",
			configId: "effort",
			value: "high",
		});
		const result = session.prompt("check", observer().value);
		await replyTo(process, "session/prompt", { stopReason: "cancelled" });
		await expect(result).resolves.toMatchObject({ status: "cancelled" });
		await session.close();
	});
	it("rejects ACP levels that are not advertised without sending a prompt", async () => {
		const process = new FakeLineProcess();
		const client = new JsonRpcLineClient(process);
		const opening = openAcp(client, "opencode", { cwd: "/work", reasoningEffort: "max" });
		const rejected = expect(opening).rejects.toThrow("did not advertise");
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/new", { sessionId: "session-1", configOptions: [effortOption] });
		await rejected;
		expect(process.writes.some((frame) => frame.method === "session/prompt")).toBe(false);
		await client.close();
	});
	it("validates ACP effort against the configuration returned after switching models", async () => {
		const process = new FakeLineProcess();
		const client = new JsonRpcLineClient(process);
		const model = {
			id: "model",
			category: "model",
			type: "select",
			currentValue: "old",
			options: [{ value: "old" }, { value: "new" }],
		};
		const opening = openAcp(client, "opencode", { cwd: "/work", model: "new", reasoningEffort: "high" });
		const rejected = expect(opening).rejects.toThrow("did not advertise");
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/new", { sessionId: "session-1", configOptions: [model, effortOption] });
		await replyTo(process, "session/set_config_option", { configOptions: [{ ...model, currentValue: "new" }] });
		await rejected;
		expect(process.writes.filter((frame) => frame.method === "session/set_config_option")).toHaveLength(1);
		expect(process.writes.some((frame) => frame.method === "session/prompt")).toBe(false);
		await client.close();
	});
	it("reads Codex per-model levels and defaults", async () => {
		const process = new FakeLineProcess();
		const result = readCodexModels(process, "/work", "thread-1");
		await replyTo(process, "initialize", {});
		await replyTo(process, "thread/list", { data: [{ id: "thread-1", cwd: "/work", model: "m" }] });
		await replyTo(process, "model/list", {
			data: [
				{
					id: "m",
					displayName: "Model",
					defaultReasoningEffort: "high",
					supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }],
				},
			],
		});
		await expect(result).resolves.toMatchObject({
			current: "m",
			options: [{ id: "m", reasoning: { default: "high", options: [{ id: "low" }, { id: "high" }] } }],
		});
	});
	it.each(["high", "invalid"])("validates Codex effort %s against the resumed model", async (effort) => {
		const process = new FakeLineProcess();
		const client = new JsonRpcLineClient(process, "codex");
		const opening = openCodex(client, "/work", undefined, undefined, false, undefined, "m", effort);
		const rejected = effort === "invalid" ? expect(opening).rejects.toThrow("does not advertise") : undefined;
		await replyTo(process, "initialize", {});
		await replyTo(process, "model/list", {
			data: [{ id: "m", supportedReasoningEfforts: repeatedEfforts }],
		});
		await replyTo(process, "thread/start", { thread: { id: "thread-1", cwd: "/work" }, model: "m" });
		if (rejected) {
			await rejected;
			expect(process.writes.some((frame) => frame.method === "turn/start")).toBe(false);
			await client.close();
			return;
		}
		const session = await opening;
		const result = session.prompt("check", observer().value);
		await replyTo(process, "turn/start", { turn: { id: "turn-1" } });
		expect(process.writes.find((frame) => frame.method === "turn/start")?.params).toMatchObject({
			model: "m",
			effort: "high",
		});
		process.emit({
			method: "turn/completed",
			params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } },
		});
		await result;
		await session.close();
	});
});

describe("Antigravity model configuration compatibility", () => {
	const modelOption = {
		id: "model",
		category: "model",
		type: "select",
		currentValue: "gemini-helium",
		options: [
			{ value: "gemini-helium", name: "Gemini Helium" },
			{ value: "gemini-4-hydrogen", name: "Gemini Hydrogen" },
		],
	};
	const thoughtOption = {
		id: "thought_level",
		category: "thought_level",
		type: "select",
		currentValue: "high",
		options: ["low", "medium", "high", "xhigh"].map((value) => ({ value, name: value })),
	};
	const legacy = {
		currentModelId: "gemini-helium-high",
		availableModels: [
			{ modelId: "gemini-helium-high", name: "Gemini Helium (High)" },
			{ modelId: "gemini-4-hydrogen-high", name: "Gemini Hydrogen (High)" },
		],
	};

	it("rejects a mismatched legacy model confirmation even if the reported ID is too long", async () => {
		const process = new FakeLineProcess();
		const client = new JsonRpcLineClient(process);
		onTestFinished(() => client.close());
		const opening = openAcp(client, "antigravity", { cwd: "/work", model: "gemini-4-hydrogen-high" });
		const rejected = expect(opening).rejects.toThrow("did not select");
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/new", { sessionId: "session-1", models: legacy });
		await replyTo(process, "session/set_model", { currentModelId: "m".repeat(513) });
		await rejected;
	});

	it("lists modern models separately from reasoning levels when both wire formats are returned", async () => {
		const process = new FakeLineProcess();
		const result = readAcpModels(process, "antigravity", "/work", "session-1");
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/resume", { models: legacy, configOptions: [modelOption, thoughtOption] });
		await expect(result).resolves.toMatchObject({
			current: "gemini-helium",
			options: [
				{ id: "gemini-helium", label: "Gemini Helium" },
				{ id: "gemini-4-hydrogen", label: "Gemini Hydrogen" },
			],
			reasoning: { current: "high", options: ["low", "medium", "high", "xhigh"].map((id) => ({ id, label: id })) },
		});
	});

	it.each([false, true])("selects a modern or previously saved legacy model (legacy: %s)", async (oldChoice) => {
		const process = new FakeLineProcess();
		const requested = oldChoice ? "gemini-4-hydrogen-high" : "gemini-4-hydrogen";
		const opening = openAcp(new JsonRpcLineClient(process), "antigravity", { cwd: "/work", model: requested });
		await replyTo(process, "initialize", initializeResult());
		await replyTo(process, "session/new", {
			sessionId: "session-1",
			models: legacy,
			configOptions: [modelOption, thoughtOption],
		});
		await replyTo(process, oldChoice ? "session/set_model" : "session/set_config_option", {
			models: { ...legacy, currentModelId: "gemini-4-hydrogen-high" },
			configOptions: [{ ...modelOption, currentValue: "gemini-4-hydrogen" }, thoughtOption],
		});
		const session = await opening;
		expect(session.model).toBe(requested);
		expect(process.writes.some((frame) => frame.method === "session/prompt")).toBe(false);
		await session.close();
	});

	it("reapplies saved model and effort on each resumed process before sending", async () => {
		for (const prompt of ["first turn", "next turn"]) {
			const process = new FakeLineProcess();
			const opening = openAcp(new JsonRpcLineClient(process), "antigravity", {
				cwd: "/work",
				externalSessionId: "session-1",
				model: "gemini-4-hydrogen",
				reasoningEffort: "low",
			});
			await replyTo(process, "initialize", initializeResult());
			await replyTo(process, "session/resume", { models: legacy, configOptions: [modelOption, thoughtOption] });
			const selectedModel = { ...modelOption, currentValue: "gemini-4-hydrogen" };
			await replyTo(
				process,
				"session/set_config_option",
				{
					configOptions: [selectedModel, thoughtOption],
				},
				(params) => params.configId === "model",
			);
			await replyTo(
				process,
				"session/set_config_option",
				{
					configOptions: [selectedModel, { ...thoughtOption, currentValue: "low" }],
				},
				(params) => params.configId === "thought_level",
			);
			const session = await opening;
			const result = session.prompt(prompt, observer().value);
			process.emit({
				method: "session/update",
				params: {
					sessionId: "session-1",
					update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "完成" } },
				},
			});
			await replyTo(process, "session/prompt", { stopReason: "end_turn" });
			await expect(result).resolves.toMatchObject({ status: "completed" });
			expect(
				process.writes.filter((frame) => frame.method === "session/set_config_option").map((frame) => frame.params),
			).toEqual([
				{ sessionId: "session-1", configId: "model", value: "gemini-4-hydrogen" },
				{ sessionId: "session-1", configId: "thought_level", value: "low" },
			]);
			expect(process.writes.filter((frame) => frame.method === "session/prompt")).toHaveLength(1);
			await session.close();
		}
	});

	it("reads a session-scoped model notification when the resume result has an empty config list", async () => {
		const process = new FakeLineProcess();
		const result = readAcpModels(process, "antigravity", "/work", "session-1");
		await replyTo(process, "initialize", initializeResult());
		await flush();
		process.emit({
			method: "session/update",
			params: {
				sessionId: "session-1",
				update: {
					sessionUpdate: "config_option_update",
					configOptions: [modelOption, thoughtOption],
				},
			},
		});
		process.emit({
			method: "session/update",
			params: {
				sessionId: "other",
				update: {
					sessionUpdate: "config_option_update",
					configOptions: [{ ...modelOption, currentValue: "wrong" }],
				},
			},
		});
		await replyTo(process, "session/resume", { configOptions: [] });
		await expect(result).resolves.toMatchObject({
			current: "gemini-helium",
			options: [{ id: "gemini-helium" }, { id: "gemini-4-hydrogen" }],
		});
	});
});
