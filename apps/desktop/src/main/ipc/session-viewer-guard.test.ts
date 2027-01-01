import { EventEmitter } from "node:events";
import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { APP_LIFECYCLE_WHEN_READY_CHANNEL } from "../../shared/app-lifecycle-ipc.js";
import { QUICK_PANEL_CHANNELS } from "../../shared/quickpanel-ipc.js";
import { SESSION_VIEWER_CHANNELS, SESSION_WINDOW_CHANNELS } from "../../shared/session-window.js";
import { revokeSessionWindow, sessionWindowTargets } from "../session-window-target.js";
import { installSessionViewerGuard } from "./session-viewer-guard.js";

function setup() {
	const handlers = new Map<string, Parameters<IpcMain["handle"]>[1]>();
	const ipc = Object.assign(new EventEmitter(), { handle: handlers.set.bind(handlers) }) as unknown as IpcMain;
	const loggedIn = vi.fn(() => true);
	installSessionViewerGuard(ipc, loggedIn);
	const main = { mainFrame: {}, isDestroyed: () => false } as unknown as WebContents;
	const viewer = { mainFrame: {}, isDestroyed: () => false } as unknown as WebContents;
	sessionWindowTargets.set(viewer, { cwd: "/repo", sessionPath: "/a", mode: "viewer" });
	const invoke = (channel: string, sender = viewer, senderFrame = sender.mainFrame) =>
		handlers.get(channel)!({ sender, senderFrame } as IpcMainInvokeEvent, "/a");
	return { ipc, main, viewer, invoke, loggedIn };
}

it("denies unrelated and newly registered IPC by default, even when a revoked window cancels close", () => {
	const { ipc, main, viewer, invoke } = setup();
	const handler = vi.fn(() => "ok");
	for (const channel of [
		QUICK_PANEL_CHANNELS.CREATE_CONVERSATION,
		"vetta:settings:set-server-token",
		"vetta:session:abort",
		"future-channel",
	]) {
		ipc.handle(channel, handler);
		expect(() => invoke(channel)).toThrow("Read-only");
		expect(invoke(channel, main)).toBe("ok");
	}
	expect(handler).toHaveBeenCalledTimes(4);
	revokeSessionWindow(viewer);
	expect(() => invoke("future-channel")).toThrow("revoked");
});

it("only boots the viewer main frame, redacts account data and enforces sign-out before the file read", () => {
	const { ipc, main, viewer, invoke, loggedIn } = setup();
	const status = vi.fn(() => ({ isLoggedIn: true, username: "fixture" }));
	ipc.handle("vetta:567api:get-status", status);
	expect(invoke("vetta:567api:get-status")).toEqual({ isLoggedIn: true });
	expect(status).not.toHaveBeenCalled();
	expect(invoke("vetta:567api:get-status", main)).toHaveProperty("username");
	for (const channel of [
		APP_LIFECYCLE_WHEN_READY_CHANNEL,
		SESSION_WINDOW_CHANNELS.target,
		SESSION_VIEWER_CHANNELS.VIEWER_OPEN,
		SESSION_VIEWER_CHANNELS.VIEWER_SUBSCRIBE,
		SESSION_VIEWER_CHANNELS.VIEWER_UNSUBSCRIBE,
	]) {
		ipc.handle(channel, (_event, path) => path);
		expect(invoke(channel)).toBe("/a");
		expect(() => invoke(channel, viewer, {} as WebContents["mainFrame"])).toThrow("Untrusted");
	}
	loggedIn.mockReturnValue(false);
	expect(() => invoke(SESSION_VIEWER_CHANNELS.VIEWER_OPEN)).toThrow("unavailable");
	expect(() => invoke(SESSION_VIEWER_CHANNELS.VIEWER_SUBSCRIBE)).toThrow("unavailable");
	expect(invoke(SESSION_VIEWER_CHANNELS.VIEWER_UNSUBSCRIBE)).toBe("/a");
});

it("blocks one-way writes, keeps synchronous initial language and preserves desktop listener removal", () => {
	const { ipc, main, viewer } = setup();
	const listener = vi.fn();
	const caller = { sender: viewer, senderFrame: viewer.mainFrame };
	ipc.on("write", listener);
	ipc.emit("write", caller);
	expect(listener).not.toHaveBeenCalled();
	ipc.emit("write", { sender: main, senderFrame: main.mainFrame });
	expect(listener).toHaveBeenCalledOnce();
	ipc.removeListener("write", listener);
	expect(ipc.listenerCount("write")).toBe(0);
	ipc.on("vetta:i18n:get-initial-language", listener);
	ipc.emit("vetta:i18n:get-initial-language", caller);
	expect(listener).toHaveBeenCalledTimes(2);
});
