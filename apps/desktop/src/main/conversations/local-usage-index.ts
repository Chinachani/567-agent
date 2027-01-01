import { stat } from "node:fs/promises";
import type { HistoryEntry, RuntimeSessionFileHistoryReader } from "@567agent/runtime-core";
import type {
	LocalUsageCallDetail,
	LocalUsageMonth,
	LocalUsageRow,
	LocalUsageSnapshot,
} from "../../shared/local-usage-log.js";
import { localUsageCallId, MAX_USAGE_SESSION_BYTES, projectLocalUsageCallDetail } from "./local-usage-detail.js";
import {
	addMonth,
	appendUsageRow,
	createUsageSummary,
	isAssistantError,
	MAX_USAGE_ROWS,
	summarizeUsageHistory,
	trimUsageRows,
	type UsageSummary,
} from "./local-usage-summary.js";
import {
	type FileStamp,
	fileStamp,
	type NativeSessionJournalCursor,
	readNativeSessionJournal,
	sameStamp,
} from "./native-session-journal-cursor.js";

const MAX_USAGE_SNAPSHOT_BYTES = 128 * 1024 ** 2;
const MAX_CACHED_ENTRY_ID_BYTES = 4 * 1024 ** 2;

interface FileUsage {
	summary: UsageSummary;
	incomplete?: boolean;
	cursor?: NativeSessionJournalCursor;
	previousWasAssistantError?: boolean;
}

interface IndexedFile extends FileUsage {
	stamp: FileStamp;
}

export type LocalUsageIndex = ReadonlyMap<string, IndexedFile>;

export interface LocalUsageIndexedSnapshot {
	snapshot: LocalUsageSnapshot;
	index: LocalUsageIndex;
}

async function readUsageJournal(
	path: string,
	stamp: FileStamp,
	previous?: IndexedFile,
): Promise<FileUsage | undefined> {
	let summary = createUsageSummary();
	let previousWasAssistantError = false;
	const journal = await readNativeSessionJournal(
		path,
		stamp,
		previous?.cursor,
		(appending) => {
			if (appending && previous) {
				summary = createUsageSummary(previous.summary);
				previousWasAssistantError = previous.previousWasAssistantError ?? false;
			}
			return (entry) => {
				appendUsageRow(summary, path, entry, previousWasAssistantError);
				previousWasAssistantError = isAssistantError(entry);
			};
		},
		false,
		MAX_USAGE_SESSION_BYTES,
	);
	if (!journal) return undefined;
	trimUsageRows(summary);
	return { ...journal, summary, previousWasAssistantError };
}

export async function collectLocalUsage(
	sessions: readonly { path: string; name: string }[],
	previous: LocalUsageIndex | undefined,
	reader: RuntimeSessionFileHistoryReader,
): Promise<LocalUsageIndexedSnapshot> {
	const rows: LocalUsageSnapshot["rows"] = [];
	const index = new Map<string, IndexedFile>();
	let partial = false;
	let trimmed = false;
	let cachedRows = 0;
	const months = new Map<number, LocalUsageMonth>();
	let bytes = 0;
	let cachedEntryIdBytes = 0;
	for (const { path, name } of sessions) {
		try {
			const info = await stat(path, { bigint: true });
			const stamp = fileStamp(info);
			if (!info.isFile() || bytes + stamp.size > MAX_USAGE_SNAPSHOT_BYTES) {
				partial = true;
				continue;
			}
			// Count logical file sizes even on cache hits, preserving the existing snapshot scope.
			bytes += stamp.size;
			const cached = previous?.get(path);
			let usage: IndexedFile;
			if (stamp.ino && cached && sameStamp(stamp, cached.stamp)) {
				usage = cached;
			} else {
				const journal = await readUsageJournal(path, stamp, cached);
				// Recheck the path before reopening it through the compatibility reader.
				if (
					!journal &&
					(stamp.size > MAX_USAGE_SESSION_BYTES ||
						!sameStamp(stamp, fileStamp(await stat(path, { bigint: true }))))
				) {
					partial = true;
					continue;
				}
				const result = journal ?? { summary: summarizeUsageHistory(path, reader.read(path).history) };
				if (!sameStamp(stamp, fileStamp(await stat(path, { bigint: true })))) {
					partial = true;
					continue;
				}
				usage = { ...result, stamp };
			}
			if (stamp.ino && cachedRows + usage.summary.rows.length <= MAX_USAGE_ROWS * 2) {
				cachedRows += usage.summary.rows.length;
				const cursorBytes = usage.cursor?.state.entryIdBytes ?? 0;
				if (cachedEntryIdBytes + cursorBytes <= MAX_CACHED_ENTRY_ID_BYTES) {
					cachedEntryIdBytes += cursorBytes;
					index.set(path, usage);
				} else {
					index.set(path, { ...usage, cursor: undefined });
				}
			}
			partial ||= usage.summary.partial || usage.incomplete === true;
			for (const month of usage.summary.months.values()) addMonth(months, month);
			trimmed ||= Boolean(usage.summary.trimmed);
			const fileRows = usage.summary.rows;
			for (let i = fileRows.length - 1; i >= 0; i--) {
				rows.push({ ...fileRows[i], sessionName: name });
				if (rows.length >= MAX_USAGE_ROWS * 2) {
					rows.sort((a, b) => b.timestamp - a.timestamp);
					rows.length = MAX_USAGE_ROWS;
					trimmed = true;
				}
			}
		} catch {
			partial = true;
		}
	}
	// Session ordering alone cannot tell which calls are most recent across files.
	rows.sort((a, b) => b.timestamp - a.timestamp);
	return {
		snapshot: {
			rows: rows.slice(0, MAX_USAGE_ROWS),
			partial: partial || trimmed || rows.length > MAX_USAGE_ROWS,
			...(months.size ? { months: [...months.values()], annualPartial: partial } : {}),
		},
		index,
	};
}

/** Long journals and torn tails use the same bounded branch projection as the list.
 * Keep only the preceding user entry and the requested detail, never the whole history. */
export async function readJournalUsageDetail(
	path: string,
	row: LocalUsageRow,
): Promise<LocalUsageCallDetail | null | undefined> {
	const info = await stat(path, { bigint: true });
	const stamp = fileStamp(info);
	if (!info.isFile() || stamp.size > MAX_USAGE_SNAPSHOT_BYTES) return undefined;
	let user: HistoryEntry | undefined;
	let detail: LocalUsageCallDetail | null = null;
	const result = await readNativeSessionJournal(
		path,
		stamp,
		undefined,
		() => (entry) => {
			if (entry.type === "message" && entry.message.role === "user") user = entry;
			if (
				(entry.type === "message" || entry.type === "error") &&
				localUsageCallId(row.sessionId, entry) === row.id
			) {
				detail = projectLocalUsageCallDetail(row, user ? [user, entry] : [entry]);
			}
		},
		stamp.size <= MAX_USAGE_SESSION_BYTES,
		MAX_USAGE_SESSION_BYTES,
	);
	if (!result || !sameStamp(stamp, fileStamp(await stat(path, { bigint: true })))) return undefined;
	return detail;
}
