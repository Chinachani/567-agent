import { mountedActivityWorkspacesAtom } from "@shared/store/atoms";
import { getDefaultStore } from "jotai";

export type ActivityTabRequestFocus = "foreground" | "background" | "unspecified";

function readDisplayedRuntimeIds(): ReadonlySet<string> {
	// The last active session remains in the store after its view unmounts.
	const mounted = getDefaultStore().get(mountedActivityWorkspacesAtom);
	return new Set(mounted.flatMap((workspace) => workspace.runtimeIds ?? []));
}

export function classifyActivityTabRequest(sessionId: string | undefined): ActivityTabRequestFocus {
	if (sessionId === undefined) return "unspecified";
	return readDisplayedRuntimeIds().has(sessionId) ? "foreground" : "background";
}

export function assertActivityTabSessionId(sessionId: unknown): void {
	if (sessionId === undefined) return;
	if (typeof sessionId !== "string" || sessionId.trim().length === 0) {
		throw new Error("Activity tab sessionId must be a non-empty string");
	}
}

export interface PendingActivityTabReveal {
	readonly pluginId: string;
	readonly tabId: string;
	readonly reveal: () => void;
}

const pendingByRuntime = new Map<string, PendingActivityTabReveal[]>();
let unsubscribeFlush: (() => void) | null = null;

function flushPendingReveals(): void {
	if (pendingByRuntime.size === 0) return;
	const displayed = readDisplayedRuntimeIds();
	for (const [runtimeId, pending] of [...pendingByRuntime]) {
		if (!displayed.has(runtimeId)) continue;
		pendingByRuntime.delete(runtimeId);
		// 一个后台会话可以连续请求多张标签卡；切到会话后按请求顺序逐张 replay。
		for (const item of pending) item.reveal();
	}
	if (pendingByRuntime.size === 0) stopWatching();
}

function startWatching(): void {
	if (unsubscribeFlush) return;
	unsubscribeFlush = getDefaultStore().sub(mountedActivityWorkspacesAtom, flushPendingReveals);
}

function stopWatching(): void {
	unsubscribeFlush?.();
	unsubscribeFlush = null;
}

export function deferActivityTabReveal(sessionId: string, pending: PendingActivityTabReveal): void {
	const pendingReveals = pendingByRuntime.get(sessionId) ?? [];
	const otherTabs = pendingReveals.filter(
		(item) => item.pluginId !== pending.pluginId || item.tabId !== pending.tabId,
	);
	pendingByRuntime.set(sessionId, [...otherTabs, pending]);
	startWatching();
}

export function dropPendingActivityTabReveals(pluginId: string): void {
	for (const [runtimeId, pending] of [...pendingByRuntime]) {
		const remaining = pending.filter((item) => item.pluginId !== pluginId);
		if (remaining.length === 0) pendingByRuntime.delete(runtimeId);
		else pendingByRuntime.set(runtimeId, remaining);
	}
	if (pendingByRuntime.size === 0) stopWatching();
}

export function resetPendingActivityTabRevealsForTest(): void {
	pendingByRuntime.clear();
	stopWatching();
}
