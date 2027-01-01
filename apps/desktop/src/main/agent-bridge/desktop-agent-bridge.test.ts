import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import * as zlib from "node:zlib";
import type { AgentProcessSpec, LineProcess, LineProcessExit } from "@567agent/agent-bridge";
import { spawnAgentLineProcess } from "@567agent/agent-bridge/node";
import { formatSshProjectUri, SshConnection, type SshHost, type SshProcessRunner } from "@567agent/ssh-transport";
import type { WebContents } from "electron";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { DesktopAgentScope } from "../../shared/agent-bridge-ipc.js";
import { initializeMainMessages } from "../i18n/messages.js";
import { DesktopAgentApprovalBroker } from "./desktop-agent-approval-broker.js";
import { DesktopAgentBridge } from "./desktop-agent-bridge.js";
import { localSessionFiles as hostFiles } from "./session-files.js";
import { openSshAgentProcess } from "./ssh-line-process.js";

beforeAll(() => initializeMainMessages("en"));

let localSessionFiles: typeof hostFiles;
beforeEach(async () => {
	const profile = await directory();
	localSessionFiles = { ...hostFiles, codexRoot: async () => profile };
});

it("runs collaboration through durable receipts and enforces Codex read-only without approving writes", async () => {
	const cwd = await directory();
	const root = await directory();
	const onPrompt = vi.fn();
	const observe = vi.fn();
	const approvals = new DesktopAgentApprovalBroker(() => true);
	const bridge = new DesktopAgentBridge({
		root,
		canSend: () => true,
		approvals,
		projects: async () => [{ path: cwd }],
		hosts: async () => [],
		clients: () => TEST_CLIENTS,
		execution: () => ({ files: localSessionFiles, open: async (spec) => localProcess(spec, { onPrompt, observe }) }),
	});
	const scope = { project: cwd, hostId: null, client: "codex" } as const;
	const [session] = (await bridge.catalog(scope)).sessions;
	const request = {
		scope,
		selectionId: session!.selectionId,
		targetId: session!.targetId,
		requestId: REQUEST,
		prompt: "Review only",
	};
	const result = await bridge.runCollaboration(request, "read", new AbortController().signal);
	expect(result.status).toBe("completed");
	expect(observe.mock.calls.find(([method]) => method === "thread/resume")?.[1]).toMatchObject({
		sandbox: "read-only",
		approvalPolicy: "never",
	});
	expect(observe.mock.calls.find(([method]) => method === "turn/start")?.[1]?.approvalPolicy).toBeUndefined();
	await expect(bridge.runCollaboration(request, "read", new AbortController().signal)).resolves.toMatchObject({
		status: "completed",
	});
	expect(onPrompt).toHaveBeenCalledTimes(1);
	bridge.stop();
});

it("accepts an equivalent registered project path when resolving a bridge scope", async () => {
	const cwd = await directory();
	const root = await directory();
	const bridge = new DesktopAgentBridge({
		root,
		canSend: () => true,
		projects: async () => [{ path: `${cwd}/` }],
		hosts: async () => [],
		clients: () => TEST_CLIENTS,
		execution: () => ({ files: localSessionFiles, open: async (spec) => localProcess(spec, { onPrompt: () => {} }) }),
	});

	await expect(bridge.catalog({ project: cwd, hostId: null, client: "codex" })).resolves.toMatchObject({
		sessions: [{ displayId: ID }],
	});
	bridge.stop();
});

it("keeps the last local catalog visible when a later session listing times out", async () => {
	const cwd = await directory();
	const root = await directory();
	const files = { ...localSessionFiles, codexRoot: async () => root };
	let unavailable = false;
	const open = vi.fn(async (spec: AgentProcessSpec) => {
		if (unavailable) throw new Error("thread/list timed out");
		return localProcess(spec, { onPrompt: () => {} });
	});
	const bridge = new DesktopAgentBridge({
		root,
		canSend: () => true,
		projects: async () => [{ path: cwd }],
		hosts: async () => [],
		clients: () => TEST_CLIENTS,
		execution: () => ({ files, open }),
	});
	const scope = { project: cwd, hostId: null, client: "codex" } as const;
	let now = Date.now();
	const clock = vi.spyOn(Date, "now").mockImplementation(() => now++);
	try {
		const first = await bridge.catalog(scope);
		expect(first.sessions[0]).toMatchObject({
			displayId: ID,
			stateFreshness: "live_rpc",
			observedAt: expect.any(Number),
		});
		unavailable = true;
		now += 9 * 60_000;
		const second = await bridge.catalog(scope);
		expect(second.sessions).toHaveLength(1);
		expect(second.sessions[0]).toMatchObject({
			displayId: first.sessions[0]!.displayId,
			stateFreshness: "cached_snapshot",
			observedAt: first.sessions[0]!.observedAt,
		});
		now += 2 * 60_000;
		await expect(bridge.catalog(scope)).rejects.toThrow("thread/list timed out");
		unavailable = false;
		await writeFile(join(root, "auth.json"), "first test profile");
		await bridge.catalog(scope);
		unavailable = true;
		await writeFile(join(root, "auth.json"), "another test profile");
		await expect(bridge.catalog(scope)).rejects.toThrow("thread/list timed out");
	} finally {
		clock.mockRestore();
		bridge.stop();
	}
});

it("keeps live Codex pagination available without reusing a catalog when the profile cannot be inspected", async () => {
	const cwd = await directory();
	const root = await directory();
	const files = {
		...localSessionFiles,
		codexRoot: async () => root,
		identity: async () => {
			throw new Error("profile metadata unavailable");
		},
	};
	let unavailable = false;
	const bridge = new DesktopAgentBridge({
		root,
		canSend: () => true,
		projects: async () => [{ path: cwd }],
		hosts: async () => [],
		clients: () => TEST_CLIENTS,
		execution: () => ({
			files,
			open: async (spec) => {
				if (unavailable) throw new Error("listing unavailable");
				return localProcess(spec, { onPrompt: () => {}, catalogCursor: "more" });
			},
		}),
	});
	const scope = { project: cwd, hostId: null, client: "codex" } as const;
	try {
		await writeFile(join(root, "auth.json"), "sample");
		const first = await bridge.catalog(scope);
		expect(first.nextCursor).toBeTruthy();
		const second = await bridge.catalog(scope, first.nextCursor);
		expect(second.nextCursor).toBeUndefined();
		unavailable = true;
		await expect(bridge.catalog(scope)).rejects.toThrow("listing unavailable");
	} finally {
		bridge.stop();
	}
});

it("settles only the cancelled collaboration request before releasing its process", async () => {
	const cwd = await directory();
	const root = await directory();
	const onPrompt = vi.fn();
	const bridge = new DesktopAgentBridge({
		root,
		canSend: () => true,
		projects: async () => [{ path: cwd }],
		hosts: async () => [],
		clients: () => TEST_CLIENTS,
		execution: () => ({
			files: localSessionFiles,
			open: async (spec) => {
				const base = localProcess(spec, { onPrompt, requestPermissionAfterAdmission: () => {} });
				let notify: ((line: string) => void) | undefined;
				return {
					...base,
					onLine(listener) {
						notify = listener;
						return base.onLine(listener);
					},
					async writeLine(line) {
						const frame = JSON.parse(line);
						if (frame.method !== "turn/interrupt") return base.writeLine(line);
						queueMicrotask(() => {
							notify?.(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: {} }));
							notify?.(
								JSON.stringify({
									jsonrpc: "2.0",
									method: "turn/completed",
									params: { threadId: ID, turn: { id: "turn1", status: "interrupted" } },
								}),
							);
						});
					},
				};
			},
		}),
	});
	const scope = { project: cwd, hostId: null, client: "codex" } as const;
	const [session] = (await bridge.catalog(scope)).sessions;
	const controller = new AbortController();
	const request = { scope, selectionId: session!.selectionId, requestId: REQUEST, prompt: "Review only" };
	const running = bridge.runCollaboration(request, "read", controller.signal);
	await vi.waitFor(() => expect(onPrompt).toHaveBeenCalledOnce());
	controller.abort();
	await expect(running).resolves.toMatchObject({ status: "cancelled" });
	expect((await bridge.status(scope, session!.selectionId, REQUEST))?.status).toBe("cancelled");
	bridge.stop();
});

const trash: string[] = [];
const HOST: SshHost = { id: "host-a", label: "Build host", target: "build", source: "manual" };
const ID = "aa729b39-879a-4dfc-8387-90435fab08c8";
const OTHER = "bb729b39-879a-4dfc-8387-90435fab08c8";
const REQUEST = "f21353b6-479d-4e36-8198-22588e4c907e";
const NEXT = "4c36b059-65a4-4b64-a33d-0f51c9860c5d";
const TEST_CLIENTS = [
	{ id: "codex" as const, label: "Codex" },
	{ id: "pi" as const, label: "Pi" },
	{ id: "dsh" as const, label: "DeepSeek Harness (DSH)" },
];

afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(trash.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function directory() {
	const path = await realpath(await mkdtemp(join(tmpdir(), "bridge-desktop-test-")));
	trash.push(path);
	return path;
}

it("discovers OpenCode legacy sessions during migration, paginates, and reads history from the chosen store", async () => {
	const cwd = await directory();
	const elsewhere = await directory();
	const home = await directory();
	const path = join(home, "opencode.db");
	vi.stubEnv("OPENCODE_DB", path);
	const database = new DatabaseSync(path);
	try {
		database.exec(`
			CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, parent_id TEXT, time_updated INTEGER, time_archived INTEGER);
			CREATE TABLE session_v2 AS SELECT * FROM session WHERE 0;
			CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
			CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT);
			CREATE TABLE session_message (session_id TEXT, type TEXT, seq INTEGER, data TEXT);
			CREATE TABLE kv (key TEXT, value TEXT);
			INSERT INTO message VALUES ('msg', 'legacy-0', 1, '{"role":"assistant","modelID":"example","providerID":"local","cost":0.012,"tokens":{"input":8,"cache":{"read":0}}}');
			INSERT INTO part VALUES ('part-1', 'msg', 'legacy-0', '{"type":"text","text":"legacy answer"}');
			INSERT INTO part VALUES ('part-2', 'msg', 'legacy-0', '{"type":"tool","tool":"read","state":{"input":{"filePath":"notes.md"},"output":"Hello","status":"completed"}}');
			INSERT INTO session_message VALUES ('legacy-1', 'assistant', 1, '{"model":{"id":"other","providerID":"test"},"time":{"created":1700000000000},"content":[{"type":"text","text":"migrated answer"}],"cost":0,"tokens":{"input":12,"cache":{"read":4,"write":0}}}');
		`);
		const add = database.prepare("INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)");
		database.exec("BEGIN");
		for (let index = 0; index < 52; index++)
			add.run(`legacy-${index}`, cwd, `Legacy ${index}`, null, 500 - index, null);
		add.run("child", cwd, "Child", "legacy-0", 900, null);
		add.run("archived", cwd, "Archived", null, 900, 1);
		add.run("outside", elsewhere, "Outside", null, 900, null);
		database.exec("COMMIT");
		const open = vi.fn(async () => {
			throw new Error("Unexpected ACP process");
		});
		const dependencies = {
			canSend: () => true,
			root: home,
			projects: async () => [{ path: cwd }, { path: elsewhere }],
			hosts: async () => [],
			clients: () => [{ id: "opencode" as const, label: "OpenCode" }],
			execution: () => ({ files: localSessionFiles, open }),
		};
		const bridge = new DesktopAgentBridge(dependencies);
		const scope = { project: cwd, hostId: null, client: "opencode" as const };
		const first = await bridge.catalog(scope);
		expect(first.sessions).toHaveLength(50);
		expect(first.sessions[0]?.displayId).toBe("legacy-0");
		const legacy = first.sessions[0]!;
		const legacyHistory = await bridge.history(scope, legacy.selectionId);
		expect(legacyHistory).toMatchObject({
			model: "example",
			modelProvider: "local",
			usageSummary: { own: { turnsWithUsage: 1, complete: true, usage: { inputTokens: 8 } } },
			messages: [
				{
					role: "assistant",
					text: "legacy answer",
					model: "example",
					modelProvider: "local",
					at: 1,
					estimatedCostUsd: 0.012,
					usage: { inputTokens: 8, cachedReadTokens: 0 },
				},
				{ role: "tool", toolName: "read", text: expect.stringContaining("Hello") },
			],
		});
		expect(await bridge.models(scope, legacy.selectionId)).toEqual({
			current: "example",
			options: [{ id: "example", label: "example" }],
		});
		expect(legacyHistory.messages[1]?.text).toContain("notes.md");
		expect(legacyHistory.messages[1]?.estimatedCostUsd).toBeUndefined();
		expect(first.nextCursor).toBeTruthy();
		await expect(bridge.catalog(scope, first.nextCursor)).resolves.toMatchObject({
			sessions: [{ displayId: "legacy-50" }, { displayId: "legacy-51" }],
		});
		await expect(bridge.catalog({ ...scope, project: elsewhere }, first.nextCursor)).rejects.toThrow(/expired/i);
		vi.stubEnv("OPENCODE_DB", join(home, "other.db"));
		await expect(bridge.catalog(scope, first.nextCursor)).rejects.toThrow(/expired/i);
		vi.stubEnv("OPENCODE_DB", path);
		await bridge.setSaved(scope, first.sessions[1]!.selectionId, true);
		database.prepare("INSERT INTO session_v2 VALUES ('legacy-1', ?, 'Migrated', NULL, 501, NULL)").run(cwd);
		const mixed = await bridge.catalog(scope);
		expect(mixed.sessions.filter((session) => session.displayId === "legacy-1")).toHaveLength(1);
		const mixedHistory = await bridge.history(scope, mixed.sessions[0]!.selectionId);
		expect(mixedHistory).toMatchObject({
			messages: [
				{
					role: "assistant",
					text: "migrated answer",
					model: "other",
					modelProvider: "test",
					at: 1700000000000,
					usage: { inputTokens: 12, cachedReadTokens: 4, cachedWriteTokens: 0 },
				},
			],
		});
		expect(mixedHistory.messages[0]?.estimatedCostUsd).toBeUndefined();
		database.exec(`INSERT INTO kv VALUES ('migration.v1-v2', '{"phase":"completed"}')`);
		const restarted = new DesktopAgentBridge(dependencies);
		const [saved] = await restarted.saved(scope);
		expect(saved).toMatchObject({ displayId: "legacy-1", title: "Migrated" });
		await expect(restarted.saved({ ...scope, project: elsewhere })).resolves.toEqual([]);
		const addMessage = database.prepare("INSERT INTO session_message VALUES ('legacy-1', 'assistant', ?, ?)");
		database.exec("BEGIN");
		for (let index = 2; index <= 260; index++) {
			addMessage.run(index, JSON.stringify({ content: [{ type: "text", text: `Message ${index}` }] }));
		}
		database.exec("COMMIT");
		const history = await restarted.history(scope, saved!.selectionId);
		expect(history.truncated).toBe(true);
		expect(history.messages.at(-1)).toMatchObject({ text: "Message 260" });
		await expect(bridge.catalog(scope)).resolves.toMatchObject({ sessions: [{ displayId: "legacy-1" }] });
		await expect(bridge.history(scope, legacy.selectionId)).rejects.toThrow();
		await bridge.send({ scope, selectionId: legacy.selectionId, requestId: REQUEST, prompt: "Test" });
		await vi.waitFor(async () =>
			expect(await bridge.status(scope, legacy.selectionId, REQUEST)).toMatchObject({ status: "failed" }),
		);
		expect(open).not.toHaveBeenCalled();
	} finally {
		database.close();
	}
});

it("isolates locked Antigravity stores, reuses only this project's last page and rechecks history", async () => {
	const cwd = await directory();
	const other = await directory();
	const home = await directory();
	const open = vi.fn(async () => {
		throw new Error("Unexpected ACP process");
	});
	const bridge = new DesktopAgentBridge({
		root: home,
		canSend: () => true,
		projects: async () => [{ path: cwd }, { path: other }],
		hosts: async () => [],
		clients: () => [{ id: "antigravity", label: "Antigravity" }],
		execution: () => ({ files: { ...localSessionFiles, home: async () => home }, open }),
	});
	const scope = { project: cwd, hostId: null, client: "antigravity" } as const;
	const writers: DatabaseSync[] = [];
	try {
		for (const source of ["antigravity-cli", "antigravity"]) {
			const folder = join(home, ".gemini", source);
			await mkdir(folder, { recursive: true });
			const writer = new DatabaseSync(join(folder, "conversation_summaries.db"));
			writers.push(writer);
			writer.exec(
				"CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, last_modified_time TEXT, workspace_uris TEXT)",
			);
			const insert = writer.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)");
			insert.run(ID, source, "2026-12-31T12:10:00Z", JSON.stringify([pathToFileURL(cwd).href]));
			if (source === "antigravity") {
				insert.run(OTHER, "elsewhere", "2026-12-31T12:20:00Z", JSON.stringify([pathToFileURL(other).href]));
			}
		}
		const first = await bridge.catalog(scope);
		const cli = first.sessions.find((item) => item.sendable)!;
		expect(cli.title).toBe("antigravity-cli");
		writers[0]!.exec("BEGIN EXCLUSIVE");
		writers[1]!.exec("UPDATE conversation_summaries SET title = 'changed'");
		const during = await bridge.catalog(scope);
		expect(during.sessions.find((item) => item.sendable)).toMatchObject({
			targetId: cli.targetId,
			observedAt: cli.observedAt,
			stateFreshness: "cached_snapshot",
		});
		expect(during.sessions.find((item) => item.readOnly)?.title).toBe("changed");
		const independent = await bridge.catalog({ ...scope, project: other });
		expect(independent.sessions).toMatchObject([{ displayId: OTHER, readOnly: true }]);
		const insert = writers[1]!.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)");
		for (let index = 0; index < 52; index++) {
			const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
			insert.run(id, "desktop", "2026-12-30T12:15:00Z", JSON.stringify([pathToFileURL(other).href]));
		}
		const otherScope = { ...scope, project: other };
		const page = await bridge.catalog(otherScope);
		expect(page.sessions).toHaveLength(50);
		expect(page.nextCursor).toBeDefined();
		const lateFolder = join(home, ".gemini", "antigravity-insiders");
		await mkdir(lateFolder, { recursive: true });
		const late = new DatabaseSync(join(lateFolder, "conversation_summaries.db"));
		writers.push(late);
		late.exec(
			"CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, last_modified_time TEXT, workspace_uris TEXT)",
		);
		late
			.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)")
			.run(ID, "late", "2026-12-29T12:15:00Z", JSON.stringify([pathToFileURL(other).href]));
		const rest = await bridge.catalog(otherScope, page.nextCursor);
		expect(rest.sessions).toHaveLength(3);
		expect(new Set([...page.sessions, ...rest.sessions].map((item) => item.displayId)).size).toBe(53);
		await expect(bridge.history(scope, cli.selectionId)).rejects.toThrow(/database/i);
		writers[0]!.exec("UPDATE conversation_summaries SET title = 'committed'");
		const release = setTimeout(() => writers[0]!.exec("COMMIT"), 12);
		try {
			expect((await bridge.catalog(scope)).sessions.find((item) => item.sendable)?.title).toBe("committed");
		} finally {
			clearTimeout(release);
		}
		writers[0]!.exec("DELETE FROM conversation_summaries");
		expect((await bridge.catalog(scope)).sessions).toMatchObject([{ title: "changed" }]);
		writers[0]!.exec("BEGIN EXCLUSIVE");
		expect((await bridge.catalog(scope)).sessions).toMatchObject([{ title: "changed" }]);
		expect(open).not.toHaveBeenCalled();
	} finally {
		for (const writer of writers) writer.close();
		bridge.stop();
	}
});

it("discovers Antigravity desktop history by local file URI and prevents delivery to it", async () => {
	const cwd = await directory();
	const home = await directory();
	const cli = join(home, ".gemini", "antigravity-cli");
	const desktop = join(home, ".gemini", "antigravity");
	const transcript = join(desktop, "brain", ID, ".system_generated", "logs", "transcript_full.jsonl");
	await Promise.all([mkdir(cli, { recursive: true }), mkdir(dirname(transcript), { recursive: true })]);
	const workspace = JSON.stringify(["file://remote.example/work", pathToFileURL(cwd).href]);
	for (const path of [cli, desktop]) {
		const database = new DatabaseSync(join(path, "conversation_summaries.db"));
		try {
			database.exec(`CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT,
				last_modified_time TEXT, workspace_uris TEXT, app_data_dir TEXT, parent_conversation_id TEXT)`);
			const add = database.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)");
			if (path === cli) {
				add.run(ID, "CLI conversation", "2026-11-30T19:26:00Z", workspace, "antigravity-cli", null);
				add.run(NEXT, "Child", "2026-11-30T19:28:00Z", workspace, "antigravity-cli", ID);
			} else add.run(ID, "Desktop conversation", "2026-11-30T19:27:00Z", workspace, "antigravity", null);
		} finally {
			database.close();
		}
	}
	await writeFile(
		transcript,
		[
			JSON.stringify({ type: "USER_INPUT", content: "a".repeat(8 * 1024 * 1024) }),
			JSON.stringify({
				type: "USER_INPUT",
				content: `<USER_REQUEST>
hello
</USER_REQUEST>
<ADDITIONAL_METADATA>hidden</ADDITIONAL_METADATA>
<USER_SETTINGS_CHANGE>
The user changed setting \`Model Selection\` from None to Gemini 4 Hydrogen (High). No need to comment.
</USER_SETTINGS_CHANGE>`,
			}),
			JSON.stringify({
				source: "MODEL",
				type: "PLANNER_RESPONSE",
				thinking: "reasoning",
				content: "answer",
				input_tokens: 32,
				output_tokens: 5,
				cache_read_tokens: 0,
				created_at: "2026-11-30T19:27:00Z",
			}),
			JSON.stringify({ type: "RUN_COMMAND", source: "MODEL", content: "git status" }),
			'{"type":"USER_INPUT","content":"still writing',
		].join("\n"),
	);
	const open = vi.fn(async () => {
		throw new Error("Unexpected ACP process");
	});
	const dependencies = {
		canSend: () => true,
		root: home,
		hosts: async () => [],
		projects: async () => [{ path: cwd }],
		clients: () => [{ id: "antigravity" as const, label: "Antigravity" }],
		execution: () => ({ files: { ...localSessionFiles, home: async () => home }, open }),
	};
	const bridge = new DesktopAgentBridge(dependencies);
	const scope = { project: cwd, hostId: null, client: "antigravity" as const };
	const page = await bridge.catalog(scope);
	expect(page.sessions).toMatchObject([
		{ displayId: ID, sendable: false, readOnly: true },
		{ displayId: ID, sendable: true, readOnly: undefined },
	]);
	expect(page.sessions[0]!.targetId).not.toBe(page.sessions[1]!.targetId);
	const selected = page.sessions[0]!;
	await expect(bridge.history(scope, selected.selectionId)).resolves.toMatchObject({
		truncated: true,
		model: "Gemini 4 Hydrogen (High)",
		messages: [
			{ role: "user", text: "hello" },
			{ role: "thinking", text: "reasoning" },
			{
				role: "assistant",
				text: "answer",
				model: "Gemini 4 Hydrogen (High)",
				at: Date.parse("2026-11-30T19:27:00Z"),
				usage: { inputTokens: 32, outputTokens: 5, cachedReadTokens: 0 },
			},
			{ role: "tool", toolName: "run_command", text: "git status" },
		],
	});
	await bridge.setSaved(scope, selected.selectionId, true);
	const restarted = new DesktopAgentBridge(dependencies);
	const saved = await restarted.saved(scope);
	expect(saved).toMatchObject([{ displayId: ID, title: "Desktop conversation", readOnly: true }]);
	await expect(
		restarted.send({ scope, selectionId: saved[0]!.selectionId, requestId: REQUEST, prompt: "Test" }),
	).rejects.toThrow(/new agy CLI session/u);
	await expect(restarted.models(scope, saved[0]!.selectionId)).rejects.toThrow(/Antigravity Desktop session/);
	await expect(restarted.assertSendReady(scope, saved[0]!.selectionId)).rejects.toThrow(/Antigravity Desktop session/);
	expect(open).not.toHaveBeenCalled();
	await expect(bridge.assertSendReady(scope, page.sessions[1]!.selectionId)).resolves.toBeUndefined();
});

function wire(
	spec: AgentProcessSpec,
	send: (frame: unknown) => void,
	options: {
		onPrompt: () => void;
		disconnect?: () => void;
		cwd?: string;
		permission?: (message: unknown) => void;
		requestPermissionAfterAdmission?: (sendRequest: () => void) => void;
		activeWriter?: boolean;
		resumeFailure?: () => "closing" | "occupied" | undefined;
		catalogIds?: () => readonly string[];
		catalogCursor?: string;
		legacyHistory?: "mode" | "missing-method";
		rolloutPath?: string;
		turnStatus?: () => string;
		loseReceipt?: boolean;
		observe?: (method: string, params: unknown) => void;
		initialize?: (params: unknown) => void;
	},
) {
	const client = spec.command;
	const acp = client === "opencode" || client === "agy";
	return (input: string) => {
		const request = JSON.parse(input);
		options.observe?.(request.method ?? request.type, request.params);
		const notify = (method: string, fields: object) => send({ method, params: fields });
		const reply = (result: unknown) => send({ id: request.id, result });
		const pi = (result?: unknown) => send({ id: request.id, type: "response", success: true, data: result });
		const workingDirectory = options.cwd ?? spec.cwd;
		const legacyTurns = [
			{
				id: "turn1",
				status: options.turnStatus?.() ?? "completed",
				items: [
					{ type: "userMessage", content: [{ type: "text", text: "当前进度？" }] },
					{ type: "agentMessage", text: "历史已恢复。", phase: "final_answer" },
				],
			},
		];
		switch (request.method ?? request.type) {
			case "initialize":
				options.initialize?.(request.params);
				reply(
					acp
						? { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { list: {}, resume: {} } } }
						: { serverInfo: { name: "deepseek-harness-sdk-runtime" } },
				);
				break;
			case "session/list":
				reply({ sessions: [{ sessionId: ID, cwd: spec.cwd }] });
				break;
			case "thread/list": {
				expect(request.params.currentAccountOnly).toBe(true);
				expect(request.params.modelProviders).toEqual([]);
				if (request.params.ancestorThreadId) {
					reply({ data: [] });
					break;
				}
				const knownIds = options.catalogIds?.();
				reply({
					nextCursor: request.params.cursor ? undefined : options.catalogCursor,
					data: knownIds
						? knownIds.map((id) => ({
								id,
								cwd: spec.cwd,
								name: id === OTHER ? "567 Agent branch" : "Original Codex session",
							}))
						: [
								{
									id: ID,
									name: "Original Codex session",
									cwd: spec.cwd,
									modelProvider: "openai",
									model: "gpt-6.1-sol",
									section: { id: "work", name: "Work" },
								},
								{ id: OTHER, cwd: "/wrong-directory" },
							],
				});
				break;
			}
			case "model/list":
				reply({
					data: [
						{
							model: "other",
							displayName: "Alternative",
							supportedReasoningEfforts: [{ reasoningEffort: "high" }],
						},
						{ model: "removed", hidden: true },
					],
				});
				break;
			case "thread/read":
				reply({
					thread: {
						id: request.params.threadId,
						cwd: workingDirectory,
						modelProvider: "openai",
						model: "gpt-6.1-sol",
						path: options.rolloutPath,
						...(options.legacyHistory === "mode" && { historyMode: "legacy" }),
						...(request.params.includeTurns && { turns: legacyTurns }),
					},
				});
				break;
			case "thread/items/list":
				if (options.legacyHistory === "missing-method") {
					send({ id: request.id, error: { code: -32601, message: "Method not found" } });
					break;
				}
				expect(request.params.sortDirection).toBe("desc");
				if (request.params.turnId === "turn1") {
					reply({
						data: [
							{
								turnId: "unrelated",
								item: { type: "agentMessage", text: "错误的回合。", phase: "final_answer" },
							},
							{ turnId: "turn1", item: legacyTurns[0]!.items[1] },
						],
					});
					break;
				}
				reply({
					data: [
						{ turnId: "turn0", startedAtMs: 2, item: { type: "agentMessage", text: "正在检查测试。" } },
						{
							turnId: "turn0",
							startedAtMs: 1,
							item: { type: "userMessage", content: [{ type: "text", text: "当前进度？" }] },
						},
					],
					nextCursor: null,
				});
				break;
			case "thread/turns/list":
				expect(request.params.itemsView).toBe("notLoaded");
				reply({
					data: [
						{ id: "unrelated", status: "completed" },
						{ id: "turn1", status: legacyTurns[0]!.status },
					],
				});
				break;
			case "thread/fork":
				reply({
					thread: {
						id: OTHER,
						cwd: workingDirectory,
						modelProvider: "openai",
						model: "gpt-6.1-sol",
						name: "567 Agent branch",
					},
				});
				break;
			case "thread/resume":
				expect(request.params).toMatchObject({
					excludeTurns: true,
					sandbox: "read-only",
					approvalPolicy: "never",
				});
				{
					const failure = options.resumeFailure?.();
					if (failure) {
						const message =
							failure === "closing" ? "thread is closing; retry" : "thread already has an active writer";
						send({ id: request.id, error: { code: -32600, message } });
					} else reply({ thread: { id: request.params.threadId, cwd: workingDirectory } });
				}
				break;
			case "thread/unsubscribe":
				reply({});
				break;
			case "get_state":
				pi({
					sessionId: ID,
					sessionFile: spec.args.at(-1),
					isStreaming: false,
					isCompacting: false,
					pendingMessageCount: 0,
				});
				break;
			case "session/resume":
				expect(request.params).toEqual(acp ? { sessionId: ID, cwd: spec.cwd, mcpServers: [] } : { sessionId: ID });
				reply(acp ? { sessionId: ID, cwd: workingDirectory } : {});
				break;
			case "session/new":
				expect(acp).toBe(true);
				expect(request.params).toMatchObject({ cwd: spec.cwd, mcpServers: [] });
				reply({ sessionId: ID, cwd: workingDirectory });
				break;
			case "session/working-directory/get":
				reply({ cwd: workingDirectory });
				break;
			case "shutdown":
				reply({});
				break;
			case "turn/start":
				if (options.activeWriter) {
					send({ id: request.id, error: { code: -32600, message: `thread ${ID} already has an active writer` } });
					break;
				}
				options.onPrompt();
				if (options.loseReceipt) {
					options.disconnect?.();
					break;
				}
				reply({ turn: { id: "turn1" } });
				if (options.requestPermissionAfterAdmission) {
					options.requestPermissionAfterAdmission(() =>
						send({
							id: 91,
							method: "item/commandExecution/requestApproval",
							params: { threadId: ID, turnId: "turn1", itemId: "command-1", command: "pwd", cwd: spec.cwd },
						}),
					);
					break;
				}
				if (options.permission) send({ id: 91, method: "item/commandExecution/requestApproval", params: {} });
				notify("item/agentMessage/delta", { threadId: request.params.threadId, turnId: "turn1", delta: "已收到" });
				if (options.disconnect) options.disconnect();
				else
					notify("turn/completed", {
						threadId: request.params.threadId,
						turn: { id: "turn1", status: "completed" },
					});
				break;
			case "prompt":
				options.onPrompt();
				pi({ disposition: "accepted" });
				send({ type: "agent_start" });
				send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "已收到" } });
				send({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
				send({ type: "agent_settled", aborted: false });
				break;
			case "session/prompt":
				options.onPrompt();
				if (acp) {
					notify("session/update", {
						sessionId: ID,
						update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Partial answer" } },
					});
					if (options.permission) {
						send({
							id: 91,
							method: "session/request_permission",
							params: { sessionId: ID, options: [{ optionId: "always", kind: "allow_always" }] },
						});
					} else if (options.disconnect) options.disconnect();
					else reply({ stopReason: "end_turn" });
					break;
				}
				reply({ messageId: "prompt-1" });
				if (options.disconnect) {
					options.disconnect();
					break;
				}
				notify("session.event", {
					sessionId: ID,
					event: { type: "agent/inbox/spliced", data: { inserted: [{ id: "prompt-1" }] } },
				});
				notify("session.event", {
					sessionId: ID,
					event: { type: "assistant/message", data: { message: { content: [{ type: "text", text: "已收到" }] } } },
				});
				notify("session.event", {
					sessionId: ID,
					event: { type: "turn/end", data: { reason: { kind: "completed" } } },
				});
				notify("session.status", { sessionId: ID, status: "idle" });
				break;
			default:
				if (client === "codex" && request.id === 91) {
					options.permission?.(request.result);
					if (options.requestPermissionAfterAdmission) {
						notify("turn/completed", { threadId: ID, turn: { id: "turn1", status: "completed" } });
					}
				}
				if (acp && request.id === 91) {
					options.permission?.(request.result);
					options.disconnect?.();
				}
		}
	};
}

function localProcess(spec: AgentProcessSpec, options: Parameters<typeof wire>[2], disconnect = false): LineProcess {
	let notify: ((line: string) => void) | undefined;
	let exit: ((result: LineProcessExit) => void) | undefined;
	const handle = wire(spec, (frame) => notify?.(JSON.stringify(frame)), {
		...options,
		disconnect: disconnect ? () => queueMicrotask(() => exit?.({ code: 1 })) : options.disconnect,
	});
	return {
		writeLine: async (input) => {
			queueMicrotask(() => handle(input));
		},
		onLine(listener) {
			notify = listener;
			return () => {
				notify = undefined;
			};
		},
		onExit(listener) {
			exit = listener;
			return () => {
				exit = undefined;
			};
		},
		close: async () => {},
		kill: async () => {},
	};
}

it.each(["opencode", "antigravity"] as const)("creates a new controllable %s ACP session", async (client) => {
	const cwd = await directory();
	const root = await directory();
	const opened = vi.fn();
	const bridge = new DesktopAgentBridge({
		canSend: () => true,
		root,
		clients: () => [{ id: client, label: client }],
		hosts: async () => [],
		projects: async () => [{ path: cwd }],
		execution: () => ({
			files: localSessionFiles,
			open: async (spec) => {
				opened(spec);
				return localProcess(spec, { onPrompt: () => {} });
			},
		}),
	});

	const created = await bridge.create({ client, hostId: null, project: cwd });
	expect(created).toMatchObject({ displayId: ID, sendable: true, readOnly: undefined });
	expect(opened).toHaveBeenCalledWith(
		expect.objectContaining({ command: client === "antigravity" ? "agy" : client, args: ["acp"] }),
	);
	bridge.stop();
});

it.each([
	{ enabled: false, removeProject: false, decision: "decline" },
	{ enabled: true, removeProject: false, decision: "accept" },
	{ enabled: true, removeProject: true, decision: "decline" },
])(
	"checks the approval switch and project at decision time ($enabled/$removeProject)",
	async ({ enabled, removeProject, decision }) => {
		const cwd = await directory();
		const root = await directory();
		const scope = { project: cwd, hostId: null, client: "codex" } as const;
		const approvals = new DesktopAgentApprovalBroker(() => enabled);
		const owner = Object.assign(new EventEmitter(), {
			isDestroyed: () => false,
			send: vi.fn(),
		}) as unknown as WebContents;
		const detach = approvals.attach(owner);
		const requestPermissionAfterAdmission = vi.fn<(request: () => void) => void>();
		const permission = vi.fn();
		const observe = vi.fn();
		let registered = true;
		const bridge = new DesktopAgentBridge({
			root,
			canSend: () => true,
			approvals,
			projects: async () => (registered ? [{ path: cwd }] : []),
			hosts: async () => [],
			clients: () => TEST_CLIENTS,
			execution: () => ({
				files: localSessionFiles,
				open: async (spec) =>
					localProcess(spec, { onPrompt: vi.fn(), requestPermissionAfterAdmission, permission, observe }),
			}),
		});
		try {
			const [selected] = (await bridge.catalog(scope)).sessions;
			const { selectionId } = selected;
			await bridge.send({ scope, selectionId, requestId: REQUEST, prompt: "Check current directory" });
			await vi.waitFor(async () => {
				expect(await bridge.status(scope, selectionId, REQUEST)).toMatchObject({ codexTurnId: "turn1" });
			});
			const start = observe.mock.calls.find(([method]) => method === "turn/start")?.[1];
			expect(start.approvalPolicy).toBe(enabled ? "on-request" : undefined);
			requestPermissionAfterAdmission.mock.calls[0][0]();
			if (enabled) {
				await vi.waitFor(() => expect(approvals.list(owner)).toHaveLength(1));
				const [approval] = approvals.list(owner);
				expect(approval).toMatchObject({ scope, requestId: REQUEST, kind: "command" });
				expect(approval.details).toContain('"command": "pwd"');
				registered = !removeProject;
				expect(approvals.respond(owner, approval.approvalId, true)).toBe(true);
			}
			await vi.waitFor(() => expect(permission).toHaveBeenCalledExactlyOnceWith({ decision }));
			registered = true;
			await vi.waitFor(async () =>
				expect(await bridge.status(scope, selectionId, REQUEST)).toMatchObject({ status: "completed" }),
			);
			expect(approvals.list(owner)).toEqual([]);
		} finally {
			bridge.stop();
			detach();
		}
	},
);

it.each(["opencode", "antigravity"] as const)(
	"audits interrupted %s delivery from local history without replaying or changing its outcome",
	async (client) => {
		const cwd = await directory();
		const elsewhere = await directory();
		const root = await directory();
		const clientStore = client === "opencode" ? root : join(root, ".gemini", "antigravity-cli");
		await mkdir(clientStore, { recursive: true });
		const path = join(clientStore, client === "opencode" ? "opencode.db" : "conversation_summaries.db");
		vi.stubEnv("OPENCODE_DB", path);
		const database = new DatabaseSync(path);
		const transcript = join(clientStore, "brain", ID, ".system_generated", "logs", "transcript_full.jsonl");
		try {
			if (client === "opencode") {
				database.exec(`
					CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, parent_id TEXT, time_updated INTEGER);
					CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
					CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT);
				`);
				database.prepare("INSERT INTO session VALUES (?, ?, 'Original', NULL, 99)").run(ID, cwd);
				database.prepare("INSERT INTO message VALUES ('user', ?, 10, '{\"role\":\"user\"}')").run(ID);
				database.prepare("INSERT INTO message VALUES ('answer', ?, 11, '{\"role\":\"assistant\"}')").run(ID);
				database.exec(`
					INSERT INTO part VALUES ('part-user', 'user', '${ID}', '{"type":"text","text":"Same prompt"}');
					INSERT INTO part VALUES ('part-answer', 'answer', '${ID}', '{"type":"text","text":"Saved answer"}');
				`);
			} else {
				database.exec(`CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT,
					last_modified_time TEXT, workspace_uris TEXT, app_data_dir TEXT)`);
				database
					.prepare(
						"INSERT INTO conversation_summaries VALUES (?, 'Original', '2026-11-30T19:26:00Z', ?, 'antigravity-cli')",
					)
					.run(ID, JSON.stringify([pathToFileURL(cwd).href]));
				await mkdir(dirname(transcript), { recursive: true });
				await writeFile(
					transcript,
					'{"type":"USER_INPUT","content":"Same prompt"}\n{"type":"PLANNER_RESPONSE","content":"Saved answer"}\n{"partial":',
				);
			}
		} finally {
			database.close();
		}
		const originalFiles = await Promise.all(
			(client === "opencode" ? [path] : [path, transcript]).map((file) => readFile(file)),
		);
		const onPrompt = vi.fn();
		const permission = vi.fn();
		const observe = vi.fn();
		const open = vi.fn(async (spec: AgentProcessSpec) => localProcess(spec, { onPrompt, permission, observe }, true));
		let canSend = true;
		const dependencies = {
			canSend: () => canSend,
			root,
			hosts: async () => [],
			projects: async () => [{ path: cwd }, { path: elsewhere }],
			clients: () => [{ id: client, label: client }],
			execution: () => ({ files: { ...localSessionFiles, home: async () => root }, open }),
		};
		const scope = { project: cwd, hostId: null, client };
		const bridge = new DesktopAgentBridge(dependencies);
		const [selected] = (await bridge.catalog(scope)).sessions;
		const request = { scope, selectionId: selected!.selectionId, requestId: REQUEST, prompt: "Same prompt" };
		await bridge.send(request);
		await vi.waitFor(async () =>
			expect(await bridge.status(scope, request.selectionId, REQUEST)).toMatchObject({ status: "unconfirmed" }),
		);
		const original = await bridge.status(scope, request.selectionId, REQUEST);
		expect(original).toMatchObject({ text: "Partial answer", acpDeliveryChecks: undefined });
		expect(observe.mock.calls.filter(([method]) => typeof method === "string").map(([method]) => method)).toEqual([
			"initialize",
			"session/resume",
			"session/prompt",
		]);
		expect(observe).toHaveBeenCalledWith("initialize", expect.objectContaining({ protocolVersion: 2 }));
		expect(permission).toHaveBeenCalledWith({ outcome: { outcome: "cancelled" } });
		canSend = false;
		await expect(
			bridge.checkAcpDelivery({ ...scope, project: elsewhere }, request.selectionId, REQUEST),
		).rejects.toThrow();
		await expect(bridge.checkAcpDelivery(scope, request.selectionId, NEXT)).rejects.toThrow(/could not be found/);
		const [result, concurrent] = await Promise.all([
			bridge.checkAcpDelivery(scope, request.selectionId, REQUEST),
			bridge.checkAcpDelivery(scope, request.selectionId, REQUEST),
		]);
		expect(result).toEqual(concurrent);
		expect(result.delivery).toEqual({
			...original,
			acpDeliveryChecks: [
				{ checkedAt: expect.any(Number), outcome: "read", messageCount: 2, truncated: client === "antigravity" },
			],
		});
		expect(result.history?.messages).toMatchObject([{ text: "Same prompt" }, { text: "Saved answer" }]);
		await expect(bridge.send(request)).resolves.toEqual(result.delivery);
		await expect(bridge.send({ ...request, requestId: NEXT })).rejects.toThrow(/authorization is off/i);
		canSend = true;
		await expect(bridge.send({ ...request, requestId: NEXT })).rejects.toThrow(/check the original/i);
		const restarted = new DesktopAgentBridge(dependencies);
		await expect(restarted.recent(scope)).resolves.toEqual([result.delivery]);
		expect(
			await Promise.all((client === "opencode" ? [path] : [path, transcript]).map((file) => readFile(file))),
		).toEqual(originalFiles);

		// Removing only the isolated fixture verifies failure is audited and keeps the original partial answer.
		await rm(path);
		const failed = await bridge.checkAcpDelivery(scope, request.selectionId, REQUEST);
		expect(failed).toMatchObject({ delivery: { status: "unconfirmed", text: "Partial answer" }, history: undefined });
		expect(failed.delivery.acpDeliveryChecks?.map(({ outcome }) => outcome)).toEqual(["read", "failed"]);
		expect(open).toHaveBeenCalledOnce();
		expect(onPrompt).toHaveBeenCalledOnce();
	},
);

it("audits unavailable ACP history for SSH without opening a remote connection after interruption", async () => {
	const cwd = "/srv/agent-project";
	const scope = { client: "opencode" as const, hostId: HOST.id, project: formatSshProjectUri(HOST.id, cwd) };
	const onPrompt = vi.fn();
	const open = vi.fn(async (spec: AgentProcessSpec) => localProcess(spec, { onPrompt }, true));
	const realPath = vi.fn(async (path: string) => path);
	const root = await directory();
	const execution = vi.fn(() => ({ files: { ...localSessionFiles, realPath }, open }));
	const bridge = new DesktopAgentBridge({
		root,
		canSend: () => true,
		hosts: async () => [HOST],
		projects: async () => [{ path: scope.project }],
		clients: () => [{ id: "opencode", label: "OpenCode" }],
		execution,
	});
	const [session] = (await bridge.catalog(scope)).sessions;
	const selectionId = session!.selectionId;
	await bridge.send({ scope, selectionId, requestId: REQUEST, prompt: "Original prompt" });
	await vi.waitFor(async () =>
		expect(await bridge.status(scope, selectionId, REQUEST)).toMatchObject({ status: "unconfirmed" }),
	);
	execution.mockClear();
	realPath.mockClear();
	open.mockClear();
	for (let index = 0; index < 12; index++) await bridge.checkAcpDelivery(scope, selectionId, REQUEST);
	const delivery = await bridge.status(scope, selectionId, REQUEST);
	expect(delivery).toMatchObject({ status: "unconfirmed", text: "Partial answer" });
	expect(delivery?.acpDeliveryChecks).toHaveLength(10);
	expect(delivery?.acpDeliveryChecks?.every(({ outcome }) => outcome === "unavailable")).toBe(true);
	expect(execution).not.toHaveBeenCalled();
	expect(realPath).not.toHaveBeenCalled();
	expect(open).not.toHaveBeenCalled();
	expect(onPrompt).toHaveBeenCalledOnce();
});

function remoteProcess(spec: AgentProcessSpec, onPrompt: () => void, disconnect = false) {
	const opened = vi.fn();
	const cleanup = vi.fn();
	const runner: SshProcessRunner = {
		run: async ({ argv }) => {
			if (argv.at(-1)?.includes("kill -TERM")) cleanup();
			return { exitCode: 0, stdout: Buffer.from("Linux\nx86_64\n"), stderr: "", aborted: false };
		},
		open: ({ argv, onStdout }) => {
			opened(argv);
			let finish!: (result: { exitCode: number | null; stderr: string }) => void;
			const exited = new Promise<{ exitCode: number | null; stderr: string }>((resolve) => {
				finish = resolve;
			});
			const handle = wire(
				spec,
				(frame) => {
					const bytes = Buffer.from(`${JSON.stringify(frame)}\r\n`);
					const split = bytes.indexOf(Buffer.from("已"));
					if (split > 0) {
						onStdout(bytes.subarray(0, split + 1));
						onStdout(bytes.subarray(split + 1));
					} else onStdout(bytes);
				},
				{
					onPrompt,
					disconnect: disconnect
						? () => setImmediate(() => finish({ exitCode: 255, stderr: "connection reset" }))
						: undefined,
				},
			);
			return {
				write: (input) => queueMicrotask(() => handle(Buffer.from(input).toString())),
				end: () => finish({ exitCode: 0, stderr: "" }),
				kill: () => finish({ exitCode: null, stderr: "" }),
				exited,
			};
		},
	};
	return { ssh: new SshConnection(HOST, { runner, controlPath: "/tmp/test-bridge-ssh" }), opened, cleanup };
}

function dshFixtureLog(root: string, cwd: string, fileName: string): string {
	// The separator run after a Windows drive letter is a single dash in DSH's store.
	const slug = cwd
		.split(/[/\\:]+/u)
		.filter(Boolean)
		.join("-")
		.replace(/[^A-Za-z0-9._-]/g, (unit) => `~${unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`)
		.replace(/^-+/u, "");
	return join(root, "native", "sessions", `--${slug.slice(0, 251) || "root"}--`, ID, fileName);
}

async function configure(client: DesktopAgentScope["client"], remote: boolean) {
	const cwd = await directory();
	const root = await directory();
	const native = join(root, "native");
	const remoteCwd = "/home/ssh/project";
	const clientCwd = remote ? remoteCwd : cwd;
	const project = remote ? formatSshProjectUri(HOST.id, clientCwd) : cwd;
	const scope: DesktopAgentScope = { client, hostId: remote ? HOST.id : null, project };
	if (client !== "codex") {
		const piSlug = clientCwd.replace(/^[/\\]/u, "").replace(/[/\\:]/gu, "-");
		const path =
			client === "pi"
				? join(native, "sessions", `--${piSlug}--`, `2026-11-29_${ID}.jsonl`)
				: dshFixtureLog(root, clientCwd, "session.v3.jsonl.zstd");
		const header = `${JSON.stringify({ type: "session", id: ID, cwd: clientCwd, createdAt: 1795963326000 })}\n`;
		await mkdir(dirname(path), { recursive: true });
		if (client === "pi") await writeFile(path, `${header}{"type":"session_info","name":"Original Pi session"}\n`);
		else if (typeof zlib.zstdCompressSync === "function") {
			await writeFile(
				path,
				zlib.zstdCompressSync(`${header}{"type":"session/title","data":{"title":"Existing DSH session"}}\n`),
			);
		} else await writeFile(join(dirname(path), "session.jsonl"), header);
	}
	return {
		cwd,
		clientCwd,
		root,
		scope,
		files: {
			...localSessionFiles,
			configuredRoot: async () => native,
			piSessionDir: async () => undefined,
			realPath: (value: string) => (value === remoteCwd ? Promise.resolve(remoteCwd) : realpath(value)),
		},
	};
}

it.each(["pi", "claude"] as const)(
	"restores a saved local %s session and excludes it after it moves",
	async (client) => {
		const { cwd, root, scope, files } = await configure(client === "claude" ? "codex" : client, false);
		const slug = cwd.replace(/^[/\\]/u, "").replace(/[/\\:]/gu, "-");
		const log =
			client === "claude"
				? join(root, "native", "projects", `-${slug}`, `${ID}.jsonl`)
				: join(root, "native", "sessions", `--${slug}--`, `2026-11-29_${ID}.jsonl`);
		if (client === "claude") {
			await mkdir(dirname(log), { recursive: true });
			await writeFile(
				log,
				`${JSON.stringify({ type: "user", sessionId: ID, cwd, message: { content: "Existing Claude thread" } })}\n`,
			);
		}
		const open = vi.fn(async () => {
			throw new Error("unexpected client launch");
		});
		const dependencies = {
			canSend: () => false,
			root,
			clients: () => [{ id: client, label: client }],
			hosts: async () => [],
			projects: async () => [{ path: cwd }],
			execution: () => ({ files, open }),
		};
		const localScope = { ...scope, client };
		const bridge = new DesktopAgentBridge(dependencies);
		const {
			sessions: [selected],
		} = await bridge.catalog(localScope);
		await bridge.setSaved(localScope, selected!.selectionId, true);
		const restarted = new DesktopAgentBridge(dependencies);
		await expect(restarted.saved(localScope)).resolves.toMatchObject([{ displayId: ID }]);
		await rm(log);
		await expect(restarted.saved(localScope)).resolves.toEqual([]);
		expect(open).not.toHaveBeenCalled();
	},
);

it("opens only verified saved history after a client is disabled and keeps earlier delivery available", async () => {
	const { cwd, root, scope, files } = await configure("pi", false);
	const otherProject = await directory();
	const onPrompt = vi.fn();
	const open = vi.fn(async (spec: AgentProcessSpec) => localProcess(spec, { onPrompt }));
	let enabled = true;
	const deps = {
		canSend: () => true,
		root,
		clients: () => (enabled ? TEST_CLIENTS : TEST_CLIENTS.filter(({ id }) => id !== "pi")),
		hosts: async () => [],
		projects: async () => [{ path: cwd }, { path: otherProject }],
		execution: () => ({ files, open }),
	};
	const live = new DesktopAgentBridge(deps);
	const { selectionId } = (await live.catalog(scope)).sessions[0]!;
	await live.setSaved(scope, selectionId, true);
	await live.send({ scope, selectionId, requestId: REQUEST, prompt: "Previous prompt" });
	await expect.poll(() => live.status(scope, selectionId, REQUEST)).toMatchObject({ status: "completed" });
	const previousLaunches = open.mock.calls.length;
	enabled = false;
	await expect(live.history(scope, selectionId)).rejects.toThrow(/read-only/u);
	const restarted = new DesktopAgentBridge(deps);
	await expect(restarted.sources()).resolves.toMatchObject({
		historyClients: expect.arrayContaining([{ id: "pi", label: "Pi" }]),
	});
	await expect(restarted.catalog(scope)).rejects.toThrow();
	const [saved] = await restarted.saved(scope);
	expect(saved).toMatchObject({ displayId: ID, readOnly: true, historyOnly: true });
	await expect(restarted.history(scope, saved!.selectionId)).resolves.toMatchObject({ cwd, externalSessionId: ID });
	await expect(restarted.history({ ...scope, project: otherProject }, saved!.selectionId)).rejects.toThrow();
	await expect(restarted.saved({ ...scope, project: otherProject })).resolves.toEqual([]);
	await expect(restarted.recent(scope)).resolves.toMatchObject([{ requestId: REQUEST, prompt: "Previous prompt" }]);
	await expect(restarted.recent({ ...scope, project: otherProject })).resolves.toEqual([]);
	enabled = true;
	await expect(
		restarted.send({ scope, selectionId: saved!.selectionId, requestId: NEXT, prompt: "Unexpected" }),
	).rejects.toThrow(/read-only/u);
	await restarted.setSaved(scope, saved!.selectionId, false);
	await expect(restarted.history(scope, saved!.selectionId)).rejects.toThrow(/read-only/u);
	expect(open).toHaveBeenCalledTimes(previousLaunches);
	expect(onPrompt).toHaveBeenCalledOnce();
});

it("checks a recorded DSH message against its durable turn after reconnecting without resending it", async () => {
	const { cwd, root, scope, files } = await configure("codex", false);
	const localScope = { ...scope, client: "dsh" as const };
	const path = dshFixtureLog(root, cwd, "session.jsonl");
	await mkdir(dirname(path), { recursive: true });
	const rows = [{ type: "session", id: ID, cwd }];
	const write = (events: readonly unknown[] = []) =>
		writeFile(path, `${[...rows, ...events].map((row) => JSON.stringify(row)).join("\n")}\n`);
	await write();
	const onPrompt = vi.fn();
	const open = vi.fn(async (spec: AgentProcessSpec) => localProcess(spec, { onPrompt }, true));
	const dependencies = {
		canSend: () => true,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [],
		projects: async () => [{ path: cwd }],
		execution: () => ({ files, open }),
	};
	const bridge = new DesktopAgentBridge(dependencies);
	const {
		sessions: [selected],
	} = await bridge.catalog(localScope);
	await bridge.setSaved(localScope, selected!.selectionId, true);
	await bridge.send({
		scope: localScope,
		selectionId: selected!.selectionId,
		requestId: REQUEST,
		prompt: "Same prompt",
	});
	await expect
		.poll(() => bridge.status(localScope, selected!.selectionId, REQUEST))
		.toMatchObject({ status: "unconfirmed" });
	const restarted = new DesktopAgentBridge(dependencies);
	const [saved] = await restarted.saved(localScope);
	const unrelated = [
		{ type: "turn/start", data: { turn: 1 } },
		{ type: "user/message", data: { id: "other-prompt", content: [{ type: "text", text: "Same prompt" }] } },
		{ type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } },
	];
	await write(unrelated);
	await expect(restarted.status(localScope, saved!.selectionId, REQUEST)).resolves.toMatchObject({
		status: "unconfirmed",
	});
	await write([
		...unrelated,
		{ type: "turn/start", data: { turn: 2 } },
		{ type: "user/message", data: { id: "prompt-1" } },
		{
			type: "assistant/message",
			data: { turn: 2, message: { content: [{ type: "text", text: "Recovered reply" }] } },
		},
		{ type: "turn/end", data: { turn: 2, reason: { kind: "completed" } } },
	]);
	await expect(restarted.status(localScope, saved!.selectionId, REQUEST)).resolves.toMatchObject({
		status: "completed",
		text: "Recovered reply",
	});
	await expect(
		restarted.send({ scope: localScope, selectionId: saved!.selectionId, requestId: REQUEST, prompt: "Same prompt" }),
	).resolves.toMatchObject({ status: "completed" });
	expect(onPrompt).toHaveBeenCalledOnce();
	expect(open).toHaveBeenCalledOnce();
});

it.skipIf(process.platform !== "linux")(
	"loads native Codex groups through a desktop executable fallback when the launcher PATH lacks Codex",
	async () => {
		const { cwd, root, scope, files } = await configure("codex", false);
		const pathBin = join(root, "bin");
		const appBin = join(root, "ChatGPT resources");
		await Promise.all([mkdir(pathBin), mkdir(appBin)]);
		vi.stubEnv("PATH", pathBin);
		const projectExecutable = join(cwd, "codex");
		const nonExecutable = join(appBin, "not-executable");
		const appExecutable = join(appBin, "codex");
		const writeCodex = async (path: string, group: string, mode = 0o755) => {
			await writeFile(
				path,
				`#!${process.execPath}
const readline = require("node:readline");
if (process.argv[2] !== "app-server") process.exit(1);
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") console.log(JSON.stringify({ id, result: {} }));
  if (method === "thread/list") {
    if (params.cwd !== process.cwd() || params.currentAccountOnly !== true) process.exit(1);
    console.log(JSON.stringify({ id, result: { data: [
      { id: ${JSON.stringify(ID)}, cwd: process.cwd(), section: { id: "work", name: ${JSON.stringify(group)} } },
      { id: ${JSON.stringify(OTHER)}, cwd: "/another-project", section: { id: "other", name: "Other" } },
    ] } }));
  }
});
`,
				{ mode },
			);
		};
		await writeCodex(projectExecutable, "Project executable");
		await writeCodex(nonExecutable, "Non-executable fallback", 0o644);
		const bridge = new DesktopAgentBridge({
			canSend: () => true,
			root,
			clients: () => TEST_CLIENTS,
			hosts: async () => [],
			projects: async () => [{ path: cwd }],
			execution: () => ({
				files,
				open: async (spec) => spawnAgentLineProcess(spec, ["codex", appBin, nonExecutable, appExecutable]),
			}),
		});

		await expect(bridge.catalog(scope)).rejects.toThrow("Cannot find codex on PATH");
		await writeCodex(appExecutable, "Desktop installation");
		await expect(bridge.catalog(scope)).resolves.toMatchObject({
			sessions: [{ displayId: ID, section: { id: "work", name: "Desktop installation" } }],
		});

		await writeCodex(join(pathBin, "codex"), "PATH installation");
		await expect(bridge.catalog(scope)).resolves.toMatchObject({
			sessions: [{ displayId: ID, section: { id: "work", name: "PATH installation" } }],
		});
	},
);

it.each(["codex", "pi", "dsh"] as const)(
	"finds and sends to an existing %s session on both local and SSH hosts",
	async (client) => {
		for (const remote of [false, true]) {
			const { cwd, root, scope, files } = await configure(client, remote);
			const onPrompt = vi.fn();
			const approval = vi.fn();
			const opened = vi.fn();
			const bridge = new DesktopAgentBridge({
				canSend: () => true,
				root,
				clients: () => TEST_CLIENTS,
				hosts: async () => [HOST],
				projects: async () => [{ path: cwd }, { path: formatSshProjectUri(HOST.id, "/home/ssh/project") }],
				execution: (host) => ({
					files,
					open: async (spec) => {
						opened(host?.id, spec.command);
						if (host) {
							const { ssh } = remoteProcess(spec, onPrompt);
							return openSshAgentProcess(ssh, spec);
						}
						return localProcess(spec, { onPrompt, permission: approval });
					},
				}),
			});
			expect(await bridge.sources()).toMatchObject({
				hosts: [{ id: HOST.id }],
				projects: [{ hostId: null }, { hostId: HOST.id }],
			});
			const { sessions } = await bridge.catalog(scope);
			expect(sessions).toHaveLength(1);
			const selectionId = sessions[0]!.selectionId;
			const wrong = remote
				? { ...scope, hostId: null, project: cwd }
				: { ...scope, hostId: HOST.id, project: formatSshProjectUri(HOST.id, "/home/ssh/project") };
			await expect(
				bridge.send({ scope: wrong, selectionId, requestId: REQUEST, prompt: "wrong host" }),
			).rejects.toThrow("another project or host");
			const request = { scope, selectionId, requestId: REQUEST, prompt: "continue this original session" };
			await expect(bridge.send(request)).resolves.toMatchObject({ status: "starting" });
			await expect(bridge.send({ ...request, prompt: "different input" })).rejects.toThrow(/different message/u);
			await expect
				.poll(() => bridge.status(scope, selectionId))
				.toMatchObject({ status: "completed", text: "已收到" });
			await expect(bridge.send(request)).resolves.toMatchObject({ status: "completed" });
			await expect(bridge.send({ ...request, prompt: "different input" })).rejects.toThrow(/different message/u);
			expect(onPrompt).toHaveBeenCalledOnce();
			expect(opened).toHaveBeenCalledWith(remote ? HOST.id : undefined, client);
			if (client === "codex" && !remote) expect(approval).toHaveBeenCalledWith({ decision: "decline" });
		}
	},
);

it.each([false, true] as const)("reads Pi history and model metadata on %s projects", async (remote) => {
	const { root, scope, files } = await configure("pi", remote);
	const clientCwd = remote ? "/home/ssh/project" : scope.project;
	const pathSlug = clientCwd.replace(/^[/\\]/u, "").replace(/[/\\:]/gu, "-");
	const file = join(root, "native", "sessions", `--${pathSlug}--`, `2026-11-29_${ID}.jsonl`);
	await writeFile(
		file,
		[
			JSON.stringify({ type: "session", id: ID, cwd: clientCwd, createdAt: 1795963326000 }),
			JSON.stringify({ type: "session_info", name: "Pi 历史会话" }),
			JSON.stringify({ type: "model_change", provider: "anthropic", modelId: "claude-sonnet-4-5" }),
			JSON.stringify({
				type: "message",
				timestamp: "2026-11-29T12:00:00.000Z",
				message: { role: "user", content: [{ type: "text", text: "读取当前计划" }] },
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-11-29T12:00:01.000Z",
				message: {
					role: "assistant",
					content: [
						{ type: "thinking", thinking: "先读取历史" },
						{ type: "text", text: "当前计划已经读取。" },
						{ type: "toolCall", name: "read", arguments: { path: "PLAN.md" } },
					],
				},
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-11-29T12:00:02.000Z",
				message: {
					role: "toolResult",
					content: [{ type: "text", text: "计划文件内容" }],
				},
			}),
		].join("\n"),
	);
	const bridge = new DesktopAgentBridge({
		canSend: () => true,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => (remote ? [HOST] : []),
		projects: async () => [{ path: scope.project }],
		execution: () => ({
			files,
			open: async (spec) => localProcess(spec, { onPrompt: () => {} }),
		}),
	});
	const page = await bridge.catalog(scope);
	expect(page.sessions[0]).toMatchObject({
		title: "Pi 历史会话",
		modelProvider: "anthropic",
		model: "claude-sonnet-4-5",
	});
	await expect(bridge.history(scope, page.sessions[0]!.selectionId)).resolves.toMatchObject({
		externalSessionId: ID,
		cwd: clientCwd,
		modelProvider: "anthropic",
		model: "claude-sonnet-4-5",
		messages: [
			{ role: "user", text: "读取当前计划" },
			{ role: "thinking", text: "先读取历史" },
			{ role: "assistant", text: "当前计划已经读取。" },
			{ role: "tool", text: 'read\n{"path":"PLAN.md"}' },
			{ role: "tool", text: "计划文件内容" },
		],
	});
});

it("shows the Codex model, reads bounded history, and creates a dedicated branch", async () => {
	const { cwd, root, scope, files } = await configure("codex", false);
	const codexHome = join(root, "synthetic-codex");
	const rolloutPath = join(codexHome, "sessions", `rollout-${ID}.jsonl`);
	await mkdir(dirname(rolloutPath), { recursive: true });
	await writeFile(
		rolloutPath,
		[
			{ type: "session_meta", payload: { id: ID, cwd } },
			{ type: "event_msg", payload: { type: "task_started", turn_id: "turn0" } },
			{
				type: "token_usage_record",
				payload: {
					thread_id: ID,
					turn_id: "turn0",
					response_id: "response-1",
					model: "gpt-6.1-sol",
					usage: { input_tokens: 7, cached_input_tokens: 0, output_tokens: 3, total_tokens: 10 },
				},
			},
			{ type: "event_msg", payload: { type: "task_complete", turn_id: "turn0" } },
		]
			.map((event) => JSON.stringify(event))
			.join("\n"),
	);
	const bridge = new DesktopAgentBridge({
		canSend: () => true,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [],
		projects: async () => [{ path: cwd }],
		execution: () => ({
			files: { ...files, codexRoot: async () => codexHome },
			open: async (spec) => localProcess(spec, { onPrompt: () => {}, rolloutPath }),
		}),
	});
	const page = await bridge.catalog(scope);
	expect(page.sessions[0]).toMatchObject({ modelProvider: "openai", model: "gpt-6.1-sol" });
	const history = await bridge.history(scope, page.sessions[0]!.selectionId);
	expect(history).toMatchObject({
		modelProvider: "openai",
		model: "gpt-6.1-sol",
		messages: [
			{ role: "user", text: "当前进度？" },
			{ role: "assistant", text: "正在检查测试。", usage: { totalTokens: 10, cachedReadTokens: 0 } },
		],
		usageSummary: { own: { turnsWithUsage: 1, usage: { totalTokens: 10 } } },
	});
	const forked = await bridge.fork(scope, page.sessions[0]!.selectionId);
	expect(forked).toMatchObject({ displayId: OTHER, model: "gpt-6.1-sol" });
});

it.each(["mode", "missing-method"] as const)(
	"reads old Codex history in read-only mode (%s)",
	async (legacyHistory) => {
		const { scope, root, files } = await configure("codex", false);
		const observe = vi.fn();
		const bridge = new DesktopAgentBridge({
			canSend: () => false,
			root,
			clients: () => TEST_CLIENTS,
			hosts: async () => [],
			projects: async () => [{ path: scope.project }],
			execution: () => ({
				files,
				open: async (spec) => localProcess(spec, { onPrompt: vi.fn(), legacyHistory, observe }),
			}),
		});
		const { selectionId } = (await bridge.catalog(scope)).sessions[0]!;
		await expect(bridge.history(scope, selectionId)).resolves.toMatchObject({
			messages: [
				{ role: "user", text: "当前进度？" },
				{ role: "assistant", text: "历史已恢复。" },
			],
			model: "gpt-6.1-sol",
			truncated: false,
		});
		expect(observe).toHaveBeenCalledWith("thread/read", { threadId: ID, includeTurns: true });
		expect(observe.mock.calls.some(([method]) => method === "thread/resume" || method === "turn/start")).toBe(false);
	},
);

it("restores saved Codex targets and reconciles an admitted branch turn after restart without resending", async () => {
	const { scope, root, files } = await configure("codex", false);
	const onPrompt = vi.fn();
	const observe = vi.fn();
	let catalogIds = [ID];
	let turnStatus = "inProgress";
	let canSend = true;
	const deps = {
		canSend: () => canSend,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [],
		projects: async () => [{ path: scope.project }],
		execution: () => ({
			files,
			open: async (spec: AgentProcessSpec) =>
				localProcess(
					spec,
					{
						onPrompt,
						observe,
						catalogIds: () => catalogIds,
						turnStatus: () => turnStatus,
					},
					true,
				),
		}),
	};
	const bridge = new DesktopAgentBridge(deps);
	const original = (await bridge.catalog(scope)).sessions[0]!;
	await bridge.setSaved(scope, original.selectionId, true);
	const branch = await bridge.fork(scope, original.selectionId);
	expect(branch).toMatchObject({ displayId: OTHER, forkedFrom: ID });
	catalogIds = [ID, OTHER];
	const request = { scope, selectionId: branch.selectionId, requestId: REQUEST, prompt: "Check progress" };
	await bridge.send(request);
	await expect.poll(() => bridge.recent(scope)).toMatchObject([{ status: "unconfirmed", codexTurnId: "turn1" }]);
	canSend = false;
	const restarted = new DesktopAgentBridge(deps);
	const saved = await restarted.saved(scope);
	expect(saved).toMatchObject([{ displayId: OTHER, forkedFrom: ID }, { displayId: ID }]);
	const restored = saved[0]!.selectionId;
	const reconciled = { status: "completed", codexTurnId: "turn1", text: "历史已恢复。" };
	await expect(restarted.status(scope, restored, REQUEST)).resolves.toMatchObject({
		status: "unconfirmed",
		codexTurnInProgress: true,
	});
	turnStatus = "completed";
	catalogIds = [ID];
	observe.mockClear();
	await expect(restarted.status(scope, restored, REQUEST)).resolves.toMatchObject({ status: "unconfirmed" });
	expect(observe.mock.calls.some(([method]) => method === "thread/turns/list")).toBe(false);
	catalogIds = [ID, OTHER];
	await expect(restarted.status(scope, restored, REQUEST)).resolves.toMatchObject(reconciled);
	await expect(new DesktopAgentBridge(deps).recent(scope)).resolves.toMatchObject([reconciled]);
	await expect(restarted.send({ ...request, selectionId: restored })).resolves.toMatchObject(reconciled);
	expect(onPrompt).toHaveBeenCalledOnce();
	await restarted.setSaved(scope, saved[1]!.selectionId, false);
	await expect(new DesktopAgentBridge(deps).saved(scope)).resolves.toMatchObject([
		{ displayId: OTHER, forkedFrom: ID },
	]);
	catalogIds = [ID];
	await expect(new DesktopAgentBridge(deps).saved(scope)).resolves.toEqual([]);
});

it("keeps a local Codex delivery with a lost admission receipt unconfirmed", async () => {
	const { scope, root, files } = await configure("codex", false);
	const observe = vi.fn();
	const onPrompt = vi.fn();
	const deps = {
		canSend: () => true,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [],
		projects: async () => [{ path: scope.project }],
		execution: () => ({
			files,
			open: async (spec: AgentProcessSpec) => localProcess(spec, { onPrompt, observe, loseReceipt: true }, true),
		}),
	};
	const bridge = new DesktopAgentBridge(deps);
	const original = (await bridge.catalog(scope)).sessions[0]!;
	await bridge.setSaved(scope, original.selectionId, true);
	const request = { scope, selectionId: original.selectionId, requestId: REQUEST, prompt: "Check progress" };
	await bridge.send(request);
	await expect.poll(() => bridge.recent(scope)).toMatchObject([{ status: "unconfirmed" }]);
	const restarted = new DesktopAgentBridge(deps);
	const { selectionId } = (await restarted.saved(scope))[0]!;
	await expect(restarted.status(scope, selectionId, REQUEST)).resolves.toMatchObject({
		status: "unconfirmed",
		codexTurnId: undefined,
	});
	await expect(restarted.send({ ...request, selectionId })).resolves.toMatchObject({ status: "unconfirmed" });
	expect(observe.mock.calls.some(([method]) => method === "thread/turns/list")).toBe(false);
	expect(onPrompt).toHaveBeenCalledOnce();
});

it("waits for a closing local Codex thread and reports a still-occupied thread without sending", async () => {
	const { scope, root, files } = await configure("codex", false);
	const onPrompt = vi.fn();
	const observe = vi.fn();
	const resumeFailure = vi
		.fn<() => "closing" | "occupied" | undefined>()
		.mockReturnValueOnce("closing")
		.mockReturnValueOnce(undefined)
		.mockReturnValue("occupied");
	const bridge = new DesktopAgentBridge({
		canSend: () => true,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [],
		projects: async () => [{ path: scope.project }],
		execution: () => ({ files, open: async (spec) => localProcess(spec, { onPrompt, observe, resumeFailure }) }),
	});
	const { selectionId } = (await bridge.catalog(scope)).sessions[0]!;
	await bridge.send({ scope, selectionId, requestId: REQUEST, prompt: "Wait for unload" });
	await expect
		.poll(() => bridge.status(scope, selectionId, REQUEST))
		.toMatchObject({ status: "completed", codexTurnId: "turn1" });
	expect(observe).toHaveBeenCalledWith("thread/unsubscribe", { threadId: ID });
	await bridge.send({ scope, selectionId, requestId: NEXT, prompt: "External writer" });
	await expect
		.poll(() => bridge.status(scope, selectionId, NEXT))
		.toMatchObject({ status: "failed", errorCode: "session_writer_conflict" });
	expect(resumeFailure).toHaveBeenCalledTimes(3);
	expect(observe).toHaveBeenCalledWith(
		"thread/resume",
		expect.objectContaining({ config: { thread_unload_delay_secs: 0 } }),
	);
	expect(onPrompt).toHaveBeenCalledOnce();
});

it("requires authorization for each new delivery and keeps the accepted request readable afterward", async () => {
	const { cwd, root, scope, files } = await configure("codex", false);
	const onPrompt = vi.fn();
	let enabled = false;
	const bridge = new DesktopAgentBridge({
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [],
		projects: async () => [{ path: cwd }],
		canSend: () => enabled,
		execution: () => ({ files, open: async (spec) => localProcess(spec, { onPrompt }) }),
	});
	const page = await bridge.catalog(scope);
	const selectionId = page.sessions[0]!.selectionId;
	const request = { scope, selectionId, requestId: REQUEST, prompt: "Request the latest progress" };
	await expect(bridge.send(request)).rejects.toThrow(/authorization/u);
	await expect(bridge.status(scope, selectionId)).resolves.toBeNull();
	expect(onPrompt).not.toHaveBeenCalled();

	enabled = true;
	await bridge.send(request);
	await expect.poll(() => bridge.status(scope, selectionId)).toMatchObject({ status: "completed" });

	enabled = false;
	await expect(bridge.send(request)).resolves.toMatchObject({ status: "completed" });
	await expect(bridge.recent(scope)).resolves.toMatchObject([{ requestId: REQUEST }]);
	await expect(bridge.send({ ...request, requestId: NEXT })).rejects.toThrow(/authorization/u);
	expect(onPrompt).toHaveBeenCalledOnce();
});

it.skipIf(typeof zlib.zstdCompressSync !== "function")(
	"shows the DSH model and reads history across independent compressed log frames",
	async () => {
		const { cwd, root, scope, files } = await configure("dsh", false);
		const file = dshFixtureLog(root, cwd, "session.v3.jsonl.zstd");
		const frames = [
			{
				type: "session",
				id: ID,
				cwd,
				createdAt: 1795963326000,
			},
			{
				type: "request/header",
				data: { header: { config: { provider: "deepseek", model: "deepseek-v4.1-flash" } } },
			},
			{
				type: "user/message",
				seq: 2,
				time: 1795963327000,
				data: { content: [{ type: "text", text: "请汇报当前进度" }] },
			},
			{
				type: "assistant/message",
				seq: 3,
				time: 1795963328000,
				data: { message: { content: [{ type: "text", text: "正在检查项目。" }] } },
			},
			{
				type: "tool/result",
				seq: 4,
				data: { message: { content: [{ type: "text", text: "检查完成" }] } },
			},
		];
		await writeFile(file, Buffer.concat(frames.map((frame) => zlib.zstdCompressSync(`${JSON.stringify(frame)}\n`))));
		const bridge = new DesktopAgentBridge({
			canSend: () => true,
			root,
			clients: () => TEST_CLIENTS,
			hosts: async () => [],
			projects: async () => [{ path: cwd }],
			execution: () => ({
				files,
				open: async (spec) =>
					localProcess(spec, {
						onPrompt: () => {},
						initialize: (params) => {
							if (spec.command === "dsh")
								expect(params).toMatchObject({ provider: "deepseek", model: "deepseek-v4.1-flash" });
						},
					}),
			}),
		});
		const page = await bridge.catalog(scope);
		expect(page.sessions[0]).toMatchObject({ modelProvider: "deepseek", model: "deepseek-v4.1-flash" });
		const history = await bridge.history(scope, page.sessions[0]!.selectionId);
		expect(history).toMatchObject({
			modelProvider: "deepseek",
			model: "deepseek-v4.1-flash",
			messages: [
				{ role: "user", text: "请汇报当前进度" },
				{ role: "assistant", text: "正在检查项目。" },
				{ role: "tool", text: "检查完成" },
			],
		});
		const request = { scope, selectionId: page.sessions[0]!.selectionId, requestId: REQUEST, prompt: "继续检查" };
		await bridge.send(request);
		await expect
			.poll(() => bridge.status(scope, request.selectionId, request.requestId))
			.toMatchObject({ status: "completed" });
	},
);

it.skipIf(typeof zlib.zstdCompressSync !== "function")(
	"reads DSH history through the SSH project file adapter",
	async () => {
		const { root, scope, files } = await configure("dsh", true);
		const remoteCwd = "/home/ssh/project";
		const file = dshFixtureLog(root, remoteCwd, "session.v3.jsonl.zstd");
		const frames = [
			{ type: "session", id: ID, cwd: remoteCwd, createdAt: 1795963326000 },
			{
				type: "request/header",
				data: { header: { config: { provider: "deepseek", model: "deepseek-v4.1-flash" } } },
			},
			{ type: "user/message", data: { content: [{ type: "text", text: "SSH 上下文" }] } },
			{ type: "assistant/message", data: { message: { content: [{ type: "text", text: "已读取" }] } } },
		];
		await writeFile(file, Buffer.concat(frames.map((frame) => zlib.zstdCompressSync(`${JSON.stringify(frame)}\n`))));
		const bridge = new DesktopAgentBridge({
			canSend: () => true,
			root,
			clients: () => TEST_CLIENTS,
			hosts: async () => [HOST],
			projects: async () => [{ path: scope.project }],
			execution: () => ({
				files,
				open: async (spec) => openSshAgentProcess(remoteProcess(spec, vi.fn()).ssh, spec),
			}),
		});
		const page = await bridge.catalog(scope);
		const history = await bridge.history(scope, page.sessions[0]!.selectionId);
		expect(history).toMatchObject({
			cwd: remoteCwd,
			modelProvider: "deepseek",
			model: "deepseek-v4.1-flash",
			messages: [
				{ role: "user", text: "SSH 上下文" },
				{ role: "assistant", text: "已读取" },
			],
		});
	},
);

it("records a Codex writer conflict as a retryable failure without treating it as sent", async () => {
	const { cwd, root, scope, files } = await configure("codex", false);
	const prompted = vi.fn();
	const bridge = new DesktopAgentBridge({
		canSend: () => true,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [],
		projects: async () => [{ path: cwd }],
		execution: () => ({
			files,
			open: async (spec) => localProcess(spec, { onPrompt: prompted, activeWriter: true }),
		}),
	});
	const selectionId = (await bridge.catalog(scope)).sessions[0]!.selectionId;
	await bridge.send({ scope, selectionId, requestId: REQUEST, prompt: "不会发出" });
	await expect
		.poll(() => bridge.status(scope, selectionId, REQUEST))
		.toMatchObject({
			status: "failed",
			errorCode: "session_writer_conflict",
		});
	expect(prompted).not.toHaveBeenCalled();
});

it("recovers an interrupted SSH delivery offline after restart and does not replay it", async () => {
	const { root, scope, files } = await configure("codex", true);
	const onPrompt = vi.fn();
	let offline = false;
	let cleanup: ReturnType<typeof vi.fn> | undefined;
	const deps = {
		canSend: () => true,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [HOST],
		projects: async () => [{ path: scope.project }],
		execution: () => ({
			files,
			open: async (spec: AgentProcessSpec) => {
				if (offline) throw new Error("offline");
				const remote = remoteProcess(spec, onPrompt, true);
				cleanup = remote.cleanup;
				return openSshAgentProcess(remote.ssh, spec);
			},
		}),
	};
	const bridge = new DesktopAgentBridge(deps);
	const selectionId = (await bridge.catalog(scope)).sessions[0]!.selectionId;
	const request = { scope, selectionId, requestId: REQUEST, prompt: "first send" };
	await bridge.send(request);
	await expect
		.poll(() => bridge.status(scope, selectionId, REQUEST))
		.toMatchObject({ status: "unconfirmed", text: "已收到" });
	expect(cleanup).toHaveBeenCalled();
	await expect(bridge.send({ ...request, requestId: NEXT })).rejects.toThrow("Check the original session");
	await expect(bridge.send(request)).resolves.toMatchObject({ status: "unconfirmed" });
	offline = true;
	const restarted = new DesktopAgentBridge(deps);
	await expect(restarted.recent(scope)).resolves.toMatchObject([
		{ requestId: REQUEST, status: "unconfirmed", text: "已收到" },
	]);
	expect(onPrompt).toHaveBeenCalledOnce();
});

it("rejects a native session reopened in a different working directory before sending", async () => {
	const { scope, root, files } = await configure("codex", false);
	const otherCwd = await directory();
	const onPrompt = vi.fn();
	const bridge = new DesktopAgentBridge({
		canSend: () => true,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [],
		projects: async () => [{ path: scope.project }],
		execution: () => ({ files, open: async (spec) => localProcess(spec, { onPrompt, cwd: otherCwd }) }),
	});
	const selectionId = (await bridge.catalog(scope)).sessions[0]!.selectionId;
	await bridge.send({ scope, selectionId, requestId: REQUEST, prompt: "must not send" });
	await expect
		.poll(() => bridge.status(scope, selectionId))
		.toMatchObject({ status: "failed", errorMessage: expect.stringContaining("another project directory") });
	expect(onPrompt).not.toHaveBeenCalled();
});

it("exposes a stable target and rejects a stale cross-agent state revision", async () => {
	const { cwd, root, scope, files } = await configure("codex", false);
	const open = vi.fn(async (spec: AgentProcessSpec) => localProcess(spec, { onPrompt: vi.fn() }));
	const bridge = new DesktopAgentBridge({
		canSend: () => true,
		root,
		clients: () => TEST_CLIENTS,
		hosts: async () => [],
		projects: async () => [{ path: cwd }],
		execution: () => ({ files, open }),
	});
	const first = await bridge.catalog(scope);
	const second = await bridge.catalog(scope);
	open.mockClear();
	expect(first.sessions[0]).toMatchObject({
		targetId: second.sessions[0]!.targetId,
		stateFreshness: "live_rpc",
		writerLockState: "unknown",
	});
	const selected = first.sessions[0]!;
	await expect(
		bridge.send({
			scope,
			selectionId: selected.selectionId,
			targetId: "0".repeat(64),
			requestId: REQUEST,
			prompt: "不会发送",
		}),
	).rejects.toThrow(/external session state changed/u);
	expect(open).not.toHaveBeenCalled();
	await bridge.send({ scope, selectionId: selected.selectionId, requestId: REQUEST, prompt: "读取状态" });
	const completed = await vi.waitFor(async () => {
		const delivery = await bridge.status(scope, selected.selectionId, REQUEST);
		expect(delivery).toMatchObject({ status: "completed", ackStage: "completed", stateFreshness: "cached_snapshot" });
		return delivery!;
	});
	expect(await bridge.chatStatus(scope, second.sessions[0]!.selectionId, REQUEST)).toMatchObject({
		delivery: { requestId: REQUEST, targetId: selected.targetId },
		messages: [{ role: "assistant", text: "已收到" }],
		truncated: false,
	});
	expect(await bridge.chatStatus(scope, selected.selectionId, NEXT)).toBeNull();
	await expect(bridge.chatStatus({ ...scope, client: "pi" }, selected.selectionId, REQUEST)).rejects.toThrow();
	expect(completed.stateRevision).toMatch(/^[a-f0-9]{64}$/u);
	await expect(
		bridge.send({
			scope,
			selectionId: selected.selectionId,
			expectedStateRevision: "1".repeat(64),
			requestId: NEXT,
			prompt: "过期状态",
		}),
	).rejects.toThrow(/external session state changed/u);
});

it("lists Codex models without starting a turn and submits the selected model to this thread only", async () => {
	const cwd = await directory();
	const scope = { project: cwd, hostId: null, client: "codex" } as const;
	const onPrompt = vi.fn();
	const observe = vi.fn();
	const bridge = new DesktopAgentBridge({
		root: await directory(),
		canSend: () => true,
		projects: async () => [{ path: cwd }],
		hosts: async () => [],
		clients: () => TEST_CLIENTS,
		execution: () => ({ files: localSessionFiles, open: async (spec) => localProcess(spec, { onPrompt, observe }) }),
	});
	const [selected] = (await bridge.catalog(scope)).sessions;
	const { selectionId } = selected;
	await expect(bridge.models(scope, selectionId)).resolves.toEqual({
		current: "gpt-6.1-sol",
		options: [
			{
				id: "other",
				label: "Alternative",
				reasoning: { options: [{ id: "high", label: "high" }], default: undefined },
			},
		],
	});
	expect(onPrompt).not.toHaveBeenCalled();
	await bridge.send({
		scope,
		selectionId,
		prompt: "test",
		requestId: REQUEST,
		model: "other",
		reasoningEffort: "high",
	});
	await vi.waitFor(async () =>
		expect(await bridge.status(scope, selectionId, REQUEST)).toMatchObject({ status: "completed", model: "other" }),
	);
	expect(observe).toHaveBeenCalledWith(
		"turn/start",
		expect.objectContaining({ threadId: ID, model: "other", effort: "high" }),
	);
	await bridge.send({ scope, selectionId, prompt: "test", requestId: NEXT, model: "removed" });
	await vi.waitFor(async () =>
		expect(await bridge.status(scope, selectionId, NEXT)).toMatchObject({ status: "failed" }),
	);
	expect(onPrompt).toHaveBeenCalledOnce();
});
