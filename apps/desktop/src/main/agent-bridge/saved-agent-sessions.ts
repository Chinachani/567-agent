import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LocalAgentClientId } from "@567agent/agent-bridge";
import { atomicWriteJSONAsync } from "@567agent/toolkit/atomic-write";
import { z } from "zod";
import { isMissing } from "./session-files.js";

const threadId = z.string().min(1).max(512);
const source = z.enum(["acp", "opencode", "antigravity-cli", "antigravity", "antigravity-insiders"]);
const entry = z.object({ threadId, source: source.optional(), forkedFrom: threadId.optional() });
const document = z.object({ version: z.literal(1), sessions: z.array(entry) });
export type SavedAgentSession = z.infer<typeof entry>;

export class SavedAgentSessions {
	private writes = Promise.resolve();

	constructor(private readonly root: string) {}

	async list(client: LocalAgentClientId, key: string): Promise<readonly SavedAgentSession[]> {
		const raw = await readFile(this.path(client, key), "utf8").catch((error: unknown) => {
			if (!isMissing(error)) throw error;
		});
		return raw === undefined ? [] : document.parse(JSON.parse(raw)).sessions;
	}

	set(client: LocalAgentClientId, key: string, item: SavedAgentSession, save: boolean): Promise<void> {
		const write = this.writes.then(async () => {
			const current = await this.list(client, key);
			const same = (candidate: SavedAgentSession) =>
				candidate.threadId === item.threadId && candidate.source === item.source;
			const existing = current.find(same);
			if ((existing && save && !item.forkedFrom) || (!existing && !save)) return;
			const rest = current.filter((candidate) => !same(candidate));
			const sessions = save ? [entry.parse(item), ...rest] : rest;
			const path = this.path(client, key);
			await mkdir(dirname(path), { recursive: true, mode: 0o700 });
			await atomicWriteJSONAsync(path, { version: 1, sessions });
		});
		this.writes = write.catch(() => undefined);
		return write;
	}

	private path(client: LocalAgentClientId, key: string): string {
		return join(this.root, client === "codex" ? "saved-codex-sessions" : "saved-agent-sessions", `${key}.json`);
	}
}
