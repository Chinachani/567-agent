// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopSessionApi } from "../../preload/api-types/session";
import type { SandboxPermissionDrawerState } from "../shared/store/ui-atoms";
import { useSandboxGrantQueue } from "./useSandboxGrantQueue";

afterEach(() => vi.unstubAllGlobals());

it("dismisses only the resolved grant, skips resolved queued items and ignores stale drawer clicks", () => {
	let present!: Parameters<DesktopSessionApi["onSandboxGrantRequest"]>[0];
	let resolved!: Parameters<DesktopSessionApi["onSandboxGrantResolved"]>[0];
	const dispose = vi.fn();
	const respond = vi.fn();
	const session = {
		onSandboxGrantRequest(handler) {
			present = handler;
			return dispose;
		},
		onSandboxGrantResolved(handler) {
			resolved = handler;
			return dispose;
		},
		respondToSandboxGrant: respond,
	} satisfies Partial<DesktopSessionApi>;
	vi.stubGlobal("agent567", { session });
	const setDrawer = vi.fn<(drawer: SandboxPermissionDrawerState | null) => void>();
	const { unmount } = renderHook(() => useSandboxGrantQueue(setDrawer));
	const request = {
		sessionId: "s",
		title: "Permission",
		message: "Allow?",
		sensitive: false,
		capability: "file.write" as const,
		toolName: "write",
		target: "example",
		resolvedTarget: "/example",
	};
	present({ ...request, requestId: "1" });
	present({ ...request, requestId: "2" });
	present({ ...request, requestId: "3", sensitive: true });
	const first = setDrawer.mock.calls[0][0];
	resolved({ sessionId: "other", requestId: "1" });
	resolved({ sessionId: "s", requestId: "2" });
	expect(setDrawer).toHaveBeenCalledOnce();
	resolved({ sessionId: "s", requestId: "1" });
	first?.onAllowSession?.();
	expect(respond).not.toHaveBeenCalled();
	const last = setDrawer.mock.calls[1][0];
	expect(last?.requestId).toBe("3");
	expect(last?.onAllowSession).toBeUndefined();
	last?.onConfirm();
	expect(respond).toHaveBeenCalledWith("3", "allow_once");
	expect(setDrawer).toHaveBeenLastCalledWith(null);
	unmount();
	expect(dispose).toHaveBeenCalledTimes(2);
});
