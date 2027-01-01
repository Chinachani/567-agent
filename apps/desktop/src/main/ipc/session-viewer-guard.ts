import type { IpcMain, IpcMainEvent } from "electron";
import {
	APP_LIFECYCLE_GET_BOOT_PROGRESS_CHANNEL,
	APP_LIFECYCLE_WHEN_READY_CHANNEL,
} from "../../shared/app-lifecycle-ipc.js";
import { SESSION_VIEWER_CHANNELS, SESSION_WINDOW_CHANNELS } from "../../shared/session-window.js";
import { isRevokedSessionWindow, sessionWindowTargets } from "../session-window-target.js";
import { assertTrustedMainRenderer } from "./trusted-renderer.js";

const viewerReads = new Set<string>([
	APP_LIFECYCLE_WHEN_READY_CHANNEL,
	APP_LIFECYCLE_GET_BOOT_PROGRESS_CHANNEL,
	SESSION_WINDOW_CHANNELS.target,
	SESSION_VIEWER_CHANNELS.VIEWER_OPEN,
	SESSION_VIEWER_CHANNELS.VIEWER_SUBSCRIBE,
	SESSION_VIEWER_CHANNELS.VIEWER_UNSUBSCRIBE,
]);

/**
 * Install once before the desktop registers handlers. Electron falls through from
 * webContents.ipc to ipcMain for unhandled channels, so a per-window list alone
 * would leave global handlers (quick panel, settings, etc.) callable by a viewer.
 * Session handlers additionally enforce file and subscription ownership.
 */
export function installSessionViewerGuard(ipc: IpcMain, isLoggedIn: () => boolean): void {
	const handle = ipc.handle.bind(ipc);
	ipc.handle = (channel, listener) => {
		handle(channel, (event, ...args) => {
			if (isRevokedSessionWindow(event.sender)) throw new Error("Session window revoked");
			if (sessionWindowTargets.get(event.sender)?.mode === "viewer") {
				assertTrustedMainRenderer(event, event.sender);
				if (channel === "vetta:567api:get-status") return { isLoggedIn: isLoggedIn() };
				if (!viewerReads.has(channel)) throw new Error("Read-only session window");
				if (
					(channel === SESSION_VIEWER_CHANNELS.VIEWER_OPEN ||
						channel === SESSION_VIEWER_CHANNELS.VIEWER_SUBSCRIBE) &&
					!isLoggedIn()
				) {
					throw new Error("Session unavailable");
				}
			}
			return listener(event, ...args);
		});
	};

	const on = ipc.on.bind(ipc);
	ipc.on = (channel, listener) => {
		function guarded(this: IpcMain, event: IpcMainEvent, ...args: unknown[]) {
			if (isRevokedSessionWindow(event.sender)) return;
			if (
				sessionWindowTargets.get(event.sender)?.mode === "viewer" &&
				(channel !== "vetta:i18n:get-initial-language" ||
					!event.senderFrame ||
					event.senderFrame !== event.sender.mainFrame)
			)
				return;
			return listener.call(this, event, ...args);
		}
		// EventEmitter uses .listener to match removeListener(channel, original).
		return on(channel, Object.assign(guarded, { listener }));
	};
}
