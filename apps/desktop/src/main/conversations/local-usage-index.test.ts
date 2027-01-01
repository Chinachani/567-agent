import { appendFile, mkdtemp, readFile, rename, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessage, type Message, type StopReason } from "@567agent/ai";
import type { StoredSessionEvent } from "@567agent/runtime-core/kernel";
import {
	FileConversationRepository,
	FileConversationRuntimeSessionFileHistoryReader,
	publishConversationSeed,
	resolveConversationFilePath,
} from "@567agent/runtime-node/conversation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_USAGE_SESSION_BYTES, projectLocalUsageCallDetail } from "./local-usage-detail.js";
import { collectLocalUsage, type LocalUsageIndex, readJournalUsageDetail } from "./local-usage-index.js";
import { MAX_USAGE_ROWS, summarizeUsageHistory } from "./local-usage-summary.js";

const sessionId = "用量-session";
const timestamp = 1732900000000;
let root: string;
let path: string;
let repository: FileConversationRepository;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "vetta-local-usage-"));
	path = resolveConversationFilePath(root, sessionId);
	repository = new FileConversationRepository({ rootDir: root });
	await repository.create({ sessionId, createdAt: timestamp });
});

afterEach(async () => {
	vi.restoreAllMocks();
	await repository.close();
	await rm(root, { recursive: true, force: true });
});

function assistant(text: string, time = timestamp, stopReason: StopReason = "stop") {
	const message = createAssistantMessage(
		{ api: "openai-completions", provider: "openai", model: "模型" },
		{
			timestamp: time,
			stopReason,
		},
	);
	message.content = [{ type: "text", text }];
	message.usage = {
		...message.usage,
		input: 12,
		output: 5,
		cacheRead: 10,
		cacheWrite: 0,
		cacheUsageReporting: "read-write",
		totalTokens: 27,
		performance: { durationMs: 200, firstTextMs: 40 },
	};
	return message;
}

function messageEvent(message: Message): StoredSessionEvent {
	return { type: "message.appended", sessionId, turnId: "turn", timestamp: message.timestamp, message };
}

function failure(time: number): StoredSessionEvent {
	return {
		type: "turn.failed",
		sessionId,
		turnId: "turn",
		timestamp: time,
		error: {
			code: "unavailable",
			message: "try again",
			origin: "provider",
			details: { provider: "openai", modelId: "模型" },
		},
	};
}

function refresh(
	index?: LocalUsageIndex,
	reader = new FileConversationRuntimeSessionFileHistoryReader(),
	name = "Fixture",
) {
	return collectLocalUsage([{ path, name }], index, reader);
}

function expectFullProjection(rows: Awaited<ReturnType<typeof refresh>>["snapshot"]["rows"]) {
	const { history } = new FileConversationRuntimeSessionFileHistoryReader().read(path);
	const expected = summarizeUsageHistory(path, history)
		.rows.reverse()
		.map((row) => ({ ...row, sessionName: "Fixture" }));
	expect(rows).toEqual(expected);
}

describe("local usage index", () => {
	it("keeps recorded model estimates separate from default zero costs and private message text", async () => {
		const priced = assistant("private reply");
		priced.usage.cost = { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 };
		await repository.append(sessionId, 0, [messageEvent(priced), messageEvent(assistant("private", timestamp + 1))]);
		const { snapshot } = await refresh();
		expect(snapshot.rows.map((row) => row.estimatedCostUsd)).toEqual([undefined, 0.003]);
		expect(JSON.stringify(snapshot)).not.toContain("private");
	});

	it("reuses unchanged summaries and decodes just complete appended records, keeping call detail and provider-error deduplication", async () => {
		const reader = new FileConversationRuntimeSessionFileHistoryReader();
		await repository.append(sessionId, 0, [
			messageEvent({ role: "user", content: "问候", timestamp }),
			messageEvent(assistant("答复", timestamp + 1, "error")),
		]);
		const first = await refresh(undefined, reader);
		expect(first.snapshot.rows).toHaveLength(1);
		const oldCall = first.snapshot.rows[0];
		expect(oldCall).toMatchObject({ status: "error", total: 27, cacheRead: 10, cacheWrite: 0, firstTextMs: 40 });
		const parse = vi.spyOn(JSON, "parse");
		const unchanged = await refresh(structuredClone(first.index), reader, "Renamed");
		expect(parse).not.toHaveBeenCalled();
		expect(unchanged.snapshot.rows).toEqual([{ ...oldCall, sessionName: "Renamed" }]);
		parse.mockRestore();

		await repository.append(sessionId, 2, [
			failure(timestamp + 2),
			messageEvent(assistant("后续 🐾", timestamp + 3)),
		]);
		const decode = vi.spyOn(JSON, "parse");
		const updated = await refresh(structuredClone(unchanged.index), reader);
		expect(decode.mock.calls.map(([line]) => String(line).match(/"sequence":(\d+)/)?.[1])).toEqual(["3", "4"]);
		decode.mockRestore();
		expect(updated.snapshot.partial).toBe(false);
		expect(updated.snapshot.rows).toHaveLength(2);
		expect(updated.snapshot.rows[1]).toEqual(oldCall);
		expectFullProjection(updated.snapshot.rows);
		const detail = projectLocalUsageCallDetail(updated.snapshot.rows[0], reader.read(path).history);
		expect(detail).toMatchObject({ userMessage: { text: "问候" }, reply: { text: "后续 🐾" } });
	});

	it("keeps the byte watermark before an unfinished UTF-8 record and picks it up once completed", async () => {
		await repository.append(sessionId, 0, [messageEvent(assistant("older"))]);
		const first = await refresh();
		const originalSize = (await stat(path)).size;
		await repository.append(sessionId, 1, [messageEvent(assistant("🧪", timestamp + 1))]);
		const suffix = (await readFile(path)).subarray(originalSize);
		const cut = suffix.indexOf(Buffer.from("🧪")) + 2;
		await truncate(path, originalSize);
		await appendFile(path, suffix.subarray(0, cut));
		const torn = await refresh(first.index);
		expect(torn.snapshot).toEqual({ ...first.snapshot, partial: true, annualPartial: true });
		expect(await refresh(torn.index)).toEqual(torn);
		expect((await refresh()).snapshot).toEqual(torn.snapshot);
		expect(await readJournalUsageDetail(path, torn.snapshot.rows[0])).toMatchObject({ reply: { text: "older" } });
		await appendFile(path, suffix.subarray(cut));
		const complete = await refresh(torn.index);
		expect(complete.snapshot.partial).toBe(false);
		expect(complete.snapshot.rows.map((row) => row.timestamp)).toEqual([timestamp + 1, timestamp]);
		expectFullProjection(complete.snapshot.rows);
	});

	it.each(["same-inode rewrite and growth", "atomic replacement", "truncation"])(
		"rebuilds after %s",
		async (change) => {
			await repository.append(sessionId, 0, [messageEvent(assistant("old"))]);
			const before = await refresh();
			const previous = await readFile(path, "utf8");
			const replacement = previous.replaceAll(String(timestamp), String(timestamp + 1));
			if (change === "same-inode rewrite and growth") {
				const original = await stat(path);
				await writeFile(path, replacement.replace("old", "new and longer"));
				expect((await stat(path)).ino).toBe(original.ino);
			} else if (change === "atomic replacement") {
				await writeFile(`${path}.replacement`, replacement);
				await rename(`${path}.replacement`, path);
			} else {
				await truncate(path, Buffer.byteLength(previous.split("\n")[0]) + 1);
			}
			const updated = await refresh(before.index);
			expect(updated.snapshot.partial).toBe(false);
			expect(updated.snapshot.rows.map((row) => row.timestamp)).toEqual(
				change === "truncation" ? [] : [timestamp + 1],
			);
			expectFullProjection(updated.snapshot.rows);
		},
	);

	it("uses the active branch after an appended leaf change and does not revive its discarded usage", async () => {
		await repository.append(sessionId, 0, [
			messageEvent({ role: "user", content: "question", timestamp }),
			messageEvent(assistant("discarded reply", timestamp + 1)),
		]);
		const first = await refresh();
		expect(first.snapshot.rows).toHaveLength(1);
		await repository.execute(sessionId, 2, { type: "active_leaf.set", entryId: "event-1" });
		const rolledBack = await refresh(first.index);
		expect(rolledBack.snapshot).toEqual({ rows: [], partial: false });
		await repository.append(sessionId, 2, [messageEvent(assistant("replacement", timestamp + 2))]);
		const updated = await refresh(rolledBack.index);
		expect(updated.snapshot.rows.map((row) => row.timestamp)).toEqual([timestamp + 2]);
		expectFullProjection(updated.snapshot.rows);
	});

	it("keeps usage through compaction and attributed message operations that extend the branch", async () => {
		const user = { role: "user", content: "kept question", timestamp } as const;
		await repository.append(sessionId, 0, [messageEvent(user), messageEvent(assistant("older", timestamp + 1))]);
		const before = await refresh();
		await repository.append(sessionId, 2, [
			{
				type: "context.compacted",
				sessionId,
				turnId: "turn",
				timestamp: timestamp + 2,
				record: {
					summary: "summary",
					summaryMessage: user,
					firstKeptEntryId: "event-1",
					tokensBefore: 100,
					reason: "threshold",
				},
			},
		]);
		const message = assistant("attributed reply", timestamp + 3);
		await repository.execute(sessionId, 3, {
			type: "message.append",
			record: {
				kind: "agent",
				id: "reply",
				turnId: "turn",
				timestamp: message.timestamp,
				author: { kind: "agent", id: "agent" },
				message,
			},
		});
		const reader = new FileConversationRuntimeSessionFileHistoryReader();
		const read = vi.spyOn(reader, "read");
		const after = await refresh(before.index, reader);
		expectFullProjection(after.snapshot.rows);
		expect(after.snapshot.rows.map((row) => row.timestamp)).toEqual([timestamp + 3, timestamp + 1]);
		expect(read).not.toHaveBeenCalled();
	});

	it("drops a summary when a complete record is corrupt and rebuilds from repaired bytes", async () => {
		await repository.append(sessionId, 0, [messageEvent(assistant("valid"))]);
		const before = await refresh();
		const originalSize = (await stat(path)).size;
		await appendFile(path, "not JSON\n");
		const broken = await refresh(before.index);
		expect(broken.snapshot).toEqual({ rows: [], partial: true });
		expect(broken.index.size).toBe(0);
		await truncate(path, originalSize);
		expect((await refresh(broken.index)).snapshot).toEqual(before.snapshot);
	});

	it("falls back for seeded sessions and reuses their summaries while unchanged", async () => {
		const { targetPath } = await publishConversationSeed({
			targetRootDir: root,
			targetSessionId: "seeded",
			createdAt: timestamp,
			activeLeafId: "seed-entry",
			entries: [
				{
					type: "message",
					id: "seed-entry",
					parentId: null,
					timestamp: new Date(timestamp).toISOString(),
					message: assistant("seed"),
				},
			],
		});
		const reader = new FileConversationRuntimeSessionFileHistoryReader();
		const read = vi.spyOn(reader, "read");
		const sessions = [{ path: targetPath, name: "Seeded" }];
		const first = await collectLocalUsage(sessions, undefined, reader);
		expect(first.snapshot.rows).toHaveLength(1);
		expect(await collectLocalUsage(sessions, first.index, reader)).toEqual(first);
		expect(read).toHaveBeenCalledExactlyOnceWith(targetPath);
	});

	it("streams long native sessions, appends across years once and still opens recent call details", async () => {
		const firstYear = new Date(2024, 11, 31, 23, 59).getTime();
		const nextYear = new Date(2025, 0, 1).getTime();
		const priced = assistant("priced", firstYear);
		priced.usage.cost.total = 0.5;
		await repository.append(sessionId, 0, [
			messageEvent(priced),
			messageEvent({ role: "user", content: "next question", timestamp: nextYear }),
		]);
		// Legal whitespace keeps the fixture inexpensive to construct while splitting the second record across chunks.
		const lines = (await readFile(path, "utf8")).split("\n");
		lines[1] += " ".repeat(MAX_USAGE_SESSION_BYTES - 8192);
		lines[2] += " ".repeat(8192);
		await writeFile(path, lines.join("\n"));
		const before = await refresh();
		expect(before.snapshot.months).toMatchObject([{ year: 2024, month: 11, calls: 1, estimatedCostUsd: 0.5 }]);
		await repository.append(sessionId, 2, [messageEvent(assistant("new reply", nextYear))]);
		const after = await refresh(structuredClone(before.index));
		expect(after.snapshot.partial).toBe(false);
		expect(after.snapshot.months).toMatchObject([
			{ year: 2024, calls: 1, estimatedCalls: 1 },
			{ year: 2025, month: 0, calls: 1, estimatedCalls: 0, tokens: 27 },
		]);
		expect(await readJournalUsageDetail(path, after.snapshot.rows[0])).toMatchObject({
			userMessage: { text: "next question" },
			reply: { text: "new reply" },
		});
		expect((await refresh()).snapshot).toEqual(after.snapshot);
	}, 20000);

	it("keeps the newest requests across sessions while counting older calls in the annual review", async () => {
		const overLimit = join(root, "large.jsonl");
		const oldest = join(root, "oldest.jsonl");
		const latest = join(root, "latest.jsonl");
		await Promise.all([writeFile(overLimit, ""), writeFile(oldest, ""), writeFile(latest, "")]);
		await truncate(overLimit, MAX_USAGE_SESSION_BYTES + 1);
		const withHistory = (count: number) => ({
			history: Array.from({ length: count }, (_, index) => ({
				type: "message" as const,
				entryId: `entry-${index}`,
				message: assistant("fixture", index),
			})),
		});
		const read = vi.fn((file: string) => withHistory(file === latest ? 2 : MAX_USAGE_ROWS));
		const reader = { canRead: () => true, read };
		const sessions = [
			{ path: overLimit, name: "Oversized" },
			{ path: latest, name: "Latest" },
			{ path: oldest, name: "Oldest" },
		];
		const first = await collectLocalUsage(sessions, undefined, reader);
		expect(first.snapshot.partial).toBe(true);
		expect(first.snapshot.rows).toHaveLength(MAX_USAGE_ROWS);
		expect(first.snapshot.rows.slice(0, 3).map(({ sessionName, timestamp }) => [sessionName, timestamp])).toEqual([
			["Oldest", MAX_USAGE_ROWS - 1],
			["Oldest", MAX_USAGE_ROWS - 2],
			["Oldest", MAX_USAGE_ROWS - 3],
		]);
		expect(first.snapshot.months?.reduce((sum, month) => sum + month.calls, 0)).toBe(MAX_USAGE_ROWS + 2);
		expect(read.mock.calls.flat()).toEqual([latest, oldest]);
		expect(await collectLocalUsage(sessions, first.index, reader)).toEqual(first);
	});
});
