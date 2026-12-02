import type { ChatConversationItem } from "@shared/store/atoms";

export function findSearchFocusMessage(messages: readonly ChatConversationItem[], entryId: string) {
	return messages.find(
		(message) =>
			message.entryId === entryId || (message.kind === "agent" && message.additionalEntryIds?.includes(entryId)),
	);
}
