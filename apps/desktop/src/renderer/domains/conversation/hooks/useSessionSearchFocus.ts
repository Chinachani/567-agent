import { type ChatConversationItem, type SessionSearchFocus, sessionSearchFocusAtom } from "@shared/store/atoms";
import { useAtom } from "jotai";
import { useCallback, useMemo, useState } from "react";
import { findSearchFocusMessage } from "../services/session-search-focus";

export function useSessionSearchFocus(
	messages: readonly ChatConversationItem[],
	sessionPath: string | null | undefined,
	runtimeId: string | null | undefined,
) {
	const [pending, setPending] = useAtom(sessionSearchFocusAtom);
	const request =
		runtimeId !== undefined && pending?.sessionPath === sessionPath && pending?.runtimeId === runtimeId
			? pending
			: null;
	const [dispatched, setDispatched] = useState<SessionSearchFocus | null>(null);
	// A tail preview may not contain the hit. Leave the viewport on its normal path until the row exists.
	const message = useMemo(
		() => (request ? findSearchFocusMessage(messages, request.entryId) : undefined),
		[messages, request],
	);
	const onScrollDispatched = useCallback(() => setDispatched(request), [request]);
	const onFocused = useCallback(
		() => setPending((current) => (current === request ? null : current)),
		[request, setPending],
	);
	const messageId = message?.id;
	const row = useMemo(
		() => (messageId && request === dispatched ? { messageId, onFocused } : null),
		[dispatched, messageId, onFocused, request],
	);
	return {
		targetKey: request !== dispatched && message ? (message.entryId ?? message.id) : undefined,
		onScrollDispatched,
		row,
	};
}
