import { stat } from "node:fs/promises";
import type { HistoryEntry, RuntimeSessionFileHistoryReader } from "@567agent/runtime-core";
import type { LocalUsageCallDetail, LocalUsageRow, LocalUsageSnapshot } from "../../shared/local-usage-log.js";
import { MAX_USAGE_SESSION_BYTES, projectLocalUsageCallDetail } from "./local-usage-detail.js";
import {
	appendUsageRow,
	isAssistantError,
	MAX_USAGE_ROWS,
	summarizeUsageHistory,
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
	const summary: UsageSummary = { rows: [], partial: false };
	let previousWasAssistantError = false;
	const journal = await readNativeSessionJournal(path, stamp, previous?.cursor, (appending) => {
		if (appending && previous) {
			summary.rows = [...previous.summary.rows];
			summary.partial = previous.summary.partial;
			previousWasAssistantError = previous.previousWasAssistantError ?? false;
		}
		return (entry) => {
			appendUsageRow(summary, path, entry, previousWasAssistantError);
			previousWasAssistantError = isAssistantError(entry);
		};
	});
	if (!journal) return undefined;
	summary.rows = summary.rows.slice(-MAX_USAGE_ROWS);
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
	let bytes = 0;
	let cachedEntryIdBytes = 0;
	for (const { path, name } of sessions) {
		try {
			const info = await stat(path, { bigint: true });
			const stamp = fileStamp(info);
			if (!info.isFile() || stamp.size > MAX_USAGE_SESSION_BYTES || bytes + stamp.size > MAX_USAGE_SNAPSHOT_BYTES) {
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
				if (!journal && !sameStamp(stamp, fileStamp(await stat(path, { bigint: true })))) {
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
			if (stamp.ino) {
				const cursorBytes = usage.cursor?.state.entryIdBytes ?? 0;
				if (cachedEntryIdBytes + cursorBytes <= MAX_CACHED_ENTRY_ID_BYTES) {
					cachedEntryIdBytes += cursorBytes;
					index.set(path, usage);
				} else {
					index.set(path, { ...usage, cursor: undefined });
				}
			}
			partial ||= usage.summary.partial || usage.incomplete === true;
			const fileRows = usage.summary.rows;
			for (let i = fileRows.length - 1; i >= 0; i--) {
				rows.push({ ...fileRows[i], sessionName: name });
				if (rows.length === MAX_USAGE_ROWS) return { snapshot: { rows, partial: true }, index };
			}
		} catch {
			partial = true;
		}
	}
	return { snapshot: { rows, partial }, index };
}

/** The list can expose complete rows during an in-progress native append. Keep those rows inspectable. */
export async function readIncompleteUsageDetail(
	path: string,
	row: LocalUsageRow,
): Promise<LocalUsageCallDetail | null | undefined> {
	const info = await stat(path, { bigint: true });
	const stamp = fileStamp(info);
	if (!info.isFile() || stamp.size > MAX_USAGE_SESSION_BYTES) return undefined;
	const history: HistoryEntry[] = [];
	const result = await readNativeSessionJournal(path, stamp, undefined, () => (entry) => history.push(entry), true);
	if (!result || !sameStamp(stamp, fileStamp(await stat(path, { bigint: true })))) return undefined;
	return projectLocalUsageCallDetail(row, history);
}
