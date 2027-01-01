import { createHash, type Hash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { type FileHandle, open, stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { HistoryEntry } from "@567agent/runtime-core";
import { resolveSessionIdFromPath } from "@567agent/runtime-node/conversation";
import { type NativeSessionJournalState, replayNativeSessionJournal } from "./native-session-journal.js";

const HASH_READ_BYTES = 64 * 1024;
const MAX_SEARCH_JOURNAL_BYTES = 32 * 1024 ** 2;

export interface FileStamp {
	dev: bigint;
	ino: bigint;
	birthtimeNs: bigint;
	ctimeNs: bigint;
	mtimeNs: bigint;
	size: number;
}

export interface NativeSessionJournalCursor {
	stamp: FileStamp;
	watermark: number;
	digest: string;
	state: NativeSessionJournalState;
}

export async function readSearchableNativeJournal(
	path: string,
	previous: NativeSessionJournalCursor | undefined,
	startProjection: Parameters<typeof readNativeSessionJournal>[3],
): ReturnType<typeof readNativeSessionJournal> {
	const info = await stat(path, { bigint: true });
	if (!info.isFile() || info.size > MAX_SEARCH_JOURNAL_BYTES) return undefined;
	return readNativeSessionJournal(path, fileStamp(info), previous, startProjection);
}

export function fileStamp(info: BigIntStats): FileStamp {
	const { dev, ino, birthtimeNs, ctimeNs, mtimeNs, size } = info;
	return { dev, ino, birthtimeNs, ctimeNs, mtimeNs, size: Number(size) };
}

function sameFile(before: FileStamp, after: FileStamp): boolean {
	return before.dev === after.dev && before.ino === after.ino && before.birthtimeNs === after.birthtimeNs;
}

export function sameStamp(before: FileStamp, after: FileStamp): boolean {
	return (
		sameFile(before, after) &&
		before.size === after.size &&
		before.mtimeNs === after.mtimeNs &&
		before.ctimeNs === after.ctimeNs
	);
}

async function readBytes(file: FileHandle, buffer: Buffer, offset: number, length: number): Promise<void> {
	let read = 0;
	while (read < length) {
		const { bytesRead } = await file.read(buffer, read, length - read, offset + read);
		if (!bytesRead) throw new Error("Session journal changed while reading");
		read += bytesRead;
	}
}

async function hashPrefix(file: FileHandle, length: number): Promise<Hash> {
	const hash = createHash("sha256");
	const buffer = Buffer.allocUnsafe(Math.min(length, HASH_READ_BYTES));
	for (let offset = 0; offset < length; offset += buffer.length) {
		const count = Math.min(length - offset, buffer.length);
		await readBytes(file, buffer, offset, count);
		hash.update(buffer.subarray(0, count));
	}
	return hash;
}

export async function readNativeSessionJournal(
	path: string,
	stamp: FileStamp,
	previous: NativeSessionJournalCursor | undefined,
	startProjection: (appending: boolean) => (entry: HistoryEntry) => void,
	incompleteOnly = false,
	maxChunkBytes = stamp.size,
): Promise<{ incomplete: boolean; cursor: NativeSessionJournalCursor } | undefined> {
	const sessionId = resolveSessionIdFromPath(dirname(path), path);
	if (!sessionId) return undefined;
	const file = await open(path, "r");
	try {
		const opened = await file.stat({ bigint: true });
		if (!opened.isFile() || !sameStamp(stamp, fileStamp(opened)))
			throw new Error("Session journal changed before reading");
		let base: NativeSessionJournalCursor | undefined;
		let hash = createHash("sha256");
		if (stamp.ino && previous && stamp.size > previous.stamp.size && sameFile(previous.stamp, stamp)) {
			// Growth can also come from a truncate and rewrite. Verify the old bytes before
			// reusing any projection, then decode and project only the new records.
			const prefix = await hashPrefix(file, previous.watermark);
			if (prefix.copy().digest("hex") === previous.digest) {
				base = previous;
				hash = prefix;
			}
		}
		const visitHistory = startProjection(base !== undefined);
		let offset = base?.watermark ?? 0;
		let state = base?.state;
		// Only complete records advance the cursor. A record split at a chunk
		// boundary is read again from its start, including any split UTF-8 bytes.
		while (offset < stamp.size) {
			const bytes = Buffer.allocUnsafe(Math.min(maxChunkBytes, stamp.size - offset));
			await readBytes(file, bytes, offset, bytes.length);
			const length = bytes.lastIndexOf(10) + 1;
			const last = offset + bytes.length === stamp.size;
			if (last && incompleteOnly && length === bytes.length) return undefined;
			if (!length) {
				if (!last) return undefined;
				break;
			}
			const complete = bytes.subarray(0, length);
			try {
				state = replayNativeSessionJournal(sessionId, complete, state, visitHistory);
				if (!state) return undefined;
			} catch {
				return undefined;
			}
			offset += length;
			hash.update(complete);
			if (last) break;
		}
		if (!state) return undefined;
		return {
			incomplete: offset !== stamp.size,
			cursor: { stamp, state, watermark: offset, digest: hash.digest("hex") },
		};
	} finally {
		await file.close();
	}
}
