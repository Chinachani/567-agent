import { useTranslation } from "@vetta-org/plugin-sdk";
import { useCallback, useState } from "react";
import { appendToGitignore } from "../git/ignore";
import { matchesDiscard } from "../git/parseStatus";
import {
	discardPaths,
	FileSelectionChanged,
	resolveWithSide,
	stageAll,
	stagePaths,
	unstageAll,
	unstagePaths,
	verifyFiles,
} from "../git/run";
import { emitRefreshSignal, getOfficialApi, notifyError } from "../git/runtime";
import type { StatusGroups } from "../git/types";
import type { ChangeMenuHandlers, ChangeMenuTarget } from "./ChangeMenu";
import { useGitSettings } from "./useGitSettings";

/** Paths queued for a destructive discard, awaiting confirmation. */
export interface PendingDiscard {
	root: string;
	tracked: string[];
	untracked: string[];
}

export interface ChangeActions {
	handlers: ChangeMenuHandlers;
	stageAllFiles: () => void;
	unstageAllFiles: () => void;
	busy: boolean;
	pendingDiscard: PendingDiscard | null;
	confirmDiscard: () => void;
	cancelDiscard: () => void;
}

/**
 * File-level git actions for the change list, plus the state their surfaces
 * need (busy, last error, the discard confirmation).
 *
 * Everything routes through the shared write queue in `run.ts`, so a burst of
 * clicks cannot collide on `.git/index.lock`, and every success emits one
 * refresh signal instead of each caller reloading by itself.
 */
export function useChangeActions(root: string, groups: StatusGroups): ChangeActions {
	const { t } = useTranslation();
	const settings = useGitSettings();
	const [busy, setBusy] = useState(false);
	const [pendingDiscard, setPendingDiscard] = useState<PendingDiscard | null>(null);

	const run = useCallback((task: () => Promise<void>) => {
		setBusy(true);
		task()
			.then(() => emitRefreshSignal())
			.catch((err: unknown) => {
				if (err instanceof FileSelectionChanged) notifyError(t("status.selectionChanged"));
				else notifyError(err instanceof Error ? err.message : String(err), err);
			})
			.finally(() => setBusy(false));
	}, [t]);

	function isCurrentSelection({ section, paths }: ChangeMenuTarget): boolean {
		const files = new Set(groups[section].map((entry) => entry.path));
		return paths.length > 0 && paths.every((path) => files.has(path));
	}

	function discard(target: PendingDiscard): void {
		if (target.root !== root || !matchesDiscard(groups, target.tracked, target.untracked)) {
			notifyError(t("status.selectionChanged"));
			return;
		}
		run(() => discardPaths(root, target.tracked, target.untracked));
	}

	const handlers: ChangeMenuHandlers = {
		onStage: (target) => {
			if (isCurrentSelection(target)) run(() => stagePaths(root, target.paths));
		},
		onUnstage: (target) => {
			if (isCurrentSelection(target)) run(() => unstagePaths(root, target.paths));
		},
		onDiscard: (target) => {
			if (!isCurrentSelection(target)) return;
			const untracked = new Set(groups.unstaged.filter((entry) => entry.code === "U").map((entry) => entry.path));
			const split = {
				root,
				tracked: target.paths.filter((path) => !untracked.has(path)),
				untracked: target.paths.filter((path) => untracked.has(path)),
			};
			// Destructive: normally only records the intent and lets the dialog decide.
			// The confirmation is opt-out in settings, for users who want it out of the way.
			if (settings.confirmDiscard) setPendingDiscard(split);
			else discard(split);
		},
		onIgnore: (target) => {
			if (!isCurrentSelection(target)) return;
			run(async () => {
				await verifyFiles(root, target.paths);
				await appendToGitignore(root, target.paths);
			});
		},
		onResolve: (target, side) => {
			if (!isCurrentSelection(target)) return;
			run(() => (side === "staged" ? stagePaths(root, target.paths) : resolveWithSide(root, side, target.paths)));
		},
		onCopyPath: (target, absolute) => {
			const text = target.paths.map((path) => (absolute ? `${root}/${path}` : path)).join("\n");
			void navigator.clipboard?.writeText(text).catch((err: unknown) => notifyError("clipboard unavailable", err));
		},
		onRevealInFolder: (target) => {
			const path = target.paths[0];
			if (!path) return;
			void getOfficialApi()
				.shell.showItemInFolder(`${root}/${path}`)
				.catch((err: unknown) => notifyError(String(err instanceof Error ? err.message : err), err));
		},
	};

	return {
		handlers,
		stageAllFiles: () => {
			if (!groups.untrackedSummary) run(() => stageAll(root));
		},
		unstageAllFiles: () => run(() => unstageAll(root)),
		busy,
		pendingDiscard,
		confirmDiscard: () => {
			const target = pendingDiscard;
			if (!target) return;
			setPendingDiscard(null);
			discard(target);
		},
		cancelDiscard: () => setPendingDiscard(null),
	};
}
