import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { normalizeSearchText, type SessionSearchMessage } from "./session-search-text.js";

const MAX_RECORD_BYTES = 512 * 1024;
const MAX_SHARD_RECORDS = 24;
const indexRecord = z.object({
	version: z.literal(1),
	fingerprint: z.string(),
	messages: z.array(
		z.object({ role: z.enum(["user", "assistant"]), entryId: z.string().optional(), text: z.string() }),
	),
});

/** A disposable local index. Only the current catalog and live file fingerprint may authorize its use. */
export class SessionSearchDiskIndex {
	constructor(private readonly root: string) {}

	async read(path: string, fingerprint: string): Promise<SessionSearchMessage[] | undefined> {
		const { file } = this.location(path);
		try {
			if ((await stat(file)).size > MAX_RECORD_BYTES) return undefined;
			const record = indexRecord.parse(JSON.parse(await readFile(file, "utf8")));
			if (record.fingerprint !== fingerprint) return undefined;
			return record.messages.map((message) => ({ ...message, normalizedText: normalizeSearchText(message.text) }));
		} catch {
			return undefined;
		}
	}

	async write(path: string, fingerprint: string, messages: readonly SessionSearchMessage[]): Promise<void> {
		const { directory, file } = this.location(path);
		try {
			// Avoid serializing very large sessions that are intentionally left uncached on disk.
			if (messages.reduce((size, message) => size + message.text.length + 40, 0) > MAX_RECORD_BYTES) return;
			const raw = JSON.stringify({
				version: 1,
				fingerprint,
				messages: messages.map(({ role, entryId, text }) => ({ role, entryId, text })),
			});
			if (Buffer.byteLength(raw) > MAX_RECORD_BYTES) return;
			await mkdir(directory, { recursive: true, mode: 0o700 });
			const temporary = join(directory, `${randomUUID()}.tmp`);
			try {
				await writeFile(temporary, raw, { flag: "wx", mode: 0o600 });
				await rename(temporary, file);
			} finally {
				await rm(temporary, { force: true }).catch(() => undefined);
			}
			await this.trim(directory);
		} catch {
			// Index failure must not affect a live search or its canonical history.
		}
	}

	private async trim(directory: string): Promise<void> {
		const entries = await readdir(directory);
		const records = entries.filter((name) => /^[0-9a-f]{63}\.json$/.test(name));
		if (records.length <= MAX_SHARD_RECORDS && !entries.some((name) => name.endsWith(".tmp"))) return;
		const stats = await Promise.all(
			entries.map(async (name) => {
				const path = join(directory, name);
				return { name, path, modified: (await stat(path).catch(() => undefined))?.mtimeMs ?? 0 };
			}),
		);
		const evicted = stats
			.filter(({ name }) => /^[0-9a-f]{63}\.json$/.test(name))
			.sort((left, right) => right.modified - left.modified)
			.slice(MAX_SHARD_RECORDS);
		const staleTemporaryFiles = stats.filter(
			({ name, modified }) => /^[0-9a-f-]{36}\.tmp$/.test(name) && Date.now() - modified > 86_400_000,
		);
		await Promise.all([...evicted, ...staleTemporaryFiles].map(({ path }) => rm(path, { force: true })));
	}

	private location(path: string): { directory: string; file: string } {
		const key = createHash("sha256").update(path).digest("hex");
		const directory = join(this.root, key[0]);
		return { directory, file: join(directory, `${key.slice(1)}.json`) };
	}
}
