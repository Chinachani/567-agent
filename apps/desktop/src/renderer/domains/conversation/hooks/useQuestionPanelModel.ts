import type { PendingQuestion } from "@shared/store/atoms";
import { pendingQuestionsAtom } from "@shared/store/atoms";
import { useSetAtom } from "jotai";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { QuestionPanelLabels, QuestionPanelViewProps } from "../components/question-panel/types";

export type QuestionPanelModel = Pick<QuestionPanelViewProps, "labels" | "onSubmitAnswers" | "onCancel">;

export function useQuestionPanelModel(pending: PendingQuestion): QuestionPanelModel {
	const { t } = useTranslation(["chat", "common"]);
	const setPendingQuestions = useSetAtom(pendingQuestionsAtom);

	const remove = useCallback(() => {
		setPendingQuestions((prev) => {
			if (prev[pending.sessionId]?.requestId !== pending.requestId) return prev;
			const next = { ...prev };
			delete next[pending.sessionId];
			return next;
		});
	}, [pending.sessionId, pending.requestId, setPendingQuestions]);

	const onSubmitAnswers = useCallback(
		async (answers: Array<{ question: string; answers: string[] }>) => {
			await window.agent567.session.respondToQuestion(pending.requestId, { cancelled: false, answers });
			remove();
		},
		[pending.requestId, remove],
	);

	const onCancel = useCallback(async () => {
		await window.agent567.session.respondToQuestion(pending.requestId, { cancelled: true, answers: [] });
		remove();
	}, [pending.requestId, remove]);

	const labels = useMemo<QuestionPanelLabels>(
		() => ({
			title: t("questionPanel.title"),
			questionTabLabel: (number) => t("questionPanel.questionTabLabel", { number }),
			keyboardHint: t("questionPanel.keyboardHint"),
			previous: t("questionPanel.previousButton"),
			unanswered: t("questionPanel.unansweredButton"),
			responseFailed: t("questionPanel.responseFailed"),
			progress: (current, total, answered) => t("questionPanel.progress", { current, total, answered }),
			cancel: t("common:actions.cancel"),
			next: t("questionPanel.nextButton"),
			submit: t("questionPanel.submitButton"),
			multiSelectHint: t("questionPanel.multiSelectHint"),
			otherOption: t("questionPanel.otherOption"),
			otherPlaceholder: t("questionPanel.otherPlaceholder"),
		}),
		[t],
	);

	return { labels, onSubmitAnswers, onCancel };
}
