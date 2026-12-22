import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { AgentProfile, AgentTeamDocument } from "@567agent/agent-team";
import { codingAgentSessionShardPath } from "@567agent/coding-agent/bootstrap";
import { type RuntimeHost, RuntimeModel, runtimeError } from "@567agent/runtime-core";
import { createUnavailableModel } from "@567agent/runtime-desktop";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ManagedWorktreeRecord } from "../../shared/project-collaboration.js";
import { resolveDesktopSessionOpenTarget } from "../../shared/session-access.js";
import { ProjectCollaborationService } from "../project-collaboration/service.js";
import { ManagedWorktreeService } from "../project-collaboration/worktree-service.js";
import { onConversationListChanged } from "./conversation-list-events.js";
import type { ConversationOwnershipCatalogPort } from "./conversation-ownership-catalog.js";
import { type DesktopConversationError, DesktopConversationService } from "./desktop-conversation-service.js";
import { resolveDesktopSessionConfig } from "./resolve-session-config.js";
import { readSessionAgentBinding, recordSessionAgentBinding } from "./session-agent-binding-store.js";

const managedProject = vi.hoisted(() => ({ path: "", screenEnabled: false }));

vi.mock("../models/model-settings-service.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../models/model-settings-service.js")>()),
	readModelsConfigSync: () => ({
		providers: {
			"567api_alpha": {
				displayName: "Old display alias",
				headers: { "X-567-Group": encodeURIComponent("Team A"), Authorization: "private-header" },
				models: [
					{ id: "vendor/mixed", output: ["text", "image"] },
					{ id: "render", output: ["image"] },
				],
			},
			"567api_beta": { displayName: "567 · Team B (1.5x)", headers: { "X-567-Group": "%ZZ" } },
			"567api_98c123": { headers: { "x-567-group": encodeURIComponent("画图模型") } },
			custom: { displayName: "Custom group" },
		},
	}),
}));

vi.mock("../567api/service-route-store.js", () => ({
	getApi567RouteStore: () => ({ trustedOrigins: [], route: "default" }),
}));

vi.mock("../config/desktop-config-store.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../config/desktop-config-store.js")>()),
	readScreenControlConfigSync: () => ({
		observeEnabled: managedProject.screenEnabled,
		inputEnabled: managedProject.screenEnabled,
	}),
	readDesktopConfig: async () => ({
		projects: managedProject.path ? [{ path: managedProject.path }] : [],
		archivedProjects: [],
	}),
}));

vi.mock("../logger.js", () => ({
	getAppLogger: () => ({
		debug: () => undefined,
		error: () => undefined,
		info: () => undefined,
		warn: () => undefined,
	}),
}));

vi.mock("../app-monitor/app-monitor-service.js", () => ({
	monitorRuntimeSession: () => undefined,
}));

vi.mock("../ipc/fs.js", () => ({
	allowProjectRoot: () => undefined,
	DEFAULT_CONVERSATION_CWD: "C:/vetta/conversation",
	DEFAULT_CONVERSATION_SESSION_DIR: "C:/vetta/conversation/.vetta/sessions",
	DEFAULT_IM_CONVERSATION_CWD: "C:/vetta/im",
	DEFAULT_IM_CONVERSATION_SESSION_DIR: "C:/vetta/im/.vetta/sessions",
	KB_PROCESSING_CWD: "C:/vetta/knowledge",
	KB_PROCESSING_SESSION_DIR: "C:/vetta/knowledge/.vetta/sessions",
	readDesktopConfig: async () => ({
		screenControl: { observeEnabled: managedProject.screenEnabled, inputEnabled: managedProject.screenEnabled },
		defaultAgentMode: "work",
		defaultExecutionMode: "sandbox",
		experimental: {},
	}),
}));

vi.mock("../plugins/plugin-catalog.js", () => ({
	pluginAgentContributionService: {
		buildRuntimeConfig: () => undefined,
	},
}));

vi.mock("../runtime.js", () => ({
	getSharedRuntime: () => {
		throw new Error("Unexpected shared runtime access in unit test");
	},
}));

vi.mock("../sandbox/capability.js", () => ({
	assertSandboxAvailableForMode: async () => undefined,
}));

const temporaryRoots: string[] = [];

function createAgentTeamDocument(agents: readonly AgentProfile[]): AgentTeamDocument {
	return { schemaVersion: 1, revision: 1, agents, teams: [] } as AgentTeamDocument;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
	let resolvePromise: ((value: T) => void) | undefined;
	const promise = new Promise<T>((resolve) => {
		resolvePromise = resolve;
	});
	return {
		promise,
		resolve: (value) => resolvePromise?.(value),
	};
}

afterEach(async () => {
	managedProject.path = "";
	managedProject.screenEnabled = false;
	vi.unstubAllEnvs();
	await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("DesktopConversationService conversation models", () => {
	function setup(currentKey: string) {
		const model = (provider: string, id: string) => ({
			provider,
			id,
			name: id,
			input: ["text", "image"],
			reasoning: false,
			contextWindow: 32_000,
		});
		const models = [
			model("567api_alpha", "vendor/mixed"),
			model("567api_beta", "vendor/mixed"),
			model("567api_alpha", "render"),
			model("567api_image", "ordinary"),
			model("567api_98c123", "ordinary"),
			model("custom", "gpt-image-1"),
			{ ...model("custom", "image-api"), output: ["image"] },
			model("custom", "vision-ocr"),
		];
		const runtime = {
			readSessionCurrentModel: () => models.find((entry) => `${entry.provider}/${entry.id}` === currentKey),
			readSessionAvailableModels: () => models,
			updateSettings: vi.fn(async (_sessionId: string, patch: { modelKey: string }) => {
				currentKey = patch.modelKey;
			}),
			getState: () => ({ isStreaming: false }),
			getFullHistory: () => [{ type: "message", entryId: "user-1", message: { role: "user" } }],
			getMessages: () => [{ role: "user" }],
			getSessionPath: () => "session.jsonl",
			replaceLastUserMessage: vi.fn(),
			prompt: vi.fn(async () => ({ status: "completed" })),
			continue: vi.fn(),
		};
		const service = new DesktopConversationService(runtime as unknown as RuntimeHost);
		return { runtime, service };
	}

	function setupReasoningSessions() {
		const base = {
			...createUnavailableModel(),
			provider: "custom",
			id: "vendor/chat",
			reasoning: true,
			maxTokens: 8192,
		};
		const models = [
			{
				...base,
				reasoningLevels: ["low", "max"],
				defaultReasoningLevel: "max",
				capabilities: {
					tools: false,
					streaming: true,
					reasoning: true,
					structuredOutput: false,
					parallelToolCalls: false,
					input: base.input,
				},
			},
			{ ...base, id: "preset" },
			{ ...base, id: "plain", reasoning: false },
		];
		const resolveCredential = vi.fn(async () => "test");
		function makeSession() {
			return new RuntimeModel({
				initialModel: models[0],
				initialThinkingLevel: "max",
				catalog: {
					listAvailable: () => models,
					find: (provider, id) => models.find((model) => model.provider === provider && model.id === id),
					refresh: vi.fn(),
				},
				credentials: { resolve: resolveCredential, refreshAuth: vi.fn() },
			});
		}
		const sessions = { a: makeSession(), b: makeSession() };
		const runtime = {
			getFullHistory: () => [],
			getState: (id: keyof typeof sessions) => ({ thinkingLevel: sessions[id].readThinkingLevel() }),
			readSessionCurrentModel: (id: keyof typeof sessions) => sessions[id].readCurrentModel(),
			readSessionAvailableModels: () => models,
			updateSettings: vi.fn((id: keyof typeof sessions, patch: { modelKey: string }) =>
				sessions[id].selectModel(patch.modelKey, "always"),
			),
			setSessionThinkingLevel: (id: keyof typeof sessions, level: string) => sessions[id].setThinkingLevel(level),
		};
		const service = new DesktopConversationService(
			runtime as unknown as RuntimeHost,
			undefined,
			undefined,
			undefined,
			() => new Map([["custom/vendor/chat", { capacity: 128000, source: "api" as const }]]),
		);
		return { service, runtime, sessions, resolveCredential };
	}

	it.each(["custom/vendor/chat", "custom/preset"])(
		"discards stale effort when a newer selection of %s wins",
		async (modelKey) => {
			const { service, sessions, resolveCredential } = setupReasoningSessions();
			const delayed = deferred<string>();
			resolveCredential.mockReturnValueOnce(delayed.promise);
			const stale = service.selectRemoteSessionModel("a", "custom/vendor/chat", "max");
			await service.selectRemoteSessionModel("a", modelKey, "low");
			delayed.resolve("test");
			await expect(stale).rejects.toMatchObject({ code: "SESSION_BUSY" });
			expect(service.readRemoteModelCatalog("a")).toMatchObject({
				currentModelId: modelKey,
				currentReasoningLevel: "low",
			});
			expect((await sessions.a.bind()).reasoning).toBe("low");
		},
	);

	it("publishes selectable presets and applies the effort only to the chosen session's next turn", async () => {
		const { service, runtime, sessions } = setupReasoningSessions();
		expect(service.readRemoteModelCatalog("a")).toMatchObject({
			currentReasoningLevel: "max",
			supportsReasoningSelection: true,
			models: [
				{
					id: "custom/vendor/chat",
					reasoning: true,
					reasoningLevels: ["low", "max"],
					defaultReasoningLevel: "max",
					tools: false,
					input: ["text"],
					contextWindow: 128000,
					contextWindowSource: "api",
					maxTokens: 8192,
				},
				{
					id: "custom/preset",
					reasoningLevels: ["minimal", "low", "medium", "high"],
					defaultReasoningLevel: "medium",
					contextWindow: null,
					contextWindowSource: "unknown",
				},
				{ id: "custom/plain", reasoning: false },
			],
		});
		expect(service.readRemoteModelCatalog("a").models[2]).not.toHaveProperty("tools");
		for (const [modelKey, level] of [
			["custom/plain", "low"],
			["custom/preset", "max"],
			["custom/vendor/chat", "medium"],
		]) {
			await expect(service.selectRemoteSessionModel("a", modelKey, level)).rejects.toMatchObject({
				code: "MODEL_UNAVAILABLE",
			});
		}
		expect(runtime.updateSettings).not.toHaveBeenCalled();
		await service.selectRemoteSessionModel("a", "custom/vendor/chat", "low");
		await service.selectRemoteSessionModel("a", "custom/vendor/chat");
		expect((await sessions.a.bind()).reasoning).toBe("low");
		expect(service.readRemoteModelCatalog("a").currentReasoningLevel).toBe("low");
		expect((await sessions.b.bind()).reasoning).toBe("max");
		await service.selectRemoteSessionModel("a", "custom/vendor/chat", null);
		expect((await sessions.a.bind()).reasoning).toBe("max");
		await service.selectRemoteSessionModel("a", "custom/preset", null);
		expect((await sessions.a.bind()).reasoning).toBe("medium");
		await service.selectRemoteSessionModel("a", "custom/plain", null);
		expect((await sessions.a.bind()).reasoning).toBeUndefined();
		expect(service.readRemoteModelCatalog("a").currentReasoningLevel).toBeNull();
	});

	it("keeps provider-qualified keys, publishes actual group names and excludes drawing-only models", async () => {
		const { service } = setup("567api_alpha/vendor/mixed");
		const catalog = service.readRemoteModelCatalog("s");
		expect(catalog.currentModelId).toBe("567api_alpha/vendor/mixed");
		expect(catalog.lastUserMessageId).toBe("user-1");
		expect(catalog.models).toMatchObject([
			{
				id: "567api_alpha/vendor/mixed",
				modelId: "vendor/mixed",
				providerName: "567api_alpha",
				groupName: "Team A",
			},
			{ id: "567api_beta/vendor/mixed", modelId: "vendor/mixed", providerName: "567api_beta", groupName: "Team B" },
			{ id: "custom/vision-ocr", groupName: "Custom group", input: ["text", "image"] },
		]);
		expect(JSON.stringify(catalog)).not.toContain("private-header");
		await service.selectRemoteSessionModel("s", "567api_beta/vendor/mixed");
		expect(service.readRemoteModelCatalog("s").currentModelId).toBe("567api_beta/vendor/mixed");
	});

	it.each([
		"567api_alpha/render",
		"567api_image/ordinary",
		"567api_98c123/ordinary",
		"custom/gpt-image-1",
		"custom/image-api",
	])("blocks direct selection and explicit desktop prompts for %s", async (modelKey) => {
		const { runtime, service } = setup("custom/vision-ocr");
		await expect(service.selectRemoteSessionModel("s", modelKey)).rejects.toMatchObject({
			code: "MODEL_UNAVAILABLE",
		});
		await expect(service.promptInteractiveSession("s", { text: "code", modelKey })).rejects.toMatchObject({
			code: "MODEL_UNAVAILABLE",
		});
		expect(runtime.updateSettings).not.toHaveBeenCalled();
		expect(runtime.prompt).not.toHaveBeenCalled();
	});

	it("distinguishes no selection from a filtered provider or unavailable runtime placeholder", () => {
		const { service, runtime } = setup("");
		expect(service.readRemoteModelCatalog("s")).toMatchObject({
			currentModelId: null,
			currentModelUnavailable: false,
		});
		const model = runtime.readSessionAvailableModels()[0];
		for (const provider of ["567api_98c123", "567agent-no-model"]) {
			runtime.readSessionCurrentModel = () => ({ ...model, provider });
			expect(service.readRemoteModelCatalog("s")).toMatchObject({
				currentModelId: null,
				currentModelUnavailable: true,
			});
		}
	});

	it("marks a restored selection unavailable when only the catalog knows its output type", () => {
		const { service, runtime } = setup("custom/image-api");
		const model = runtime.readSessionAvailableModels()[0];
		runtime.readSessionCurrentModel = () => ({ ...model, provider: "custom", id: "image-api" });
		expect(service.readRemoteModelCatalog("s")).toMatchObject({
			currentModelId: null,
			currentModelUnavailable: true,
		});
	});

	it("checks the active runtime metadata even when the catalog has a text model under the same key", async () => {
		const { service, runtime } = setup("custom/vision-ocr");
		const active = runtime.readSessionCurrentModel();
		if (!active) throw new Error("Expected current model");
		runtime.readSessionCurrentModel = () => ({ ...active, output: ["image"] });
		expect(service.readRemoteModelCatalog("s")).toMatchObject({
			currentModelId: null,
			currentModelUnavailable: true,
		});
		await expect(service.continueInteractiveSession("s")).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
		await expect(
			service.promptInteractiveSession("s", { text: "code", modelKey: "custom/vision-ocr" }),
		).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
		expect(runtime.prompt).not.toHaveBeenCalled();
		expect(runtime.continue).not.toHaveBeenCalled();
	});

	it("blocks an old selection before retry mutates history, then permits choosing a chat model", async () => {
		const { runtime, service } = setup("567api_alpha/render");
		const session = {
			sessionId: "s",
			cwd: "/project",
			listCwd: "/project",
			sessionPath: "session.jsonl",
			source: "interactive",
		} as const;
		const error = { code: "MODEL_UNAVAILABLE" };
		expect(service.readRemoteModelCatalog("s")).toMatchObject({
			currentModelId: null,
			currentModelUnavailable: true,
		});
		await expect(service.replaceRemoteLastUserTurn("s", "user-1")).rejects.toMatchObject(error);
		await expect(service.runTurn({ session, prompt: { text: "chat" }, timeoutMs: null })).rejects.toMatchObject(
			error,
		);
		await expect(service.promptInteractiveSession("s", { text: "code" })).rejects.toMatchObject(error);
		await expect(service.continueInteractiveSession("s")).rejects.toMatchObject(error);
		const resumeQueue = vi.fn();
		await expect(service.runInteractiveOperation("s", resumeQueue)).rejects.toMatchObject(error);
		expect(resumeQueue).not.toHaveBeenCalled();
		expect(runtime.replaceLastUserMessage).not.toHaveBeenCalled();
		expect(runtime.prompt).not.toHaveBeenCalled();
		expect(runtime.continue).not.toHaveBeenCalled();
		await service.selectRemoteSessionModel("s", "567api_alpha/vendor/mixed");
		expect(service.readRemoteModelCatalog("s")).toMatchObject({
			currentModelId: "567api_alpha/vendor/mixed",
			currentModelUnavailable: false,
		});
		await service.promptInteractiveSession("s", { text: "code" });
		expect(runtime.prompt).toHaveBeenCalledOnce();
	});
});

describe("DesktopConversationService session access", () => {
	it("keeps team runtimes out of local screen control even though they use interactive project defaults", async () => {
		managedProject.screenEnabled = true;
		const cwd = await createTemporaryRoot();
		const { config } = await resolveDesktopSessionConfig({ cwd, sessionRuntimeTools: [] }, "other", "interactive");
		expect(config.agent).toMatchObject({ sessionConfiguration: { sessionRuntimeTools: [] } });
	});
	it.each([
		["interactive", "conversation", true],
		["interactive", "project", true],
		["interactive", "batch", false],
		["debug", "conversation", false],
		["automation", "project", false],
	] as const)(
		"registers candidates for %s %s even when screen access starts off",
		async (source, scenario, allowed) => {
			const cwd = await createTemporaryRoot();
			const runtime = {
				createSession: vi.fn(async () => ({ sessionId: "local" })),
				getSessionPath: () => join(cwd, "local.jsonl"),
			};
			const service = new DesktopConversationService(runtime as unknown as RuntimeHost);
			await service.createSession({ cwd, scenario, executionMode: "full-access" }, "other", source);
			const names = allowed ? ["screen_observe", "screen_input", "screen_locate", "screen_stop"] : [];
			expect(runtime.createSession).toHaveBeenCalledWith(
				expect.objectContaining({
					agent: expect.objectContaining({
						sessionConfiguration: expect.objectContaining({
							sessionRuntimeTools: names.map((name) =>
								expect.objectContaining({ tool: expect.objectContaining({ name }) }),
							),
						}),
					}),
				}),
			);
		},
	);

	it("starts an ordinary conversation in a registered SSH project and sends the first turn", async () => {
		const root = await createTemporaryRoot();
		vi.stubEnv("AGENT567_CODING_AGENT_DIR", join(root, "agent"));
		const cwd = "ssh://host-id/home/dev/remote-project";
		managedProject.path = cwd;
		managedProject.screenEnabled = true;
		const sessionPath = join(codingAgentSessionShardPath(cwd), "remote-session.conversation.jsonl");
		const runtime = {
			createSession: vi.fn(async () => ({ sessionId: "remote-session" })),
			getSessionPath: vi.fn(() => sessionPath),
			getMessages: vi.fn(() => [{ role: "user" }]),
			readSessionCurrentModel: () => undefined,
			prompt: vi.fn(async () => ({ status: "completed" as const })),
		};
		const service = new DesktopConversationService(
			runtime as unknown as RuntimeHost,
			undefined,
			undefined,
			undefined,
			undefined,
			new ProjectCollaborationService(),
		);

		const session = await service.createSession({ cwd, executionMode: "sandbox" }, "other", "interactive");
		expect(session).toMatchObject({ cwd, listCwd: cwd, sessionPath });
		expect(runtime.createSession).toHaveBeenCalledWith(
			expect.objectContaining({
				cwd,
				executionMode: "full-access",
				agent: expect.objectContaining({
					sessionConfiguration: expect.objectContaining({ sessionRuntimeTools: [] }),
				}),
			}),
		);
		await expect(
			service.promptInteractiveSession(session.sessionId, { text: "Inspect this project" }, cwd),
		).resolves.toEqual({
			status: "completed",
		});
		expect(runtime.prompt).toHaveBeenCalledWith(
			session.sessionId,
			expect.objectContaining({ text: "Inspect this project" }),
		);
	});

	it("places managed sessions in the parent history and preserves read-only access after a safe removal", async () => {
		const root = await realpath(await createTemporaryRoot());
		vi.stubEnv("AGENT567_HOME", root);
		vi.stubEnv("AGENT567_CODING_AGENT_DIR", join(root, "agent"));
		const project = join(root, "project");
		managedProject.path = project;
		await mkdir(project);
		const git = async (cwd: string, ...args: string[]) =>
			(await promisify(execFile)("git", args, { cwd })).stdout.trim();
		await git(project, "init", "--quiet");
		await writeFile(join(project, "notes.txt"), "committed\n");
		await git(project, "add", "notes.txt");
		const tree = await git(project, "write-tree");
		const head = await git(
			project,
			"-c",
			"user.name=Fixture",
			"-c",
			"user.email=fixture@example.com",
			"commit-tree",
			tree,
			"-m",
			"Fixture",
		);
		await git(project, "update-ref", "HEAD", head);
		await writeFile(join(project, "notes.txt"), "source edits\n");

		const turn = deferred<{ status: "completed" }>();
		const sessions: { id: string; path: string; cwd: string }[] = [];
		const runtime = {
			createSession: vi.fn(
				async ({ cwd, sessionDir, sessionPath }: { cwd: string; sessionDir: string; sessionPath?: string }) => {
					const existing = sessions.find(({ path }) => path === sessionPath);
					if (existing) return { sessionId: existing.id };
					const id = `isolated-${sessions.length + 1}`;
					const path = join(sessionDir, `${id}.conversation.jsonl`);
					await mkdir(sessionDir, { recursive: true });
					await writeFile(path, `${JSON.stringify({ type: "session", cwd })}\n`);
					sessions.push({ id, path, cwd });
					return { sessionId: id };
				},
			),
			getSessionPath: vi.fn((id: string) => sessions.find((session) => session.id === id)?.path),
			getMessages: vi.fn(() => [{ role: "user" }]),
			readSessionCurrentModel: () => undefined,
			prompt: vi.fn(() => turn.promise),
			listSessions: vi.fn(async () => sessions),
			resolveSessionAccess: vi.fn(async () => ({ readHistory: true, resume: true, rename: true, delete: true })),
		};
		const service = new DesktopConversationService(runtime as unknown as RuntimeHost);
		let records: ManagedWorktreeRecord[] = [];
		let queued = false;
		const worktrees = new ManagedWorktreeService({
			read: async () => records,
			createSession: (cwd, parent) => service.createManagedWorktreeSession(cwd, parent),
			add: async (_project, record) => {
				records = [...records, record];
			},
			forget: async (_project, record) => {
				records = records.filter(({ path }) => path !== record.path);
			},
			isBusy: async () => queued,
		});
		expect(await worktrees.create(project)).toMatchObject({ ok: true });
		expect(await worktrees.create(project, head)).toMatchObject({ ok: true });
		const [first, second] = records;
		expect(first.cwd).not.toBe(second.cwd);
		expect(dirname(first.sessionPath)).toBe(codingAgentSessionShardPath(project));
		await writeFile(join(second.cwd, "notes.txt"), "second worktree only\n");
		expect(await readFile(join(first.cwd, "notes.txt"), "utf8")).toBe("committed\n");
		expect(await readFile(join(project, "notes.txt"), "utf8")).toBe("source edits\n");
		expect(await worktrees.remove(project, second.path)).toEqual({
			ok: false,
			error: { code: "worktree-dirty", changedPreview: ["notes.txt"] },
		});
		expect(await service.openSession(first.sessionPath, "full-access", "interactive")).toMatchObject({
			sessionId: first.sessionId,
			cwd: first.cwd,
			listCwd: project,
		});
		const prompt = service.promptInteractiveSession(first.sessionId, { text: "Use isolated workspace" });
		try {
			await vi.waitFor(() => expect(runtime.prompt).toHaveBeenCalledTimes(1));
			expect(await worktrees.remove(project, first.path)).toMatchObject({
				ok: false,
				error: { code: "worktree-in-use" },
			});
		} finally {
			turn.resolve({ status: "completed" });
			await prompt;
		}
		queued = true;
		expect(await worktrees.remove(project, first.path)).toMatchObject({
			ok: false,
			error: { code: "worktree-in-use" },
		});
		queued = false;
		expect(await worktrees.remove(project, first.path)).toMatchObject({ ok: true });
		const list = await service.listSessions(project);
		expect(resolveDesktopSessionOpenTarget(list.find(({ id }) => id === first.sessionId)!.access)).toBe("viewer");
		expect(resolveDesktopSessionOpenTarget(list.find(({ id }) => id === second.sessionId)!.access)).toBe(
			"interactive",
		);
		await expect(service.openSession(first.sessionPath, "full-access", "interactive")).rejects.toMatchObject({
			code: "SESSION_READ_ONLY",
		});
		await expect(service.promptInteractiveSession(first.sessionId, { text: "Stale tab" })).rejects.toThrow(
			/no longer available/,
		);
		await expect(realpath(first.cwd)).rejects.toMatchObject({ code: "ENOENT" });
		expect(await readFile(first.sessionPath, "utf8")).toContain(first.cwd.replaceAll("\\", "\\\\"));
	}, 15_000);

	it("creates a session and sends the first message with Windows sandbox fallback", async () => {
		const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
		const cwd = await createTemporaryRoot();
		const sessionPath = join(cwd, "session-1.conversation.jsonl");
		const runtime = {
			createSession: vi.fn(async () => ({ sessionId: "session-1" })),
			getSessionPath: vi.fn(() => sessionPath),
			getMessages: vi.fn(() => [{ role: "user" }]),
			subscribe: vi.fn(() => () => undefined),
			readSessionCurrentModel: () => undefined,
			prompt: vi.fn(async () => ({ status: "completed" as const })),
		} as unknown as RuntimeHost;
		const service = new DesktopConversationService(runtime);

		try {
			Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
			const session = await service.createSession({ cwd, executionMode: "sandbox" }, "other", "interactive");
			const receipt = await service.promptInteractiveSession(session.sessionId, { text: "Hello" }, session.cwd);

			expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({ executionMode: "full-access" }));
			expect(runtime.prompt).toHaveBeenCalledWith("session-1", expect.objectContaining({ text: "Hello" }));
			expect(receipt).toEqual({ status: "completed" });
		} finally {
			if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
		}
	});

	it("starts first-message auto-title when the turn is accepted without waiting for the assistant", async () => {
		const promptResult = deferred<{ status: "completed" }>();
		const autoTitleResult = deferred<string | null>();
		let sessionEventHandler: ((event: { type: "session.lifecycle"; phase: "agent_start" }) => void) | undefined;
		const unsubscribe = vi.fn();
		const runtime = {
			getMessages: vi.fn(() => []),
			getSessionPath: vi.fn(() => "C:/sessions/session-1.conversation.jsonl"),
			subscribe: vi.fn((_sessionId, handler) => {
				sessionEventHandler = handler;
				return unsubscribe;
			}),
			readSessionCurrentModel: () => undefined,
			prompt: vi.fn(() => promptResult.promise),
			invokeSessionExtension: vi.fn(() => autoTitleResult.promise),
			renameSessionById: vi.fn(async () => {}),
		} as unknown as RuntimeHost;
		const changedEvents: Array<{ cwd: string; sessionPath: string }> = [];
		const stopListening = onConversationListChanged((event) => changedEvents.push(event));
		const service = new DesktopConversationService(runtime);

		try {
			const turn = service.promptInteractiveSession(
				"session-1",
				{ text: "Explain the retry policy" },
				"C:/workspace",
			);
			expect(runtime.invokeSessionExtension).not.toHaveBeenCalled();

			sessionEventHandler?.({ type: "session.lifecycle", phase: "agent_start" });
			expect(runtime.invokeSessionExtension).toHaveBeenCalledWith(
				"session-1",
				expect.objectContaining({ extensionId: "coding-agent.session-assistance" }),
				{ userText: "Explain the retry policy", assistantText: "" },
			);

			autoTitleResult.resolve("Retry policy");
			await vi.waitFor(() => {
				expect(changedEvents).toEqual([
					{ cwd: "C:/workspace", sessionPath: "C:/sessions/session-1.conversation.jsonl" },
				]);
			});

			// The title task has completed while the agent turn is still unresolved.
			expect(unsubscribe).toHaveBeenCalledOnce();
			promptResult.resolve({ status: "completed" });
			await expect(turn).resolves.toEqual({ status: "completed" });
		} finally {
			stopListening();
		}
	});

	it("does not auto-title a session that already has messages", async () => {
		const runtime = {
			getMessages: vi.fn(() => [{ role: "user" }]),
			getSessionPath: vi.fn(() => "C:/sessions/session-1.conversation.jsonl"),
			subscribe: vi.fn(),
			readSessionCurrentModel: () => undefined,
			prompt: vi.fn(async () => ({ status: "completed" as const })),
			invokeSessionExtension: vi.fn(),
		} as unknown as RuntimeHost;
		const service = new DesktopConversationService(runtime);

		await expect(
			service.promptInteractiveSession("session-1", { text: "Second question" }, "C:/workspace"),
		).resolves.toEqual({ status: "completed" });
		expect(runtime.subscribe).not.toHaveBeenCalled();
		expect(runtime.invokeSessionExtension).not.toHaveBeenCalled();
	});

	it("adds host capabilities to listed sessions", async () => {
		const cwd = await createTemporaryRoot();
		const sessionPath = join(cwd, "session.jsonl");
		const listSessions = vi.fn(async () => [
			{
				id: "session-1",
				path: sessionPath,
				cwd,
				firstMessage: "hello",
				modifiedAt: 1,
			},
		]);
		const resolveSessionAccess = vi.fn(async () => ({
			readHistory: true,
			resume: false,
			rename: true,
			delete: true,
		}));
		const runtime = { listSessions, resolveSessionAccess } as unknown as RuntimeHost;
		const service = new DesktopConversationService(runtime);

		expect(await service.listSessions(cwd)).toEqual([
			expect.objectContaining({
				id: "session-1",
				access: {
					readHistory: true,
					resume: false,
					rename: true,
					delete: true,
				},
			}),
		]);
		expect(resolveSessionAccess).toHaveBeenCalledWith(sessionPath);
	});

	it("removes product-owned Conversations before resolving ordinary-session capabilities", async () => {
		const cwd = await createTemporaryRoot();
		const teamPath = join(cwd, "team.conversation.jsonl");
		const ordinaryPath = join(cwd, "ordinary.conversation.jsonl");
		const listSessions = vi.fn(async () => [
			{ id: "team", path: teamPath, cwd, firstMessage: "team", modifiedAt: 2 },
			{ id: "ordinary", path: ordinaryPath, cwd, firstMessage: "hello", modifiedAt: 1 },
		]);
		const resolveSessionAccess = vi.fn(async () => ({
			readHistory: true,
			resume: true,
			rename: true,
			delete: true,
		}));
		const ownership: Pick<ConversationOwnershipCatalogPort, "filterUserSessions"> = {
			async filterUserSessions<T extends { readonly path: string }>(sessions: readonly T[]): Promise<T[]> {
				return sessions.filter((session) => session.path === ordinaryPath);
			},
		};
		const runtime = { listSessions, resolveSessionAccess } as unknown as RuntimeHost;
		const ensureOwnershipReady = vi.fn(async () => undefined);
		const service = new DesktopConversationService(runtime, ownership, ensureOwnershipReady);

		await expect(service.listSessions(cwd)).resolves.toEqual([expect.objectContaining({ id: "ordinary" })]);
		expect(ensureOwnershipReady).toHaveBeenCalledOnce();
		expect(resolveSessionAccess).toHaveBeenCalledOnce();
		expect(resolveSessionAccess).toHaveBeenCalledWith(ordinaryPath);
	});

	it("rejects direct ordinary-chat opens for Team-owned Conversations", async () => {
		const root = await createTemporaryRoot();
		const sessionPath = join(root, "team.conversation.jsonl");
		await writeFile(sessionPath, "{}\n", "utf8");
		const runtime = {
			resolveSessionAccess: vi.fn(),
			createSession: vi.fn(),
		} as unknown as RuntimeHost;
		const ownership = {
			filterUserSessions: async <T extends { readonly path: string }>(sessions: readonly T[]) => [...sessions],
			getOwner: vi.fn(async () => ({
				kind: "agent-team" as const,
				teamId: "team-1",
				teamSessionId: "team-session-1",
				role: "coordination" as const,
			})),
		};
		const ensureOwnershipReady = vi.fn(async () => undefined);
		const service = new DesktopConversationService(runtime, ownership, ensureOwnershipReady);

		const error = await service.openSession(sessionPath, "sandbox", "interactive").catch((reason: unknown) => reason);

		expect(error).toMatchObject<Partial<DesktopConversationError>>({
			code: "INVALID_SESSION_PATH",
			details: { teamId: "team-1", teamSessionId: "team-session-1" },
		});
		expect(ensureOwnershipReady).toHaveBeenCalledOnce();
		expect(runtime.resolveSessionAccess).not.toHaveBeenCalled();
		expect(runtime.createSession).not.toHaveBeenCalled();
	});

	it("rejects direct ordinary-session creation from a Team-owned path", async () => {
		const root = await createTemporaryRoot();
		const sessionPath = join(root, "team.conversation.jsonl");
		const runtime = { createSession: vi.fn() } as unknown as RuntimeHost;
		const ownership = {
			filterUserSessions: async <T extends { readonly path: string }>(sessions: readonly T[]) => [...sessions],
			getOwner: vi.fn(async () => ({
				kind: "agent-team" as const,
				teamId: "team-1",
				teamSessionId: "team-session-1",
				role: "member" as const,
			})),
		};
		const ensureOwnershipReady = vi.fn(async () => undefined);
		const service = new DesktopConversationService(runtime, ownership, ensureOwnershipReady);

		const error = await service
			.createSession({ cwd: root, sessionPath }, "other", "interactive")
			.catch((reason: unknown) => reason);

		expect(error).toMatchObject<Partial<DesktopConversationError>>({
			code: "INVALID_SESSION_PATH",
			details: { teamId: "team-1", teamSessionId: "team-session-1" },
		});
		expect(ensureOwnershipReady).toHaveBeenCalledOnce();
		expect(runtime.createSession).not.toHaveBeenCalled();
	});

	it("rejects history-only sessions before handing them to the interactive backend", async () => {
		const root = await createTemporaryRoot();
		const sessionPath = join(root, "readonly.conversation.jsonl");
		await writeFile(sessionPath, "{}\n", "utf8");
		const runtime = {
			resolveSessionAccess: vi.fn(async () => ({
				readHistory: true,
				resume: false,
				rename: true,
				delete: true,
			})),
			createSession: vi.fn(),
		} as unknown as RuntimeHost;
		const service = new DesktopConversationService(runtime);

		const error = await service.openSession(sessionPath, "sandbox", "interactive").catch((reason: unknown) => reason);
		expect(error).toMatchObject<Partial<DesktopConversationError>>({ code: "SESSION_READ_ONLY" });
		expect(runtime.createSession).not.toHaveBeenCalled();
	});

	it("maps session ownership conflicts by runtime code instead of error name", async () => {
		const cwd = await createTemporaryRoot();
		const runtime = {
			createSession: vi.fn(async () => {
				throw runtimeError("SESSION_LOCKED", "this message may change", false);
			}),
		} as unknown as RuntimeHost;
		const service = new DesktopConversationService(runtime);

		const error = await service.createSession({ cwd }, "other", "interactive").catch((reason: unknown) => reason);
		expect(error).toMatchObject<Partial<DesktopConversationError>>({ code: "SESSION_LOCKED" });
	});

	it("maps concurrent turns by runtime code instead of error message", async () => {
		const runtime = {
			getState: vi.fn(() => ({ isStreaming: false })),
			getMessages: vi.fn(() => []),
			readSessionCurrentModel: () => undefined,
			prompt: vi.fn(async () => {
				throw runtimeError("SESSION_BUSY", "unrelated wording", true);
			}),
			abort: vi.fn(async () => undefined),
		} as unknown as RuntimeHost;
		const service = new DesktopConversationService(runtime);

		const error = await service
			.runTurn({
				session: {
					sessionId: "session-1",
					sessionPath: "C:/sessions/session-1.conversation.jsonl",
					cwd: "C:/workspace",
					listCwd: "C:/workspace",
					source: "interactive",
				},
				prompt: { text: "hello" },
				timeoutMs: 1_000,
			})
			.catch((reason: unknown) => reason);
		expect(error).toMatchObject<Partial<DesktopConversationError>>({ code: "SESSION_BUSY" });
	});

	it("preserves structured provider diagnostics when a turn is rejected", async () => {
		const runtime = {
			getState: vi.fn(() => ({ isStreaming: false })),
			getMessages: vi.fn(() => []),
			readSessionCurrentModel: () => undefined,
			prompt: vi.fn(async () => {
				throw runtimeError("INTERNAL_ERROR", "quota exhausted", false, "provider", {
					statusCode: 402,
					provider: "deepseek",
					modelId: "deepseek-chat",
					providerCode: "insufficient_quota",
				});
			}),
			abort: vi.fn(async () => undefined),
		} as unknown as RuntimeHost;
		const service = new DesktopConversationService(runtime);

		const error = await service
			.runTurn({
				session: {
					sessionId: "session-1",
					sessionPath: "C:/sessions/session-1.conversation.jsonl",
					cwd: "C:/workspace",
					listCwd: "C:/workspace",
					source: "interactive",
				},
				prompt: { text: "hello" },
				timeoutMs: 1_000,
			})
			.catch((reason: unknown) => reason);

		expect(error).toMatchObject({
			code: "TURN_FAILED",
			details: {
				code: "INTERNAL_ERROR",
				retryable: false,
				origin: "provider",
				details: { statusCode: 402, provider: "deepseek", modelId: "deepseek-chat" },
			},
		});
	});

	it("preserves structured failures returned as a prompt receipt", async () => {
		const runtime = {
			getState: vi.fn(() => ({ isStreaming: false })),
			getMessages: vi.fn(() => []),
			readSessionCurrentModel: () => undefined,
			prompt: vi.fn(async () => ({
				status: "failed" as const,
				turnId: "turn-1",
				error: {
					code: "AI_AUTHENTICATION_FAILED",
					message: "provider authentication failed",
					retryable: false,
					origin: "provider" as const,
					details: { provider: "openai" },
				},
			})),
			abort: vi.fn(async () => undefined),
		} as unknown as RuntimeHost;
		const service = new DesktopConversationService(runtime);

		const error = await service
			.runTurn({
				session: {
					sessionId: "session-1",
					sessionPath: "C:/sessions/session-1.jsonl",
					cwd: "C:/workspace",
					listCwd: "C:/workspace",
					source: "interactive",
				},
				prompt: { text: "hello" },
				timeoutMs: 1_000,
			})
			.catch((reason: unknown) => reason);

		expect(error).toMatchObject({
			code: "TURN_FAILED",
			details: {
				code: "AI_AUTHENTICATION_FAILED",
				retryable: false,
				origin: "provider",
				details: { provider: "openai" },
			},
		});
	});

	it("runs manual context compaction through the RuntimeHost control port", async () => {
		const compactSessionContext = vi.fn(async () => ({
			summary: "summary",
			firstKeptEntryId: "entry-2",
			tokensBefore: 91_000,
		}));
		const runtime = {
			getState: vi.fn(() => ({ contextTokens: 91_000, contextWindow: 100_000 })),
			compactSessionContext,
			abortSessionContextCompaction: vi.fn(),
		} as unknown as RuntimeHost;
		const service = new DesktopConversationService(runtime);

		const result = await service.compactSessionContext(
			{
				sessionId: "session-1",
				sessionPath: "C:/sessions/session-1.conversation.jsonl",
				cwd: "C:/workspace",
				listCwd: "C:/workspace",
				source: "debug",
			},
			"preserve decisions",
		);

		expect(result).toMatchObject({ tokensBefore: 91_000, firstKeptEntryId: "entry-2" });
		expect(compactSessionContext).toHaveBeenCalledWith("session-1", {
			customInstructions: "preserve decisions",
		});
	});
});

describe("DesktopConversationService agent binding", () => {
	function createProfile(): AgentProfile {
		return {
			id: "agent-1",
			revision: 1,
			name: "Reviewer",
			description: "reviews code",
			mentionHandle: "reviewer",
			blueprintId: "blueprint-1",
			systemPrompt: "You review code.",
			abilities: { selectionMode: "custom", skills: ["review"], mcpServers: [], plugins: [] },
			scope: { kind: "library" },
			createdAt: 0,
			updatedAt: 0,
		};
	}

	function createRuntime(sessionPath: string): RuntimeHost {
		return {
			createSession: vi.fn(async () => ({ sessionId: "session-1" })),
			getSessionPath: vi.fn(() => sessionPath),
			subscribe: vi.fn(() => () => undefined),
		} as unknown as RuntimeHost;
	}

	it("binds a new session to the selected Agent and reports it back", async () => {
		const cwd = await createTemporaryRoot();
		const sessionPath = join(cwd, "session-1.conversation.jsonl");
		const runtime = createRuntime(sessionPath);
		const service = new DesktopConversationService(runtime, undefined, undefined, async () =>
			createAgentTeamDocument([createProfile()]),
		);

		const session = await service.createSession({ cwd, agentProfileId: "agent-1" }, "other", "interactive");

		expect(session.agentProfileId).toBe("agent-1");
		expect(await readSessionAgentBinding(sessionPath)).toBe("agent-1");
	});

	it("rejects a new session whose Agent was deleted while the picker was stale", async () => {
		const cwd = await createTemporaryRoot();
		const runtime = createRuntime(join(cwd, "session-1.conversation.jsonl"));
		const service = new DesktopConversationService(runtime, undefined, undefined, async () =>
			createAgentTeamDocument([]),
		);

		const error = await service
			.createSession({ cwd, agentProfileId: "agent-1" }, "other", "interactive")
			.catch((reason: unknown) => reason);

		expect(error).toMatchObject<Partial<DesktopConversationError>>({ code: "AGENT_PROFILE_UNAVAILABLE" });
		expect(runtime.createSession).not.toHaveBeenCalled();
	});

	it("reopens a session bound to a deleted Agent as a plain conversation instead of failing", async () => {
		const cwd = await createTemporaryRoot();
		const sessionPath = join(cwd, "session-1.conversation.jsonl");
		await writeFile(sessionPath, "{}\n", "utf8");
		await recordSessionAgentBinding(sessionPath, "agent-1");
		const runtime = createRuntime(sessionPath);
		const service = new DesktopConversationService(runtime, undefined, undefined, async () =>
			createAgentTeamDocument([]),
		);

		// 绑定过已删 Agent 的历史会话若在这里报错，用户连聊天记录都读不回来。
		const session = await service.createSession({ cwd, sessionPath }, "other", "interactive");

		expect(session.agentProfileId).toBeUndefined();
		expect(runtime.createSession).toHaveBeenCalledOnce();
	});
});

async function createTemporaryRoot(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "vetta-desktop-session-access-"));
	temporaryRoots.push(root);
	return root;
}

it("projects tool-only history with results beyond the dialogue page and public thinking", () => {
	const message = {
		role: "assistant",
		timestamp: 10,
		content: [
			{ type: "thinking", thinking: "公开摘要", thinkingSignature: "opaque" },
			{ type: "toolCall", id: "call", name: "read_file", arguments: { path: "a" } },
		],
	};
	const runtime = {
		getMessages: () => [
			message,
			{ role: "toolResult", toolCallId: "other", content: [{ type: "text", text: "wrong" }] },
			{ role: "toolResult", toolCallId: "call", isError: true, content: [{ type: "text", text: "missing" }] },
		],
		getDialogueMessagePage: () => [{ index: 0, message }],
	} as unknown as RuntimeHost;
	const service = new DesktopConversationService(runtime);
	expect(service.readRemoteSessionHistory("s", 0, 1)).toEqual([
		{
			id: "10-0",
			role: "assistant",
			text: "",
			timestamp: 10,
			thinking: "公开摘要",
			tools: [
				{ toolCallId: "call", toolName: "read_file", args: '{"path":"a"}', result: "missing", phase: "failed" },
			],
		},
	]);
});

it("bounds tool history and isolates repeated IDs across user turns at raw message indices", () => {
	const assistant = {
		role: "assistant",
		timestamp: 20,
		content: Array.from({ length: 65 }, (_, i) => ({ type: "toolCall", id: String(i), name: "read", arguments: {} })),
	};
	const messages = [
		{ role: "user", content: "earlier" },
		{ role: "toolResult", toolCallId: "0", content: [{ type: "text", text: "old" }] },
		assistant,
		{ role: "toolResult", toolCallId: "1", isError: false, content: [{ type: "text", text: "current" }] },
		{ role: "user", content: "next" },
		{ role: "toolResult", toolCallId: "0", content: [{ type: "text", text: "wrong turn" }] },
	];
	const runtime = {
		getMessages: () => messages,
		getDialogueMessagePage: () => [{ index: 2, message: assistant }],
	} as unknown as RuntimeHost;
	const [row] = new DesktopConversationService(runtime).readRemoteSessionHistory("s", 1, 1);
	expect(row.id).toBe("20-2");
	expect(row.truncated).toBe(true);
	expect(row.tools).toHaveLength(64);
	expect(row.tools?.[0]).not.toHaveProperty("result");
	expect(row.tools?.[1]).toMatchObject({ result: "current", phase: "completed" });
});
