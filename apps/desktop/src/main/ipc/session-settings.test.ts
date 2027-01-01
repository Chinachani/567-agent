import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { beforeEach, expect, it, vi } from "vitest";
import { sessionWindowTargets } from "../session-window-target.js";
import { registerSessionIpc } from "./session.js";

const { handle, updateSettings, fullHistory, snapshot, abort, watch, close, extension } = vi.hoisted(() => ({
	watch: vi.fn(),
	close: vi.fn(),
	extension: vi.fn(async (): Promise<unknown[]> => []),
	handle: vi.fn(),
	updateSettings: vi.fn(),
	fullHistory: vi.fn(() => ["bound"]),
	snapshot: vi.fn(() => ({ history: [] })),
	abort: vi.fn(),
}));
vi.mock("node:fs", async (load) => ({ ...(await load<typeof import("node:fs")>()), watch }));
vi.mock("electron", () => ({
	ipcMain: { handle, removeHandler: vi.fn() },
	app: {},
	BrowserWindow: {},
	dialog: {},
	safeStorage: undefined,
}));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));
vi.mock("./session-workbench.js", () => ({ registerSessionWorkbenchIpc: () => vi.fn() }));
vi.mock("../agent-teams/team-session-service.js", () => ({
	agentTeamSessionService: { onRunningChanged: () => vi.fn() },
}));
vi.mock("../project-collaboration/service.js", () => ({
	getProjectCollaborationService: () => ({ onChanged: () => vi.fn(), stopSession: vi.fn() }),
}));
vi.mock("../plugins/plugin-runtime-service.js", () => ({
	getDesktopCodingAgentPluginRuntimeSource: () => ({
		setToolInvoker: vi.fn(),
		setContinuationInvoker: vi.fn(),
		setSystemPromptInvoker: vi.fn(),
	}),
}));
vi.mock("../models/model-settings-service.js", () => ({ readModelsConfigSync: () => ({ providers: {} }) }));
vi.mock("../runtime.js", () => ({
	getSharedRuntime: () => ({
		onRunningChanged: () => vi.fn(),
		getSessionPath: (id: string) => `/${id}`,
		getRunningSessionPaths: () => ["/a", "/b"],
		hasSessionExtension: () => false,
		getFullHistory: fullHistory,
		readSessionHistoryFromFile: snapshot,
		abort,
		getState: () => ({ activeToolNames: ["read"] }),
		subscribe: () => vi.fn(),
		invokeSessionExtension: extension,
		readSessionCurrentModel: () => ({ provider: "custom", id: "gpt-image-1" }),
		readSessionAvailableModels: () => [
			{ provider: "custom", id: "render", output: ["image"] },
			{ provider: "custom", id: "vendor/mixed", output: ["image", "text"] },
		],
		updateSettings,
	}),
}));

beforeEach(() => vi.clearAllMocks());

it("rejects image-only model patches before applying settings and lets an old session switch to chat", async () => {
	const main = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
	const event = { sender: main, senderFrame: main.mainFrame };
	const dispose = registerSessionIpc(main as unknown as WebContents);
	try {
		const update = handle.mock.calls.find(([channel]) => channel === "vetta:session:update-settings")?.[1];
		for (const modelKey of ["custom/render", "567api_image/chat", "custom/gpt-image-1"]) {
			await expect(update(event, "s", { modelKey, thinkingLevel: "low" })).rejects.toMatchObject({
				code: "MODEL_UNAVAILABLE",
			});
		}
		for (const modelKey of [null, 123, "  "])
			await expect(update(event, "s", { modelKey })).rejects.toThrow("modelKey");
		expect(updateSettings).not.toHaveBeenCalled();
		await update(event, "s", { thinkingLevel: "low" });
		await update(event, "s", { modelKey: "custom/vendor/mixed" });
		expect(updateSettings.mock.calls).toEqual([
			["s", { thinkingLevel: "low" }],
			["s", { modelKey: "custom/vendor/mixed" }],
		]);
	} finally {
		dispose();
	}
});

it("routes snapshots to the window owning the subscription and drops listeners on reload", async () => {
	const main = Object.assign(new EventEmitter(), { mainFrame: {}, send: vi.fn(), isDestroyed: () => false });
	const child = Object.assign(new EventEmitter(), { mainFrame: {}, send: vi.fn(), isDestroyed: () => false });
	sessionWindowTargets.set(child as unknown as WebContents, {
		cwd: "/project",
		sessionPath: "/a",
		mode: "interactive",
		runtimeId: "a",
	});
	const dispose = registerSessionIpc(main as unknown as WebContents);
	try {
		const handler = (name: string) =>
			[...handle.mock.calls].reverse().find(([channel]) => channel === `vetta:session:${name}`)?.[1];
		const owner = { sender: child, senderFrame: child.mainFrame };
		await expect(handler("create")(owner, { cwd: "/project", sessionPath: "/b" })).rejects.toThrow("scope mismatch");
		await expect(handler("subscribe")(owner, "b")).rejects.toThrow("scope mismatch");
		const { subscriptionId } = await handler("subscribe")(owner, "a");
		expect(child.send).toHaveBeenCalledWith(
			"vetta:session:event",
			subscriptionId,
			expect.objectContaining({ activeToolNames: ["read"] }),
		);
		expect(main.send).not.toHaveBeenCalled();
		await handler("unsubscribe")({ sender: main, senderFrame: main.mainFrame }, subscriptionId);
		expect(child.listenerCount("destroyed")).toBe(1);
		child.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
		expect(child.listenerCount("destroyed")).toBe(0);
	} finally {
		dispose();
	}
});

it("gates every registered session channel before dispatch and limits viewer reads to its bound file", async () => {
	const main = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
	const viewer = { mainFrame: {}, isDestroyed: () => false } as unknown as WebContents;
	sessionWindowTargets.set(viewer, { cwd: "/repo", sessionPath: "/a", mode: "viewer" });
	const caller = { sender: viewer, senderFrame: viewer.mainFrame };
	const start = handle.mock.calls.length;
	const dispose = registerSessionIpc(main as unknown as WebContents);
	try {
		const channels = new Map(handle.mock.calls.slice(start).map(([name, fn]) => [name, fn]));
		const invoke = (name: string, ...args: unknown[]) => channels.get(`vetta:session:${name}`)(caller, ...args);
		for (const [name, fn] of channels) {
			if (
				[
					"vetta:session:viewer-open",
					"vetta:session:viewer-subscribe",
					"vetta:session:viewer-unsubscribe",
				].includes(name)
			)
				continue;
			await expect(fn(caller, "b", "task"), name).rejects.toThrow("Read-only session window");
		}
		for (const name of [
			"get-state",
			"get-full-history",
			"abort",
			"background-tasks-kill",
			"prompt",
			"update-settings",
		]) {
			await expect(invoke(name, "a")).rejects.toThrow("Read-only");
		}
		await expect(invoke("viewer-open", "/b")).rejects.toThrow("scope mismatch");
		await expect(invoke("viewer-subscribe", "/b")).rejects.toThrow("scope mismatch");
		await expect(channels.get("vetta:session:viewer-open")({ ...caller, senderFrame: {} }, "/a")).rejects.toThrow(
			"Untrusted",
		);
		expect(fullHistory).not.toHaveBeenCalled();
		expect(abort).not.toHaveBeenCalled();
		expect(extension).not.toHaveBeenCalled();
		expect(snapshot).not.toHaveBeenCalled();
		await expect(invoke("viewer-open", "/a")).resolves.toEqual({ history: [] });
		expect(snapshot).toHaveBeenCalledOnce();
		sessionWindowTargets.delete(viewer);
		await expect(invoke("viewer-open", "/a")).rejects.toThrow("Unknown session window");
	} finally {
		dispose();
	}
});

it("limits interactive history, running state and task actions to the resumed runtime while the main window retains access", async () => {
	const main = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
	const child = { mainFrame: {}, isDestroyed: () => false } as unknown as WebContents;
	const scope = { cwd: "/repo", sessionPath: "/a", mode: "interactive" as const, runtimeId: "a" };
	sessionWindowTargets.set(child, scope);
	const dispose = registerSessionIpc(main as unknown as WebContents);
	try {
		const handler = (name: string) =>
			[...handle.mock.calls].reverse().find(([key]) => key === `vetta:session:${name}`)?.[1];
		const caller = { sender: child, senderFrame: child.mainFrame };
		for (const name of [
			"get-full-history",
			"get-state",
			"get-messages",
			"abort",
			"prompt",
			"background-tasks-kill",
			"subscribe",
			"update-settings",
		]) {
			await expect(handler(name)(caller, "b")).rejects.toThrow("scope mismatch");
		}
		await expect(handler("delete")(caller, "/a")).rejects.toThrow("scope mismatch");
		await expect(handler("list-running")(caller)).resolves.toEqual(["/a"]);
		await expect(handler("get-full-history")(caller, "a")).resolves.toEqual(["bound"]);
		scope.sessionPath = "/changed";
		await expect(handler("get-full-history")(caller, "a")).rejects.toThrow("scope mismatch");
		await expect(handler("get-full-history")({ sender: main, senderFrame: main.mainFrame }, "b")).resolves.toEqual([
			"bound",
		]);
		await expect(handler("get-full-history")({ sender: main, senderFrame: {} }, "b")).rejects.toThrow("Untrusted");
		const owner = { sender: main, senderFrame: main.mainFrame };
		await handler("abort")(owner, "b");
		expect(abort).toHaveBeenCalledExactlyOnceWith("b");
		await handler("background-tasks-kill")(owner, "b", "task");
		expect(extension).toHaveBeenCalledExactlyOnceWith("b", expect.anything(), { taskId: "task" });
	} finally {
		dispose();
	}
});

it("only lets the subscribing viewer release its watcher and never reads on a delayed event after revocation", async () => {
	const main = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
	const viewer = Object.assign(new EventEmitter(), { mainFrame: {}, send: vi.fn(), isDestroyed: () => false });
	sessionWindowTargets.set(viewer as unknown as WebContents, { cwd: "/repo", sessionPath: "/a", mode: "viewer" });
	const caller = { sender: viewer, senderFrame: viewer.mainFrame };
	const dispose = registerSessionIpc(main as unknown as WebContents);
	const handlers = new Map(handle.mock.calls.map(([name, fn]) => [name, fn]));
	vi.useFakeTimers();
	try {
		watch.mockReturnValue({ close });
		const { subscriptionId } = await handlers.get("vetta:session:viewer-subscribe")(caller, "/a");
		await handlers.get("vetta:session:viewer-unsubscribe")(
			{ sender: main, senderFrame: main.mainFrame },
			subscriptionId,
		);
		expect(close).not.toHaveBeenCalled();
		watch.mock.calls[0][2]();
		sessionWindowTargets.delete(viewer as unknown as WebContents);
		vi.advanceTimersByTime(100);
		expect(snapshot).not.toHaveBeenCalled();
		expect(viewer.send).not.toHaveBeenCalled();
		expect(close).toHaveBeenCalledOnce();
	} finally {
		vi.useRealTimers();
		dispose();
	}
});

it("drops pending runtime snapshots after a renderer reload", async () => {
	const main = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
	const child = Object.assign(new EventEmitter(), { mainFrame: {}, send: vi.fn(), isDestroyed: () => false });
	sessionWindowTargets.set(child as unknown as WebContents, {
		cwd: "/repo",
		sessionPath: "/a",
		mode: "interactive",
		runtimeId: "a",
	});
	const dispose = registerSessionIpc(main as unknown as WebContents);
	try {
		const subscribe = handle.mock.calls.find(([name]) => name === "vetta:session:subscribe")?.[1];
		extension.mockResolvedValueOnce(["task"]);
		const pending = subscribe({ sender: child, senderFrame: child.mainFrame }, "a");
		child.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
		await pending;
		expect(child.send).not.toHaveBeenCalled();
	} finally {
		dispose();
	}
});
