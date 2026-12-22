import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initializeMainMessages } from "../i18n/messages.js";
import { ProjectCollaborationService } from "./service.js";

const fake = vi.hoisted(() => ({
	cwd: "",
	enabled: true,
	projectHostId: null as string | null,
	nativeListFails: false,
	run: vi.fn(async () => ({ status: "completed", text: "reviewed", updatedAt: 1 })),
	catalog: vi.fn(),
	status: vi.fn<() => Promise<{ status: string; text?: string } | null>>(async () => null),
}));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../config/desktop-config-store.js", () => ({
	readDesktopConfig: async () => ({ projects: [{ path: fake.cwd }] }),
}));
vi.mock("../runtime.js", () => ({
	getSharedRuntime: () => ({
		getSessionPath: () => join(fake.cwd, "native.jsonl"),
		getState: () => ({ isStreaming: false }),
		getQueueState: () => ({ entries: [] }),
		resolveSessionAccess: async () => ({ readHistory: true, resume: true }),
		subscribe: () => () => {},
	}),
}));
vi.mock("../conversations/desktop-conversation-service.js", () => ({
	getDesktopConversationService: () => ({
		listSessions: async () => {
			if (fake.nativeListFails) throw new Error("native catalog unavailable");
			return [
				{
					id: "native",
					path: join(fake.cwd, "native.jsonl"),
					cwd: fake.cwd,
					name: "Coordinator",
					firstMessage: "",
					modifiedAt: 1,
					access: { resume: true },
				},
			];
		},
		runTurn: async () => ({ assistantText: "Integrated" }),
	}),
}));
vi.mock("../agent-bridge/desktop-agent-bridge-instance.js", () => ({
	getDesktopAgentBridge: () => ({
		sources: async () => ({
			projects: [{ path: fake.cwd, hostId: fake.projectHostId }],
			clients: fake.enabled
				? [
						{ id: "codex", label: "Codex" },
						{ id: "opencode", label: "OpenCode" },
					]
				: [],
			hosts: [],
			historyClients: [],
		}),
		catalog: fake.catalog,
		saved: async () => [],
		history: async () => ({ messages: [{ role: "assistant", text: "History", at: 10 }] }),
		status: fake.status,
		runCollaboration: fake.run,
	}),
}));
beforeAll(() => initializeMainMessages("en"));
afterEach(async () => {
	if (fake.cwd) await rm(fake.cwd, { recursive: true, force: true });
	vi.unstubAllEnvs();
	fake.run.mockClear();
	fake.catalog.mockReset();
	fake.status.mockReset();
	fake.enabled = true;
	fake.projectHostId = null;
	fake.nativeListFails = false;
});

it("discovers external members, persists stable identities, dispatches and returns the result to the coordinator", async () => {
	fake.cwd = await mkdtemp(join(tmpdir(), "567-collaboration-"));
	vi.stubEnv("AGENT567_HOME", fake.cwd);
	fake.catalog.mockImplementation(async (scope) => {
		if (scope.client === "opencode") throw new Error("offline");
		return {
			sessions: [
				{
					targetId: "target",
					displayId: "native-codex",
					selectionId: "selection",
					title: "Review",
					sendable: true,
				},
			],
		};
	});
	const service = new ProjectCollaborationService();
	await service.registerSession({
		sessionId: "native",
		sessionPath: join(fake.cwd, "native.jsonl"),
		cwd: fake.cwd,
		listCwd: fake.cwd,
		source: "interactive",
	});
	const first = await service.read(fake.cwd);
	expect(first.candidates.map((entry) => entry.sessionId)).toEqual(["native", "external:target"]);
	expect(first.discoveryErrors).toEqual(["OpenCode"]);
	await service.read(fake.cwd);
	expect(fake.catalog).toHaveBeenCalledTimes(4);
	const configured = await service.update(fake.cwd, {
		revision: first.config.revision,
		enabled: true,
		coordinatorSessionId: "native",
		members: [
			{ sessionId: "native", responsibility: "Integrate", access: "write" },
			{ sessionId: "external:target", responsibility: "Review implementation", access: "read" },
		],
	});
	expect((await new ProjectCollaborationService().read(fake.cwd)).config.members).toEqual(configured.config.members);
	await expect(
		service.update(fake.cwd, { revision: configured.config.revision, coordinatorSessionId: "external:target" }),
	).rejects.toThrow(/coordinate/);
	const admitted = await service.dispatch("native", "turn", {
		target: "external:target",
		objective: "Review the implementation",
		requestId: "one",
	});
	await vi.waitFor(async () =>
		expect((await service.read(fake.cwd)).tasks.find((task) => task.id === admitted.id)?.status).toBe("completed"),
	);
	expect(fake.run).toHaveBeenCalledWith(
		expect.objectContaining({
			requestId: admitted.id,
			targetId: "target",
			prompt: expect.stringContaining("Review the implementation"),
		}),
		"read",
		expect.any(AbortSignal),
	);
	expect(fake.run.mock.calls).toHaveLength(1);
	await expect(service.history("native", "external:target")).resolves.toMatchObject({
		entries: [{ text: "History" }],
	});
	fake.run.mockResolvedValueOnce({ status: "unconfirmed", text: "partial", updatedAt: 2 });
	const interrupted = await service.dispatch("native", "turn2", {
		target: "external:target",
		objective: "Another review",
		requestId: "recovery",
	});
	await vi.waitFor(async () =>
		expect((await service.read(fake.cwd)).tasks.find((task) => task.id === interrupted.id)?.status).toBe("attention"),
	);
	fake.status.mockResolvedValueOnce({ status: "unconfirmed" });
	await expect(service.control(fake.cwd, { action: "continue", taskId: interrupted.id })).rejects.toThrow();
	expect(fake.run).toHaveBeenCalledTimes(2);
	fake.status.mockResolvedValueOnce({ status: "completed", text: "Recovered result" });
	await service.control(fake.cwd, { action: "continue", taskId: interrupted.id });
	expect((await service.read(fake.cwd)).tasks.find((task) => task.id === interrupted.id)).toMatchObject({
		status: "completed",
		result: "Recovered result",
	});
	expect(fake.run).toHaveBeenCalledTimes(2);
	fake.enabled = false;
	await expect(
		service.dispatch("native", "next", { target: "external:target", objective: "Again", requestId: "two" }),
	).rejects.toThrow(/not found|read-only/i);
	await vi.waitFor(async () =>
		expect(
			(await service.read(fake.cwd)).tasks.some((task) => task.status === "running" || task.status === "queued"),
		).toBe(false),
	);
	await service.unregisterSession("native");
});

it("keeps external sessions visible when the native collaboration catalog fails", async () => {
	fake.cwd = await mkdtemp(join(tmpdir(), "567-collaboration-native-failure-"));
	vi.stubEnv("AGENT567_HOME", fake.cwd);
	fake.nativeListFails = true;
	fake.catalog.mockResolvedValue({
		sessions: [
			{
				targetId: "external-target",
				displayId: "external-session",
				selectionId: "external-selection",
				title: "External review",
				sendable: true,
			},
		],
	});

	const snapshot = await new ProjectCollaborationService().read(fake.cwd);
	expect(snapshot.candidates.map((candidate) => candidate.sessionId)).toEqual(["external:external-target"]);
	expect(snapshot.discoveryErrors).toEqual(["native catalog unavailable"]);
});

it("invalidates the discovery cache when an external client is enabled or disabled", async () => {
	fake.cwd = await mkdtemp(join(tmpdir(), "567-collaboration-source-change-"));
	vi.stubEnv("AGENT567_HOME", fake.cwd);
	fake.catalog.mockResolvedValue({
		sessions: [
			{
				targetId: "external-target",
				displayId: "external-session",
				selectionId: "external-selection",
				sendable: true,
			},
		],
	});
	const service = new ProjectCollaborationService();
	const initial = await service.read(fake.cwd);
	expect(initial.candidates.map((candidate) => candidate.sessionId)).toContain("external:external-target");
	const catalogCallsBeforeDisable = fake.catalog.mock.calls.length;
	fake.enabled = false;
	const disabled = await service.read(fake.cwd);
	expect(disabled.candidates.map((candidate) => candidate.sessionId)).not.toContain("external:external-target");
	const disabledAgain = await service.read(fake.cwd);
	expect(disabledAgain.candidates.map((candidate) => candidate.sessionId)).not.toContain("external:external-target");
	expect(fake.catalog).toHaveBeenCalledTimes(catalogCallsBeforeDisable);
});

it("invalidates the discovery cache when a project changes host", async () => {
	fake.cwd = await mkdtemp(join(tmpdir(), "567-collaboration-project-host-change-"));
	vi.stubEnv("AGENT567_HOME", fake.cwd);
	fake.catalog.mockResolvedValue({
		sessions: [
			{
				targetId: "external-target",
				displayId: "external-session",
				selectionId: "external-selection",
				sendable: true,
			},
		],
	});

	const service = new ProjectCollaborationService();
	const initial = await service.read(fake.cwd);
	expect(initial.candidates.map((candidate) => candidate.sessionId)).toContain("external:external-target");

	fake.projectHostId = "ssh-host";
	const switched = await service.read(fake.cwd);
	expect(switched.candidates.map((candidate) => candidate.sessionId)).not.toContain("external:external-target");
	expect(switched.discoveryErrors?.join(" ")).toMatch(/host|项目|目录/i);
});
