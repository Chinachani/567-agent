import type { WebContents } from "electron";
import type { SessionWindowTarget } from "../shared/session-window.js";

export type SessionWindowScope = SessionWindowTarget & { workspaceCwd?: string; runtimeId?: string };
export const sessionWindowTargets = new WeakMap<WebContents, SessionWindowScope>();

// A cancelled close must never turn a revoked child into an unrestricted renderer.
const revoked = new WeakSet<WebContents>();

export function revokeSessionWindow(contents: WebContents): void {
	revoked.add(contents);
	sessionWindowTargets.delete(contents);
}

export function isRevokedSessionWindow(contents: WebContents): boolean {
	return revoked.has(contents);
}

export function sessionWindowTarget(contents: WebContents): SessionWindowScope {
	const target = sessionWindowTargets.get(contents);
	if (!target || contents.isDestroyed()) throw new Error("Unknown session window");
	return target;
}

/** A runtime id and the file currently behind it must both match the host's resume result. */
export function assertWindowRuntime(
	target: SessionWindowScope,
	id: unknown,
	lookupPath: (id: string) => string | undefined,
): void {
	if (
		target.mode !== "interactive" ||
		typeof id !== "string" ||
		id !== target.runtimeId ||
		lookupPath(id) !== target.sessionPath
	) {
		throw new Error("Session window scope mismatch");
	}
}
