import { EventEmitter } from "node:events";
import type { IpcRenderer, WebContents, WebUtils } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { createSystemApi } from "../../preload/apis/system.js";
import { SESSION_WORKBENCH_CHANNELS } from "../../shared/session-workbench-ipc.js";
import { sessionWindowTarget } from "../session-window-target.js";
import { registerSessionWindowIpc } from "./session-window.js";
import { registerSessionWorkbenchIpc } from "./session-workbench.js";

const { handlers, create, history } = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	create: vi.fn(),
	history: vi.fn(),
}));
vi.mock("electron", () => ({
	ipcMain: { handle: handlers.set.bind(handlers), removeHandler: handlers.delete.bind(handlers) },
}));
vi.mock("../conversations/desktop-conversation-service.js", () => ({
	getDesktopConversationService: () => ({ readSessionWorkbench: (id: string) => ({ id }) }),
}));
vi.mock("../window-manager.js", () => ({ createSessionWindow: create }));
vi.mock("../conversations/conversation-ownership-guard.js", () => ({
	assertOrdinaryConversationPath: async (path: string) => path,
}));
vi.mock("../conversations/session-query-service.js", () => ({ listSessionHistory: history }));
vi.mock("../conversations/session-paths.js", () => ({ samePath: (a: string, b: string) => a === b }));

function renderer() {
	return Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
}
function api(sender: ReturnType<typeof renderer>, senderFrame = sender.mainFrame) {
	const ipc = {
		invoke: async (channel: string, ...args: unknown[]) => handlers.get(channel)?.({ sender, senderFrame }, ...args),
	};
	return createSystemApi(ipc as unknown as IpcRenderer, {} as WebUtils).window;
}

afterEach(() => vi.clearAllMocks());

it("opens a verified session through preload once and only gives its target to the owning window", async () => {
	const main = renderer();
	const child = renderer();
	const win = Object.assign(new EventEmitter(), {
		webContents: child,
		show: vi.fn(),
		focus: vi.fn(),
		restore: vi.fn(),
		isMinimized: () => true,
		isDestroyed: () => false,
	});
	create.mockReturnValue({ window: win, load: async () => {} });
	history.mockResolvedValue([{ path: "/a", access: { readHistory: true, resume: false } }]);
	const dispose = registerSessionWindowIpc(main as unknown as WebContents);
	const disposeWorkbench = registerSessionWorkbenchIpc(main as unknown as WebContents, (id) => `/${id}`);
	const workbench = (id: string, frame = child.mainFrame) =>
		handlers.get(SESSION_WORKBENCH_CHANNELS.WORKBENCH)?.({ sender: child, senderFrame: frame }, id);
	try {
		await expect(api(main, {}).openSession("/project", "/a")).rejects.toThrow("Untrusted");
		await expect(api(main).openSession("/project", "/missing")).rejects.toThrow("unavailable");
		await api(main).openSession("/project", "/a");
		await api(main).openSession("/project", "/a");
		expect(create).toHaveBeenCalledExactlyOnceWith("viewer");
		expect(win.restore).toHaveBeenCalledOnce();
		expect(win.focus).toHaveBeenCalledOnce();
		await expect(api(child).sessionTarget()).resolves.toEqual({ cwd: "/project", sessionPath: "/a", mode: "viewer" });
		expect(() => workbench("a")).toThrow("Untrusted");
		await expect(api(child).openSession("/project", "/a")).rejects.toThrow("Untrusted");
		win.emit("closed");
		await expect(api(child).sessionTarget()).rejects.toThrow("Unknown");
		history.mockResolvedValue([{ path: "/a", access: { readHistory: true, resume: true } }]);
		await api(main).openSession("/project", "/a");
		await expect(api(child).sessionTarget()).resolves.toMatchObject({ mode: "interactive" });
		sessionWindowTarget(child as unknown as WebContents).runtimeId = "a";
		expect(workbench("a")).toEqual({ id: "a" });
		expect(() => workbench("b")).toThrow("scope mismatch");
		expect(() => workbench("a", {})).toThrow("Untrusted");
		child.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
		expect(() => workbench("a")).toThrow("scope mismatch");
		win.emit("closed");
	} finally {
		disposeWorkbench();
		dispose();
	}
});

it("revokes a live child when permissions change or disappear, even if closing is delayed", async () => {
	const main = renderer();
	const makeWindow = () =>
		Object.assign(new EventEmitter(), { webContents: renderer(), close: vi.fn(), isDestroyed: () => false });
	const interactive = makeWindow();
	const viewer = makeWindow();
	create
		.mockReturnValueOnce({ window: interactive, load: vi.fn() })
		.mockReturnValueOnce({ window: viewer, load: vi.fn() });
	const dispose = registerSessionWindowIpc(main as unknown as WebContents);
	try {
		history.mockResolvedValue([{ path: "/b", access: { readHistory: true, resume: true } }]);
		await api(main).openSession("/project", "/b");
		history.mockResolvedValue([{ path: "/b", access: { readHistory: true, resume: false } }]);
		await api(main).openSession("/project", "/b");
		expect(create.mock.calls).toEqual([["interactive"], ["viewer"]]);
		expect(interactive.close).toHaveBeenCalledOnce();
		await expect(api(interactive.webContents).sessionTarget()).rejects.toThrow("Unknown");
		interactive.emit("closed");
		await expect(api(viewer.webContents).sessionTarget()).resolves.toMatchObject({ mode: "viewer" });
		history.mockResolvedValue([]);
		await expect(api(main).openSession("/project", "/b")).rejects.toThrow("unavailable");
		expect(viewer.close).toHaveBeenCalledOnce();
		await expect(api(viewer.webContents).sessionTarget()).rejects.toThrow("Unknown");
	} finally {
		viewer.emit("closed");
		dispose();
	}
});
