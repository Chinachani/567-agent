import { MessageFeedNavigationRecipe } from "@shared/components/message-feed/MessageFeedNavigationRecipe";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { buildMessageNavigationTurns, MESSAGE_NAVIGATION_MIN_TURNS } from "./messageNavigationModel";
import type { ChatConversationItem } from "./types";

export function MessageTimeline({
	activeMessageIndex,
	messages,
	onNavigate,
}: {
	activeMessageIndex: number;
	messages: readonly ChatConversationItem[];
	onNavigate: (messageIndex: number) => void;
}): JSX.Element | null {
	const { t, i18n } = useTranslation("chat");
	const locale = i18n.resolvedLanguage ?? i18n.language;
	const turns = useMemo(() => buildMessageNavigationTurns(messages), [messages]);
	const labels = useMemo(() => {
		const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
		const timeFormat = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
		return {
			open: t("messageList.navigation.open"),
			title: t("messageList.navigation.title"),
			count: (count: number) => t("messageList.navigation.count", { count }),
			noResults: t("messageList.navigation.noResults"),
			close: t("messageList.navigation.close"),
			searchPlaceholder: t("messageList.navigation.searchPlaceholder"),
			searchLabel: t("messageList.navigation.searchLabel"),
			jumpTo: (preview: string) => t("messageList.navigation.jumpTo", { preview }),
			emptyRequest: t("messageList.navigation.emptyUser"),
			formatDay: (day: number) => dayFormat.format(day),
			formatTime: (timestamp: number) => timeFormat.format(timestamp),
			dayDetails: (count: number, timeRange: string) => t("messageList.navigation.dayDetails", { count, timeRange }),
			viewDay: (date: string, count: number) => t("messageList.navigation.viewDay", { date, count }),
		};
	}, [locale, t]);
	if (turns.length < MESSAGE_NAVIGATION_MIN_TURNS) return null;
	return (
		<MessageFeedNavigationRecipe
			activeItemIndex={activeMessageIndex}
			turns={turns}
			onNavigate={onNavigate}
			labels={labels}
		/>
	);
}
