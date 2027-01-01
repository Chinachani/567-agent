// @vitest-environment jsdom

import { dismissToast, toastsAtom } from "@shared/store/toast-atoms";
import { act, renderHook } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { afterEach, expect, it, vi } from "vitest";
import { useFileTreeMove } from "./useFileTreeMove";

const toasts = () => getDefaultStore().get(toastsAtom);

afterEach(() => {
	for (const item of toasts()) dismissToast(item.id);
	vi.unstubAllGlobals();
});

it("reports partial conflicts, refreshes only successful paths and sends the host receipt on undo", async () => {
	const moved = [{ from: "/p/file", to: "/p/docs/file" }];
	const restored = [{ from: "/p/docs/file", to: "/p/file" }];
	const moveTreeEntries = vi.fn().mockResolvedValue({ moved, failed: 1, conflicts: 1, undoId: "receipt" });
	const undoTreeMove = vi.fn().mockResolvedValue({ moved: restored, failed: 0 });
	vi.stubGlobal("agent567", { fs: { moveTreeEntries, undoTreeMove } });
	const refresh = vi.fn();
	const { result } = renderHook(() => useFileTreeMove("/p", refresh));
	await act(async () => result.current(["/p/file"], "/p"));
	expect(moveTreeEntries).not.toHaveBeenCalled();
	await act(async () => result.current(["/p/file", "/p/conflict"], "/p/docs"));
	expect(refresh).toHaveBeenCalledWith(moved);
	expect(toasts().some((item) => item.variant === "error")).toBe(true);
	await act(async () =>
		toasts()
			.find((item) => item.action)
			?.action?.onClick(),
	);
	expect(undoTreeMove).toHaveBeenCalledWith("receipt");
	expect(refresh).toHaveBeenLastCalledWith(restored);
});

it("dismisses undo when changing projects and shows a failed request without offering undo", async () => {
	const moveTreeEntries = vi
		.fn()
		.mockResolvedValueOnce({ moved: [{ from: "/p/a", to: "/p/d/a" }], undoId: "id" })
		.mockRejectedValueOnce(new Error("denied"));
	const undoTreeMove = vi.fn();
	vi.stubGlobal("agent567", { fs: { moveTreeEntries, undoTreeMove } });
	const { result, rerender } = renderHook((root: string) => useFileTreeMove(root, vi.fn()), { initialProps: "/p" });
	await act(async () => result.current(["/p/a"], "/p/d"));
	const undo = toasts()[0].action;
	rerender("/q");
	expect(toasts()).toHaveLength(0);
	undo?.onClick();
	expect(undoTreeMove).not.toHaveBeenCalled();
	await act(async () => result.current(["/q/b"], "/q/d"));
	expect(toasts()[0].variant).toBe("error");
	expect(toasts()[0].action).toBeUndefined();
});
