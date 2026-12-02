import type { HistoryEntry } from "@567agent/runtime-core";
import { sanitizeRuntimeErrorMessage } from "@567agent/runtime-desktop";
import type { LocalUsageCallDetail, LocalUsageCallText, LocalUsageRow } from "../../shared/local-usage-log.js";
import { visibleSessionMessageText } from "./session-search-text.js";

export const MAX_USAGE_SESSION_BYTES = 16 * 1024 ** 2;
const MAX_TEXT_LENGTH = 32 * 1024;

type UsageHistoryEntry = Extract<HistoryEntry, { type: "message" | "error" }>;

export function localUsageCallId(session: string, entry: UsageHistoryEntry, index?: number): string {
	return JSON.stringify([session, entry.type, entry.entryId || index]);
}

function preview(text: string): LocalUsageCallText | undefined {
	if (!text.trim()) return undefined;
	return { text: text.slice(0, MAX_TEXT_LENGTH), truncated: text.length > MAX_TEXT_LENGTH };
}

/** The history reader projects one branch. Match its stable entry before looking back for visible context. */
export function projectLocalUsageCallDetail(
	row: LocalUsageRow,
	history: readonly HistoryEntry[],
): LocalUsageCallDetail | null {
	const index = history.findIndex((entry) => {
		if (entry.type !== "message" && entry.type !== "error") return false;
		if (!entry.entryId || localUsageCallId(row.sessionId, entry) !== row.id) return false;
		return entry.type === "message"
			? entry.message.role === "assistant" && entry.message.timestamp === row.timestamp
			: entry.origin === "provider" && Date.parse(entry.timestamp) === row.timestamp;
	});
	const entry = history[index];
	if (!entry || (entry.type !== "message" && entry.type !== "error")) return null;

	let userMessage: LocalUsageCallText | undefined;
	for (let previous = index - 1; previous >= 0; previous--) {
		const candidate = history[previous];
		if (candidate.type === "message" && candidate.message.role === "user") {
			userMessage = preview(visibleSessionMessageText(candidate.message.content, "user"));
			break;
		}
	}
	if (entry.type === "error") return { userMessage, error: sanitizeRuntimeErrorMessage(entry.message) };
	if (entry.message.role !== "assistant") return null;
	return {
		userMessage,
		reply: preview(visibleSessionMessageText(entry.message.content, "assistant")),
		error:
			entry.message.stopReason === "error" && entry.message.errorMessage
				? sanitizeRuntimeErrorMessage(entry.message.errorMessage)
				: undefined,
	};
}
