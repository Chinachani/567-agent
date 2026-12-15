import type { HistoryEntry } from "@567agent/runtime-core";
import type { LocalUsageRow } from "../../shared/local-usage-log.js";
import { localUsageCallId } from "./local-usage-detail.js";

export const MAX_USAGE_ROWS = 5000;

type UsageRow = Omit<LocalUsageRow, "sessionName">;

export interface UsageSummary {
	rows: UsageRow[];
	partial: boolean;
}

export function isAssistantError(entry: HistoryEntry | undefined): boolean {
	return entry?.type === "message" && entry.message.role === "assistant" && entry.message.stopReason === "error";
}

function count(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function appendUsageRow(
	summary: UsageSummary,
	path: string,
	entry: HistoryEntry,
	previousWasAssistantError: boolean,
	index?: number,
): void {
	if (entry.type === "message" && entry.message.role === "assistant") {
		const message = entry.message;
		const usage = message.usage;
		if (!Number.isFinite(message.timestamp)) {
			summary.partial = true;
			return;
		}
		const total = count(usage?.totalTokens);
		const parts = [usage?.input, usage?.output, usage?.cacheRead, usage?.cacheWrite];
		const observed = (total ?? 0) > 0 || parts.some((value) => (count(value) ?? 0) > 0);
		// Models without a price and imported histories also store a zero cost.
		const estimate = count(usage?.cost?.total);
		summary.rows.push({
			id: localUsageCallId(path, entry, index),
			sessionId: path,
			timestamp: message.timestamp,
			provider: message.provider ?? "",
			model: message.model ?? "",
			input: observed ? count(usage?.input) : undefined,
			output: observed ? count(usage?.output) : undefined,
			cacheRead:
				usage?.cacheUsageReporting === "read-only" ||
				usage?.cacheUsageReporting === "read-write" ||
				usage?.cacheRead > 0
					? count(usage.cacheRead)
					: undefined,
			cacheWrite:
				usage?.cacheUsageReporting === "read-write" || usage?.cacheWrite > 0 ? count(usage.cacheWrite) : undefined,
			total: observed
				? total ||
					(parts.every((value) => count(value) !== undefined)
						? parts.reduce((sum, value) => sum + value, 0)
						: undefined)
				: undefined,
			estimatedCostUsd: observed && estimate !== undefined && estimate > 0 ? estimate : undefined,
			durationMs: count(usage?.performance?.durationMs),
			firstTextMs: count(usage?.performance?.firstTextMs),
			status: message.stopReason === "error" ? "error" : message.stopReason === "aborted" ? "aborted" : "success",
		});
	} else if (entry.type === "error" && entry.origin === "provider" && !previousWasAssistantError) {
		const timestamp = Date.parse(entry.timestamp);
		if (Number.isFinite(timestamp))
			summary.rows.push({
				id: localUsageCallId(path, entry, index),
				sessionId: path,
				timestamp,
				model: entry.details?.modelId ?? "",
				provider: entry.details?.provider ?? "",
				status: "error",
			});
	}
	if (summary.rows.length >= 2 * MAX_USAGE_ROWS) summary.rows.splice(0, MAX_USAGE_ROWS);
}

export function summarizeUsageHistory(path: string, history: readonly HistoryEntry[]): UsageSummary {
	const summary: UsageSummary = { rows: [], partial: false };
	for (const [index, entry] of history.entries()) {
		appendUsageRow(summary, path, entry, isAssistantError(history[index - 1]), index);
	}
	summary.rows = summary.rows.slice(-MAX_USAGE_ROWS);
	return summary;
}
