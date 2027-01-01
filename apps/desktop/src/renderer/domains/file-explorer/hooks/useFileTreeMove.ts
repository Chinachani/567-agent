import type { FileTreeMoveResult } from "@preload/fs-types";
import { i18n } from "@shared/i18n";
import { dismissToast, showToast } from "@shared/store/toast-atoms";
import { useCallback, useEffect, useRef } from "react";
import { movablePaths } from "../services/file-drop";

export function useFileTreeMove(
	root: string | null,
	refresh: (moved: FileTreeMoveResult["moved"]) => Promise<void>,
): (sources: readonly string[], destination: string) => void {
	const scope = useRef<AbortController | null>(null);
	useEffect(() => {
		if (!root) return;
		const controller = new AbortController();
		scope.current = controller;
		return () => controller.abort();
	}, [root]);

	const move = useCallback(
		(sources: readonly string[], destination: string) => {
			const signal = scope.current?.signal;
			if (!root || !signal || signal.aborted) return;
			const paths = movablePaths(sources, destination, root);
			if (!paths.length) return;
			const undo = async (id: string, count: number) => {
				if (signal.aborted) return;
				try {
					const result = await window.agent567.fs.undoTreeMove(id);
					if (signal.aborted) return;
					void refresh(result.moved);
					if (result.failed) {
						showToast({
							variant: "error",
							message: i18n.t("chat:fileExplorer.undoFailed", { count: result.failed }),
						});
					} else {
						showToast({
							variant: "success",
							message: i18n.t("chat:fileExplorer.restored", { count: result.moved.length }),
						});
					}
				} catch {
					if (signal.aborted) return;
					showToast({ variant: "error", message: i18n.t("chat:fileExplorer.undoFailed", { count }) });
				}
			};
			void window.agent567.fs
				.moveTreeEntries(root, paths, destination)
				.then((result) => {
					if (signal.aborted) return;
					const { moved, conflicts, failed, undoId } = result;
					void refresh(moved);
					if (failed) {
						showToast({
							variant: "error",
							message:
								conflicts === failed
									? i18n.t("chat:fileExplorer.moveConflict", { count: failed })
									: i18n.t("chat:fileExplorer.moveFailures", { count: failed }),
						});
					}
					if (!moved.length) return;
					const toast = showToast({
						message: i18n.t("chat:fileExplorer.moved", { count: moved.length, directory: destination }),
						durationMs: 8000,
						action: undoId
							? { label: i18n.t("chat:fileExplorer.undoMove"), onClick: () => void undo(undoId, moved.length) }
							: undefined,
					});
					const dismiss = () => dismissToast(toast);
					signal.addEventListener("abort", dismiss, { once: true });
					setTimeout(() => signal.removeEventListener("abort", dismiss), 8000);
				})
				.catch(() => {
					if (!signal.aborted) showToast({ variant: "error", message: i18n.t("chat:fileExplorer.moveFailed") });
				});
		},
		[root, refresh],
	);

	useEffect(() => {
		function handleMove(event: Event) {
			const { srcPath, destDir } = (event as CustomEvent<{ srcPath: string; destDir: string }>).detail;
			move([srcPath], destDir);
		}
		window.addEventListener("vetta:file-move", handleMove);
		return () => window.removeEventListener("vetta:file-move", handleMove);
	}, [move]);
	return move;
}
