import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initializeMainMessages } from "../i18n/messages.js";
import { ProjectCollaborationService } from "./service.js";
import { createCollaborationStore } from "./store.js";

const fake = vi.hoisted(() => ({
	cwd: "",
	enabled: true,
	projectHostId: null as string | null,
	nativeListFails: false,
	busy: false,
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
		getState: () => ({ isStreaming: fake.busy }),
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
	fake.busy = false;
});

async function collaborationFixture() {
	fake.cwd = await mkdtemp(join(tmpdir(), "567-collaboration-controls-"));
	vi.stubEnv("AGENT567_HOME", fake.cwd);
	fake.catalog.mockImplementation(async (scope) => ({
		sessions:
			scope.client === "codex"
				? [
						{
							targetId: "target",
							selectionId: "selection",
							displayId: "review",
							title: "Review",
							sendable: true,
						},
					]
				: [],
	}));
	const service = new ProjectCollaborationService();
	await service.registerSession({
		sessionId: "native",
		sessionPath: join(fake.cwd, "native.jsonl"),
		cwd: fake.cwd,
		listCwd: fake.cwd,
		source: "interactive",
	});
	await service.update(fake.cwd, {
		revision: 0,
		enabled: true,
		members: [
			{ sessionId: "native", responsibility: "Coordinate", access: "write" },
			{ sessionId: "external:target", responsibility: "Review", access: "read" },
		],
	});
	const dispatch = (requestId: string, turn = "work") =>
		service.dispatch("native", turn, {
			target: "external:target",
			objective: requestId,
			requestId,
		});
	return { service, dispatch, store: createCollaborationStore(fake.cwd) };
}

async function waitForCoordinator(service: ProjectCollaborationService, taskId: string) {
	// The external result is stored before the coordinator receives its own turn.
	await vi.waitFor(async () => {
		const { tasks } = await service.read(fake.cwd);
		expect(tasks.find((task) => task.id === taskId)).toMatchObject({ status: "completed", result: "reviewed" });
		expect(tasks.find((task) => task.kind === "result" && task.parentId === taskId)).toMatchObject({
			targetSessionId: "native",
			status: "completed",
			result: "Integrated",
		});
		expect(service.isSessionEngaged("native")).toBe(false);
	});
}

it("skips only unstarted work, finishes a run with its saved result and never resends it after restart", async () => {
	const { service, dispatch } = await collaborationFixture();
	const first = await dispatch("review");
	await waitForCoordinator(service, first.id);
	fake.busy = true;
	const skip = await dispatch("optional");
	const last = await dispatch("more");
	const other = await dispatch("independent", "other");
	await expect(service.control(fake.cwd, { action: "skip", taskId: skip.id })).rejects.toThrow();
	await expect(service.control(fake.cwd, { action: "skip", taskId: first.id }, "desktop")).rejects.toThrow();
	await service.control(fake.cwd, { action: "skip", taskId: skip.id }, "desktop");
	expect((await dispatch("optional")).status).toBe("cancelled");
	await expect(service.control(fake.cwd, { action: "continue", taskId: skip.id })).rejects.toThrow();
	await expect(service.control(fake.cwd, { action: "finish" }, "desktop")).rejects.toThrow();
	await expect(service.control(fake.cwd, { action: "finish", taskId: other.id }, "desktop")).rejects.toThrow();
	const ended = await service.control(fake.cwd, { action: "finish", taskId: last.id }, "desktop");
	expect(ended.tasks.find((task) => task.id === first.id)).toMatchObject({ status: "completed", result: "reviewed" });
	expect(ended.tasks.find((task) => task.id === skip.id)).toMatchObject({ status: "cancelled", endReason: "skip" });
	expect(ended.tasks.find((task) => task.id === last.id)).toMatchObject({ status: "cancelled", endReason: "finish" });
	expect(ended.tasks.find((task) => task.id === other.id)?.status).toBe("queued");
	await expect(dispatch("late")).rejects.toThrow();
	await service.unregisterSession("native");
	const reopened = new ProjectCollaborationService();
	const recovered = await reopened.read(fake.cwd);
	expect(recovered.config.paused).toBe(true);
	expect(recovered.tasks.find((task) => task.id === first.id)).toMatchObject({
		status: "completed",
		result: "reviewed",
	});
	expect(recovered.tasks.find((task) => task.id === other.id)?.status).toBe("interrupted");
	fake.busy = false;
	await reopened.control(fake.cwd, { action: "resume" });
	await expect(reopened.control(fake.cwd, { action: "continue", taskId: last.id })).rejects.toThrow();
	expect(fake.run).toHaveBeenCalledTimes(1);
});

it("persists the entire waiting chain in the desktop skip response without waking a model", async () => {
	const { service, dispatch, store } = await collaborationFixture();
	fake.busy = true;
	const leaf = await dispatch("leaf");
	await store.update((current) => ({
		...current,
		tasks: [
			{ ...leaf, id: "root", requestKey: "root", status: "waiting", result: "draft" },
			{ ...leaf, id: "middle", requestKey: "middle", status: "waiting", parentId: "root" },
			{ ...leaf, parentId: "middle" },
		],
	}));
	await service.refreshStoredProject(fake.cwd);
	const skipped = await service.control(fake.cwd, { action: "skip", taskId: leaf.id }, "desktop");
	expect(skipped.tasks).toMatchObject([
		{ status: "interrupted", result: "draft" },
		{ status: "interrupted" },
		{ status: "cancelled", endReason: "skip" },
	]);
	expect((await store.read()).tasks).toEqual(skipped.tasks);
	expect(fake.run).not.toHaveBeenCalled();
	await service.unregisterSession("native");
});

it("stops a single run, rejects late dispatch from the same turn and allows explicit continuation", async () => {
	const { service, dispatch } = await collaborationFixture();
	fake.busy = true;
	const first = await dispatch("first");
	await dispatch("second");
	await dispatch("separate", "another turn");
	const stopped = await service.control(fake.cwd, { action: "stop", taskId: first.rootId }, "desktop");
	expect(stopped.config.paused).toBe(false);
	expect(stopped.tasks.map((task) => task.status)).toEqual(["cancelled", "cancelled", "queued"]);
	await expect(dispatch("late")).rejects.toThrow();
	const resumed = await service.control(fake.cwd, { action: "continue", taskId: first.id }, "desktop");
	expect(resumed.tasks.map((task) => task.status)).toEqual(["queued", "cancelled", "queued"]);
	expect(resumed.tasks[0].endReason).toBeUndefined();
	expect(fake.run).not.toHaveBeenCalled();
	await service.unregisterSession("native");
});

it("stores stop intent before abort, waits for exit and suppresses late results across restart", async () => {
	const { service, dispatch, store } = await collaborationFixture();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	fake.run.mockImplementationOnce(async () => {
		await gate;
		return { status: "completed", text: "late", updatedAt: 2 };
	});
	const task = await dispatch("slow");
	await vi.waitFor(() => expect(fake.run).toHaveBeenCalledOnce());
	const signal = (fake.run.mock.calls[0] as unknown as [unknown, unknown, AbortSignal])[2];
	let settled = false;
	const stopping = service.control(fake.cwd, { action: "stop", taskId: task.id }).then(() => {
		settled = true;
	});
	try {
		await vi.waitFor(() => expect(signal.aborted).toBe(true));
		expect(settled).toBe(false);
		expect((await store.read()).tasks[0]).toMatchObject({ status: "running", endReason: "stop" });
		const recovered = await new ProjectCollaborationService().read(fake.cwd);
		expect(recovered.tasks[0]).toMatchObject({ status: "cancelled", endReason: "stop" });
	} finally {
		release();
		await stopping;
	}
	expect((await store.read()).tasks).toMatchObject([{ status: "cancelled" }]);
	await service.unregisterSession("native");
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
	await waitForCoordinator(service, admitted.id);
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
	expect((await service.read(fake.cwd)).tasks.filter((task) => task.rootId === interrupted.rootId)).toHaveLength(1);
	fake.status.mockResolvedValueOnce(null);
	await expect(service.control(fake.cwd, { action: "continue", taskId: interrupted.id })).rejects.toThrow();
	fake.status.mockResolvedValueOnce({ status: "unconfirmed" });
	await expect(service.control(fake.cwd, { action: "continue", taskId: interrupted.id })).rejects.toThrow();
	expect(fake.run).toHaveBeenCalledTimes(2);
	fake.status.mockResolvedValueOnce({ status: "completed", text: "Recovered result" });
	await service.control(fake.cwd, { action: "continue", taskId: interrupted.id });
	expect((await service.read(fake.cwd)).tasks.find((task) => task.id === interrupted.id)).toMatchObject({
		status: "completed",
		result: "Recovered result",
	});
	expect((await service.read(fake.cwd)).tasks.find((task) => task.id === interrupted.id)?.error).toBeUndefined();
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
