import type { HistoryEntry } from "@567agent/runtime-core";
import type { LocalUsageMonth, LocalUsageRow } from "../../shared/local-usage-log.js";
import { localUsageCallId } from "./local-usage-detail.js";

export const MAX_USAGE_ROWS = 5000;

type UsageRow = Omit<LocalUsageRow, "sessionName">;

export interface UsageSummary {
	rows: UsageRow[];
	months: Map<number, LocalUsageMonth>;
	trimmed?: boolean;
	partial: boolean;
}

export function isAssistantError(entry: HistoryEntry | undefined): boolean {
	return entry?.type === "message" && entry.message.role === "assistant" && entry.message.stopReason === "error";
}

function count(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function createUsageSummary(previous?: UsageSummary): UsageSummary {
	return {
		rows: previous?.rows.slice() ?? [],
		months: new Map(previous?.months),
		trimmed: previous?.trimmed,
		partial: previous?.partial ?? false,
	};
}

export function addMonth(months: Map<number, LocalUsageMonth>, value: LocalUsageMonth) {
	const key = value.year * 12 + value.month;
	const before = months.get(key);
	months.set(
		key,
		before
			? {
					year: value.year,
					month: value.month,
					calls: before.calls + value.calls,
					tokens: before.tokens + value.tokens,
					reportedCalls: before.reportedCalls + value.reportedCalls,
					estimatedCalls: before.estimatedCalls + value.estimatedCalls,
					estimatedCostUsd: before.estimatedCostUsd + value.estimatedCostUsd,
				}
			: value,
	);
}

export function trimUsageRows(summary: UsageSummary) {
	if (summary.rows.length <= MAX_USAGE_ROWS) return;
	summary.trimmed = true;
	summary.rows.sort((a, b) => a.timestamp - b.timestamp);
	summary.rows = summary.rows.slice(-MAX_USAGE_ROWS);
}

function recordUsage(summary: UsageSummary, row: UsageRow) {
	const date = new Date(row.timestamp);
	if (!Number.isFinite(date.getTime())) {
		summary.partial = true;
		return;
	}
	const tokens = row.total ?? (row.input ?? 0) + (row.output ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0);
	addMonth(summary.months, {
		year: date.getFullYear(),
		month: date.getMonth(),
		calls: 1,
		tokens,
		reportedCalls: tokens > 0 ? 1 : 0,
		estimatedCalls: row.estimatedCostUsd === undefined ? 0 : 1,
		estimatedCostUsd: row.estimatedCostUsd ?? 0,
	});
	summary.rows.push(row);
	if (summary.rows.length >= 2 * MAX_USAGE_ROWS) trimUsageRows(summary);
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
		recordUsage(summary, {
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
			recordUsage(summary, {
				id: localUsageCallId(path, entry, index),
				sessionId: path,
				timestamp,
				model: entry.details?.modelId ?? "",
				provider: entry.details?.provider ?? "",
				status: "error",
			});
	}
}

export function summarizeUsageHistory(path: string, history: readonly HistoryEntry[]): UsageSummary {
	const summary = createUsageSummary();
	for (const [index, entry] of history.entries()) {
		appendUsageRow(summary, path, entry, isAssistantError(history[index - 1]), index);
	}
	trimUsageRows(summary);
	return summary;
}
