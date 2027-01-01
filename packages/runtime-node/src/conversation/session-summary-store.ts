import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { SessionHistoryInfo } from "@567agent/runtime-core";

const VERSION = 1;
const MAX_ENTRIES = 4096;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_SUMMARY_CHARS = 4096;

// Paths come from the current directory listing. Older journals without a cwd
// must inherit the caller's project on every read, including cache hits.
export type SessionSummary = Omit<SessionHistoryInfo, "path" | "cwd"> & { cwd?: string };
interface Entry {
	readonly identity: string;
	readonly info: SessionSummary;
}
type Summaries = Map<string, Entry>;

export function fileIdentity(stats: BigIntStats): string {
	return [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(":");
}

export function cacheable(info: SessionSummary): boolean {
	return (
		info.firstMessage.length + (info.name?.length ?? 0) <= MAX_SUMMARY_CHARS &&
		(info.lastMessagePreview?.length ?? 0) <= 120 &&
		[info.id, info.agentId, info.cwd, info.parentSessionPath, info.parentEntryId].every(
			(value) => !value || value.length <= MAX_SUMMARY_CHARS,
		)
	);
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validEntry(value: unknown): value is Entry {
	if (!record(value) || typeof value.identity !== "string" || !record(value.info)) return false;
	const info = value.info;
	return (
		typeof info.id === "string" &&
		typeof info.firstMessage === "string" &&
		Number.isFinite(info.modifiedAt) &&
		[info.name, info.agentId, info.cwd, info.lastMessagePreview, info.parentSessionPath, info.parentEntryId].every(
			(field) => field === undefined || typeof field === "string",
		) &&
		Object.keys(info).every((key) =>
			[
				"id",
				"firstMessage",
				"modifiedAt",
				"name",
				"agentId",
				"cwd",
				"lastMessagePreview",
				"parentSessionPath",
				"parentEntryId",
			].includes(key),
		)
	);
}

function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

// Desktop creates fresh catalogs as project roots change. Bound the shared LRU
// by total retained summaries, not the number of project directories.
const memory = new Map<string, { stamp?: string; entries: Summaries }>();
let retained = 0;
const pending = new Map<string, Promise<void>>();

function remember(key: string, entries: Summaries, stamp?: string) {
	retained -= memory.get(key)?.entries.size ?? 0;
	memory.delete(key);
	if (!entries.size || entries.size > MAX_ENTRIES) return;
	memory.set(key, { entries, stamp });
	retained += entries.size;
	while (retained > MAX_ENTRIES) {
		const oldest = memory.keys().next().value;
		if (oldest === undefined) break;
		retained -= memory.get(oldest)!.entries.size;
		memory.delete(oldest);
	}
}

async function load(key: string, path: string | undefined) {
	const previous = memory.get(key);
	if (!path) return previous;
	try {
		if (!(await lstat(dirname(path))).isDirectory()) return;
		const stats = await lstat(path, { bigint: true });
		if (!stats.isFile() || stats.size > MAX_BYTES) return;
		const stamp = fileIdentity(stats);
		if (previous?.stamp === stamp) return previous;
		const data: unknown = JSON.parse(await readFile(path, "utf8"));
		if (
			!record(data) ||
			data.version !== VERSION ||
			!Array.isArray(data.sessions) ||
			data.sessions.length > MAX_ENTRIES
		)
			return;
		if (data.checksum !== digest(key + JSON.stringify(data.sessions))) return;
		const entries: Summaries = new Map();
		for (const entry of data.sessions) {
			if (!validEntry(entry) || !cacheable(entry.info) || entries.has(entry.info.id)) return;
			entries.set(entry.info.id, entry);
		}
		return { entries, stamp };
	} catch {
		return undefined;
	}
}

async function save(key: string, path: string, entries: Summaries) {
	if (entries.size) await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	if (!(await lstat(dirname(path))).isDirectory()) return;
	if (!entries.size) {
		await rm(path, { force: true });
		return;
	}
	const sessions = [...entries.values()];
	const checksum = digest(key + JSON.stringify(sessions));
	const content = JSON.stringify({ version: VERSION, sessions, checksum });
	if (Buffer.byteLength(content) > MAX_BYTES) {
		await rm(path, { force: true });
		return;
	}
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
		await rename(temporary, path);
		return fileIdentity(await lstat(path, { bigint: true }));
	} finally {
		await rm(temporary, { force: true });
	}
}

// Serialize scans and eviction for the same directory so a slow scan cannot
// republish a removed session after deleteSessionArtifacts has returned.
export async function withSessionSummaries<T>(
	sessionDir: string,
	cacheDir: string | undefined,
	update: (entries: Summaries) => Promise<T>,
): Promise<T> {
	const dir = resolve(sessionDir);
	const path = cacheDir ? resolve(cacheDir, `${digest(dir)}.json`) : undefined;
	const key = path ?? dir;
	const previous = pending.get(key);
	let release!: () => void;
	const done = new Promise<void>((resolve) => {
		release = resolve;
	});
	pending.set(key, done);
	try {
		await previous;
		const loaded = await load(key, path);
		const entries = new Map(loaded?.entries);
		const result = await update(entries);
		while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
		let stamp = loaded?.stamp;
		const changed =
			entries.size !== (loaded?.entries.size ?? 0) ||
			Array.from(entries).some(([id, entry]) => loaded?.entries.get(id) !== entry);
		if (path && changed) {
			// A read-only, missing or damaged cache must never hide live history.
			stamp = await save(key, path, entries).catch(() => undefined);
		}
		remember(key, entries, stamp);
		return result;
	} finally {
		release();
		if (pending.get(key) === done) pending.delete(key);
	}
}
