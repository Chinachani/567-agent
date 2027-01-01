import { ipcMain, type WebContents } from "electron";
import { SESSION_WINDOW_CHANNELS } from "../../shared/session-window.js";
import { openSessionWindow } from "../session-window.js";
import { sessionWindowTarget } from "../session-window-target.js";
import { assertTrustedMainRenderer } from "./trusted-renderer.js";

export function registerSessionWindowIpc(owner: WebContents): () => void {
	ipcMain.handle(SESSION_WINDOW_CHANNELS.open, (event, cwd: unknown, path: unknown) => {
		assertTrustedMainRenderer(event, owner);
		if (typeof cwd !== "string" || !cwd.trim() || typeof path !== "string" || !path.trim()) {
			throw new Error("Invalid session window target");
		}
		return openSessionWindow(owner, cwd, path);
	});
	ipcMain.handle(SESSION_WINDOW_CHANNELS.target, (event) => {
		assertTrustedMainRenderer(event, event.sender);
		const { cwd, sessionPath, mode } = sessionWindowTarget(event.sender);
		return { cwd, sessionPath, mode };
	});
	return () => {
		ipcMain.removeHandler(SESSION_WINDOW_CHANNELS.open);
		ipcMain.removeHandler(SESSION_WINDOW_CHANNELS.target);
	};
}
