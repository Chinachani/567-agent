import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import {
	activeSessionAtom,
	activityPanelOpenAtom,
	activityPanelTabByProjectAtom,
	chatMessagesAtom,
	confirmDialogAtom,
	conversationDeliveriesAtom,
	floatingActivityTabsByProjectAtom,
	goalDialogOpenAtom,
	goalStateBySessionAtom,
	hiddenActivityTabsAtom,
	isCompactingAtom,
	isConversationBusyAtom,
	isReloadingMcpAtom,
	pendingMcpElicitationsAtom,
	pendingMessageEditAtom,
	pendingPlanReviewsAtom,
	pendingQuestionsAtom,
	pendingScrollToEntryAtom,
	pendingSessionCreationAtom,
	pendingSessionOpenAtom,
	pendingSessionSendAtom,
	readSessionManagerFn,
	retryProgressAtom,
	sandboxPermissionDrawerAtom,
	sendMessageFnRef,
} from "@shared/store/atoms";
import { messageQueueBySessionAtom, messageQueuePausedBySessionAtom } from "@shared/store/message-queue-atoms";
import { showToast } from "@shared/store/toast-atoms";
import { atom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { continuationExcerpt, lastConversationMessage, projectTaskProgress } from "../services/task-progress";

type RecoveryAction = "continue" | "retry" | "history";
const pendingRecoveryAtom = atom<ReadonlyMap<string, RecoveryAction>>(new Map());

const taskStateAtom = atom((get) => {
	const runtimeId = get(activeSessionAtom)?.runtimeId;
	const messages = get(chatMessagesAtom);
	const busy = get(isConversationBusyAtom);
	const goal = runtimeId ? get(goalStateBySessionAtom)[runtimeId] : undefined;
	const retry = get(retryProgressAtom);
	const queued = runtimeId && get(messageQueueBySessionAtom).get(runtimeId)?.length;
	const progress = projectTaskProgress({
		messages,
		busy,
		goal,
		retry,
		preparing: get(pendingSessionSendAtom) !== null,
		compacting: get(isCompactingAtom),
		connecting: get(isReloadingMcpAtom),
		question: Boolean(
			runtimeId && (get(pendingQuestionsAtom)[runtimeId] || get(pendingMcpElicitationsAtom)[runtimeId]),
		),
		approval: Boolean(runtimeId && get(pendingPlanReviewsAtom)[runtimeId]),
		permission: Boolean(runtimeId && get(sandboxPermissionDrawerAtom)?.runtimeId === runtimeId),
		queuePaused: Boolean(runtimeId && queued && get(messageQueuePausedBySessionAtom).get(runtimeId)),
		recoveryBlocked:
			!runtimeId ||
			Boolean(
				queued || get(pendingMessageEditAtom) || get(pendingSessionOpenAtom) || get(pendingSessionCreationAtom),
			),
	});
	return { runtimeId, busy, goal, retry, progress, latest: lastConversationMessage(messages) };
});

export function useTaskProgressModel() {
	const { t } = useTranslation("chat");
	const store = useStore();
	const session = useAtomValue(activeSessionAtom);
	const { runtimeId, busy, goal, retry, progress, latest } = useAtomValue(taskStateAtom);
	const deliveries = useAtomValue(conversationDeliveriesAtom);
	const setConfirm = useSetAtom(confirmDialogAtom);
	const setGoalOpen = useSetAtom(goalDialogOpenAtom);
	const pending = useAtomValue(pendingRecoveryAtom).get(runtimeId ?? "");
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (!busy || !runtimeId) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [busy, runtimeId]);
	const elapsedSeconds =
		busy && latest?.kind === "agent" && latest.startedAt !== undefined
			? Math.max(0, Math.floor((now - latest.startedAt) / 1000))
			: undefined;
	const recover = (action: RecoveryAction) => {
		if (!runtimeId || !progress?.recovery || latest?.kind !== "agent" || pending || store.get(confirmDialogAtom))
			return;
		const valid = (): boolean => {
			const current = store.get(taskStateAtom);
			return (
				current.runtimeId === runtimeId &&
				current.progress?.recovery === progress.recovery &&
				current.latest?.kind === "agent" &&
				current.latest.id === latest.id &&
				current.latest.turnId === latest.turnId &&
				current.latest.phase === latest.phase &&
				current.latest.blocks === latest.blocks &&
				current.goal?.goalId === goal?.goalId &&
				current.goal?.status === goal?.status
			);
		};
		const retrying = action === "retry";
		let confirmed = false;
		setConfirm({
			title: t(retrying ? "taskProgress.retryTitle" : "taskProgress.recoveryTitle"),
			message: t(
				retrying
					? "taskProgress.retryBody"
					: action === "continue"
						? "taskProgress.partialBody"
						: "taskProgress.recoveryBody",
			),
			confirmLabel: t(retrying ? "taskProgress.confirmRetry" : "taskProgress.confirmContinue"),
			cancelLabel: retrying ? undefined : t("taskProgress.cancel"),
			onConfirm: () => {
				if (confirmed || store.get(pendingRecoveryAtom).has(runtimeId)) return;
				confirmed = true;
				if (!valid()) {
					showToast({ variant: "info", message: t("taskProgress.changed") });
					return;
				}
				store.set(pendingRecoveryAtom, (previous) => new Map(previous).set(runtimeId, action));
				void (async () => {
					await waitForCommittedPaint();
					if (!valid()) {
						showToast({ variant: "info", message: t("taskProgress.changed") });
						return;
					}
					if (action === "continue") {
						const excerpt = continuationExcerpt(latest);
						const prompt = excerpt
							? t("taskProgress.continueText", { excerpt: JSON.stringify(excerpt) })
							: t("taskProgress.continueTools");
						const send = readSessionManagerFn(sendMessageFnRef, "sendMessage");
						const result = await send?.(prompt, { source: "continuation" });
						if (!result || result.status === "failed") throw new Error("Continuation failed");
					} else if (goal && ["paused", "blocked", "usage_limited"].includes(goal.status)) {
						await window.agent567.session.resumeGoal(runtimeId, goal.goalId);
					} else await window.agent567.session.continue(runtimeId);
				})()
					.catch(() => {
						if (store.get(activeSessionAtom)?.runtimeId === runtimeId)
							showToast({ variant: "error", message: t("taskProgress.recoveryFailed") });
					})
					.finally(() => {
						store.set(pendingRecoveryAtom, (previous) => {
							const next = new Map(previous);
							next.delete(runtimeId);
							return next;
						});
					});
			},
		});
	};
	const openDeliveries = useCallback(() => {
		if (!session) return;
		const hidden = store.get(hiddenActivityTabsAtom);
		store.set(
			hiddenActivityTabsAtom,
			new Map(hidden).set(
				session.cwd,
				(hidden.get(session.cwd) ?? []).filter((key) => key !== "deliveries"),
			),
		);
		store.set(floatingActivityTabsByProjectAtom, (previous) =>
			new Map(previous).set(
				session.cwd,
				(previous.get(session.cwd) ?? []).filter((item) => item.key !== "deliveries"),
			),
		);
		store.set(activityPanelTabByProjectAtom, (previous) => new Map(previous).set(session.cwd, "deliveries"));
		store.set(activityPanelOpenAtom, true);
	}, [session, store]);
	const openError = useCallback(() => {
		if (latest) store.set(pendingScrollToEntryAtom, { entryId: latest.renderKey ?? latest.entryId ?? latest.id });
	}, [latest, store]);
	return {
		progress,
		plainReply:
			latest?.kind === "agent" &&
			["pending", "streaming", "waiting"].includes(latest.phase) &&
			!latest.blocks.some((block) => block.type === "tool_call"),
		elapsedSeconds,
		goal,
		retry,
		deliveries: deliveries.length,
		pending,
		recover,
		openDeliveries,
		openError,
		openGoal: () => setGoalOpen(true),
	};
}
