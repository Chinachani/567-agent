import { pathDirname } from "@shared/lib/utils";
import type { FileTreeViewProps } from "@vetta-org/theme-ui/file-explorer";
import { type DragEvent, type MouseEvent as ReactMouseEvent, useEffect, useRef } from "react";
import { movablePaths } from "../services/file-drop";

function rowAt(target: EventTarget | null): HTMLElement | null {
	return target instanceof Element ? target.closest<HTMLElement>("[data-file-path]") : null;
}

/** Keep moves bound to this tree's mouse gesture. Electron native drops have no trusted origin. */
export function useFileTreeDrag(model: FileTreeViewProps) {
	const { cache, rootDir, selectedPaths, onFileMove, onExternalDrop, onNativeDragStart } = model;
	const gesture = useRef<AbortController | null>(null);
	const dragged = useRef(false);
	const highlight = useRef<HTMLElement | null>(null);

	function mark(node: HTMLElement | null) {
		if (highlight.current === node) return;
		highlight.current?.removeAttribute("data-drop-target");
		node?.setAttribute("data-drop-target", "");
		highlight.current = node;
	}

	useEffect(() => {
		if (!rootDir) return;
		return () => {
			gesture.current?.abort();
			highlight.current?.removeAttribute("data-drop-target");
			highlight.current = null;
			dragged.current = false;
		};
	}, [rootDir]);

	function destinationAt(target: EventTarget | null): string {
		const path = rowAt(target)?.dataset.filePath;
		if (!path) return rootDir;
		const parent = pathDirname(path) === rootDir.replace(/\/$/, "") ? rootDir : pathDirname(path);
		const entry = cache.get(parent)?.find((item) => item.path === path);
		return entry?.isDirectory ? path : parent;
	}

	function highlightTarget(container: HTMLElement, destination: string) {
		const folder = Array.from(container.querySelectorAll<HTMLElement>("[data-file-path]")).find(
			(row) => row.dataset.filePath === destination,
		);
		mark(folder ?? (destination === rootDir ? container : null));
	}

	function onMouseDownCapture(event: ReactMouseEvent<HTMLDivElement>) {
		gesture.current?.abort();
		mark(null);
		dragged.current = false;
		const row = rowAt(event.target);
		const source = row?.dataset.filePath;
		if (!source || !row?.draggable || event.button !== 0) return;
		if (event.target instanceof Element && event.target.closest("input,textarea,button,a,[contenteditable=true]"))
			return;
		// Chromium starts a drag before our 10px threshold. Keep the original click until we cross it.
		event.preventDefault();
		row.closest<HTMLElement>('[role="tree"]')?.focus({ preventScroll: true });
		const { clientX, clientY, currentTarget } = event;
		const sources = selectedPaths.has(source) ? [...selectedPaths] : [source];
		const remote = rootDir.startsWith("ssh://");
		const controller = new AbortController();
		gesture.current = controller;
		const { signal } = controller;
		const finish = () => {
			controller.abort();
			mark(null);
		};
		window.addEventListener("blur", finish, { signal });
		window.addEventListener(
			"mousemove",
			(move) => {
				if (!(move.buttons & 1)) return finish();
				if (!dragged.current && Math.hypot(move.clientX - clientX, move.clientY - clientY) <= 10) return;
				dragged.current = true;
				if (move.target instanceof Node && currentTarget.contains(move.target)) {
					highlightTarget(currentTarget, destinationAt(move.target));
					return;
				}
				mark(null);
				if (!remote) {
					finish();
					onNativeDragStart(sources);
				}
			},
			{ signal },
		);
		window.addEventListener(
			"mouseup",
			(up) => {
				finish();
				if (
					up.button !== 0 ||
					!dragged.current ||
					!(up.target instanceof Node) ||
					!currentTarget.contains(up.target)
				)
					return;
				const destination = destinationAt(up.target);
				const paths = movablePaths(sources, destination, rootDir);
				if (paths.length) onFileMove(paths, destination);
			},
			{ signal },
		);
	}

	return {
		capture: {
			onMouseDownCapture,
			onDragStartCapture(event: DragEvent<HTMLDivElement>) {
				if (!rowAt(event.target)) return;
				event.preventDefault();
				event.stopPropagation();
			},
			onClickCapture(event: ReactMouseEvent) {
				if (!dragged.current || event.detail === 0) return;
				event.preventDefault();
				event.stopPropagation();
				dragged.current = false;
			},
			onDragOverCapture(event: DragEvent<HTMLDivElement>) {
				const types = Array.from(event.dataTransfer.types);
				if (!types.includes("Files") && !types.includes("application/agent567-path")) return;
				event.preventDefault();
				event.stopPropagation();
				event.dataTransfer.dropEffect = types.includes("Files") ? "copy" : "none";
				highlightTarget(event.currentTarget, destinationAt(event.target));
			},
			onDragLeaveCapture(event: DragEvent<HTMLDivElement>) {
				if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
					mark(null);
			},
			onDropCapture(event: DragEvent<HTMLDivElement>) {
				event.preventDefault();
				event.stopPropagation();
				gesture.current?.abort();
				mark(null);
				const files = Array.from(event.dataTransfer.files);
				if (files.length) onExternalDrop(files, destinationAt(event.target));
			},
		},
	};
}
