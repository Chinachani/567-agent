import type { IpcMainInvokeEvent, WebContents } from "electron";
import { sessionWindowTargets } from "../session-window-target.js";

export function assertTrustedMainRenderer(event: IpcMainInvokeEvent, owner: WebContents): void {
	if (owner.isDestroyed() || event.sender !== owner || !event.senderFrame || event.senderFrame !== owner.mainFrame)
		throw new Error("Untrusted renderer IPC caller");
}

/** Shared renderer bootstrap reads also run in registered session windows. */
export function assertSessionRenderer(event: IpcMainInvokeEvent, owner: WebContents): void {
	if (event.sender !== owner && sessionWindowTargets.get(event.sender)?.mode !== "interactive")
		throw new Error("Untrusted renderer IPC caller");
	assertTrustedMainRenderer(event, event.sender);
}
