import type { HistoryEntry } from "@567agent/runtime-core";
import {
	applyConversationDocumentCommand,
	applyStoredEventToConversationDocument,
	type ConversationDocument,
	type ConversationDocumentEntry,
	conversationDocumentEntryPersistence,
	createEmptyConversationDocument,
	projectConversationDocumentHistory,
} from "@567agent/runtime-core/conversation";
import {
	CONVERSATION_SCHEMA_VERSION,
	isConversationDocumentOperationRecord,
	isConversationFileHeader,
	isStoredSessionEvent,
	readConversationEventRecord,
} from "@567agent/runtime-storage/conversation";
export interface NativeSessionJournalState {
	journalVersion: number;
	revision: number;
	activeLeafId: string | null;
	entryIds: ReadonlySet<string>;
	entryIdBytes: number;
}

function placeholder(id: string, parentId: string | null): ConversationDocumentEntry {
	return { type: "custom", customType: "index-ancestor", id, parentId, timestamp: "" };
}

/** Replay only records that extend the active branch. Everything else uses the full history reader. */
export function replayNativeSessionJournal(
	sessionId: string,
	completeBytes: Buffer,
	previous: NativeSessionJournalState | undefined,
	visitHistory: (entry: HistoryEntry) => void,
): NativeSessionJournalState | undefined {
	const lines = completeBytes.toString("utf8", 0, completeBytes.length - 1).split("\n");
	let document = createEmptyConversationDocument({ sessionId, createdAt: 0 });
	let firstRecord = 0;
	if (previous) {
		document = {
			...document,
			journalVersion: previous.journalVersion,
			revision: previous.revision,
			activeLeafId: previous.activeLeafId,
		};
	} else {
		const header: unknown = JSON.parse(lines[0]);
		if (
			completeBytes.indexOf(10) >= 64 * 1024 ||
			!isConversationFileHeader(header) ||
			header.schemaVersion !== CONVERSATION_SCHEMA_VERSION ||
			header.sessionId !== sessionId
		)
			return undefined;
		firstRecord = 1;
	}

	const entryIds = new Set(previous?.entryIds);
	let entryIdBytes = previous?.entryIdBytes ?? 0;
	for (let index = firstRecord; index < lines.length; index++) {
		const record: unknown = JSON.parse(lines[index]);
		const result = replayRecord(document, record, entryIds);
		if (!result) return undefined;
		const entry = result.entries.at(-1);
		if (entry && result.activeLeafId !== document.activeLeafId) {
			if (!entry.id || entryIds.has(entry.id)) return undefined;
			entryIds.add(entry.id);
			entryIdBytes += entry.id.length * 2 + 32;
			// The old branch is already indexed. The runtime still decides whether this new node
			// produces a history entry, including continuations, markers and provider failures.
			const history = projectConversationDocumentHistory({ ...result, entries: [{ ...entry, parentId: null }] });
			for (const historyEntry of history) visitHistory(historyEntry);
		}
		document = { ...result, entries: [] };
	}
	return {
		journalVersion: document.journalVersion,
		revision: document.revision,
		activeLeafId: document.activeLeafId,
		entryIds,
		entryIdBytes,
	};
}

function replayRecord(
	document: ConversationDocument,
	value: unknown,
	entryIds: ReadonlySet<string>,
): ConversationDocument | undefined {
	const leaf = document.activeLeafId;
	if (isConversationDocumentOperationRecord(value)) {
		const { command, revision } = value;
		switch (command.type) {
			case "message.append":
			case "custom.append":
			case "session.name.set":
			case "entry.label.set":
				break;
			case "branch_summary.append":
				if (command.parentId !== leaf) return undefined;
				break;
			default:
				return undefined;
		}
		const target = command.type === "entry.label.set" ? command.targetId : undefined;
		const result = applyConversationDocumentCommand(withAncestors(document, entryIds, target), command, revision);
		return result.changed ? result.document : undefined;
	}

	const record = readConversationEventRecord(value);
	if (record?.schemaVersion !== CONVERSATION_SCHEMA_VERSION || !isStoredSessionEvent(record.event)) return undefined;
	const { event, sequence, documentEntry } = record;
	if ((documentEntry !== null) !== (conversationDocumentEntryPersistence(event) === "reference")) return undefined;
	if (documentEntry && documentEntry.parentId !== leaf) return undefined;
	const firstKept =
		event.type === "context.compacted" && "firstKeptEntryId" in event.record
			? event.record.firstKeptEntryId
			: undefined;
	return applyStoredEventToConversationDocument(
		withAncestors(document, entryIds, firstKept),
		event,
		sequence,
		documentEntry ?? undefined,
	);
}

// All known IDs belong to the active linear branch. Provide the runtime with only the
// ancestors referenced by this record, so it can validate and apply each append in constant space.
function withAncestors(
	document: ConversationDocument,
	entryIds: ReadonlySet<string>,
	ancestor?: string,
): ConversationDocument {
	const leaf = document.activeLeafId;
	const parent = ancestor !== undefined && ancestor !== leaf && entryIds.has(ancestor) ? ancestor : null;
	const entries = parent === null ? [] : [placeholder(parent, null)];
	if (leaf !== null) entries.push(placeholder(leaf, parent));
	return { ...document, entries };
}
