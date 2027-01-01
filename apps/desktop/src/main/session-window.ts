import type { BrowserWindow, WebContents } from "electron";
import { resolveDesktopSessionOpenTarget } from "../shared/session-access.js";
import { assertOrdinaryConversationPath } from "./conversations/conversation-ownership-guard.js";
import { samePath } from "./conversations/session-paths.js";
import { listSessionHistory } from "./conversations/session-query-service.js";
import { revokeSessionWindow, sessionWindowTargets } from "./session-window-target.js";
import { createSessionWindow } from "./window-manager.js";

const windows = new Map<string, BrowserWindow>();
export async function openSessionWindow(owner: WebContents, cwd: string, path: string): Promise<void> {
	const sessionPath = await assertOrdinaryConversationPath(path);
	const session = (await listSessionHistory(cwd)).find((entry) => samePath(entry.path, sessionPath));
	const mode = session && resolveDesktopSessionOpenTarget(session.access);
	if (owner.isDestroyed()) throw new Error("Session unavailable");
	const existing = windows.get(sessionPath);
	if (existing && !existing.isDestroyed() && sessionWindowTargets.get(existing.webContents)?.mode !== mode) {
		// A permission change requires a new preload surface. Revoke the previous binding first.
		revokeSessionWindow(existing.webContents);
		existing.close();
	} else if (mode && mode !== "unavailable" && existing && !existing.isDestroyed()) {
		if (existing.isMinimized()) existing.restore();
		existing.show();
		existing.focus();
		return;
	}
	if (!mode || mode === "unavailable") throw new Error("Session unavailable");
	const { window, load } = createSessionWindow(mode);
	const contents = window.webContents;
	windows.set(sessionPath, window);
	sessionWindowTargets.set(contents, { cwd, sessionPath, mode });
	const resetRuntime = () => {
		const target = sessionWindowTargets.get(contents);
		if (target?.mode === "interactive")
			sessionWindowTargets.set(contents, { cwd, sessionPath: target.sessionPath, mode: "interactive" });
	};
	contents.on("render-process-gone", resetRuntime);
	contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
		if (isMainFrame && !isSameDocument) resetRuntime();
	});
	const close = () => window.destroy();
	owner.once("destroyed", close);
	window.once("closed", () => {
		owner.removeListener("destroyed", close);
		sessionWindowTargets.delete(contents);
		if (windows.get(sessionPath) === window) windows.delete(sessionPath);
	});
	try {
		await load();
	} catch (error) {
		if (!window.isDestroyed()) window.destroy();
		throw error;
	}
}
