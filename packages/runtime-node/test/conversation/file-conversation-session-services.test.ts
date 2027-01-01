import { existsSync } from "node:fs";
import type * as FileSystem from "node:fs/promises";
import { appendFile, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MessageAppendedEvent, TurnCompletedEvent, TurnStartedEvent } from "@567agent/runtime-core/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ConversationOwnershipConflictError,
	FileConversationOwnershipManager,
	FileConversationRepository,
	FileConversationRuntimeSessionCatalog,
	FileConversationRuntimeSessionFileHistoryReader,
} from "../../src/conversation/index.js";

const temporaryRoots: string[] = [];

const reads = vi.hoisted(() => ({ active: 0, peak: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
	const fs = await importOriginal<typeof FileSystem>();
	return {
		...fs,
		readFile: vi.fn(async (...args: Parameters<typeof fs.readFile>) => {
			reads.active++;
			reads.peak = Math.max(reads.peak, reads.active);
			try {
				return await fs.readFile(...args);
			} finally {
				reads.active--;
			}
		}),
	};
});

afterEach(async () => {
	vi.mocked(readFile).mockClear();
	await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("Greenfield runtime session services", () => {
	it("bounds simultaneous cold reads across current and historical roots", async () => {
		const roots = [];
		for (const rootDir of [await createTemporaryRoot(), await createTemporaryRoot()]) {
			roots.push({ cwd: "project", sessionDir: rootDir });
			const repository = new FileConversationRepository({ rootDir });
			for (let index = 0; index < 12; index++) await repository.create({ sessionId: String(index), createdAt: 1 });
			await repository.close();
		}
		reads.peak = 0;
		expect(await new FileConversationRuntimeSessionCatalog({ roots }).listSessions("project")).toHaveLength(24);
		expect(reads.peak).toBeGreaterThan(1);
		expect(reads.peak).toBeLessThanOrEqual(8);
	});

	it("restores only unchanged summaries after restart and uses the current fallback project", async () => {
		const rootDir = await createTemporaryRoot();
		const summaryCacheDirectory = join(rootDir, "summaries");
		const repository = new FileConversationRepository({ rootDir });
		for (const sessionId of ["stable", "changed", "deleted", "large"]) {
			await repository.create({ sessionId, createdAt: 1, cwd: sessionId === "stable" ? undefined : "original" });
			const text = sessionId === "large" ? "huge private input".repeat(500) : sessionId;
			await repository.append(sessionId, 0, [
				started(sessionId),
				userMessage(sessionId, text),
				assistantMessage(sessionId, "preview"),
				completed(sessionId),
			]);
		}
		const stable = repository.resolveConversationPath("stable");
		const changed = repository.resolveConversationPath("changed");
		const deleted = repository.resolveConversationPath("deleted");
		await repository.close();
		const pinned = new Date(1700000000000);
		await utimes(changed, pinned, pinned);
		const catalog = new FileConversationRuntimeSessionCatalog({ summaryCacheDirectory });
		const before = await catalog.listSessions("first", rootDir);
		expect(before.find((item) => item.id === "stable")).toMatchObject({
			cwd: "first",
			lastMessagePreview: "preview",
		});
		const cache = join(summaryCacheDirectory, (await readdir(summaryCacheDirectory))[0]!);
		if (process.platform !== "win32") expect((await stat(cache)).mode & 0o077).toBe(0);
		expect(await readFile(cache, "utf8")).not.toContain("huge private input");
		await rm(deleted);
		const replacement = join(rootDir, "replacement");
		await writeFile(
			replacement,
			(await readFile(changed, "utf8")).replace('"content":"changed"', '"content":"updated"'),
		);
		await utimes(replacement, pinned, pinned);
		await rename(replacement, changed);
		vi.resetModules();
		const { FileConversationRuntimeSessionCatalog: Restarted } = await import(
			"../../src/conversation/file-conversation-session-services.js"
		);
		vi.mocked(readFile).mockClear();
		const after = await new Restarted({ summaryCacheDirectory }).listSessions("next", rootDir);
		expect(after).toHaveLength(3);
		expect(after).toContainEqual(expect.objectContaining({ path: stable, cwd: "next", firstMessage: "stable" }));
		expect(after).toContainEqual(
			expect.objectContaining({ path: changed, cwd: "original", firstMessage: "updated" }),
		);
		expect(after.find((item) => item.id === "large")?.firstMessage).toHaveLength(9000);
		const pathsRead = vi.mocked(readFile).mock.calls.map(([path]) => path);
		expect(pathsRead).toContain(changed);
		expect(pathsRead).not.toContain(stable);
		expect(await readFile(cache, "utf8")).not.toContain("deleted");
	});

	it("rebuilds corrupt or incompatible indexes, retries unavailable storage and prunes missing roots", async () => {
		const rootDir = await createTemporaryRoot();
		const summaryCacheDirectory = join(await createTemporaryRoot(), "summaries");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "saved", createdAt: 1 });
		await repository.close();
		const catalog = new FileConversationRuntimeSessionCatalog({ summaryCacheDirectory });
		await writeFile(summaryCacheDirectory, "unavailable");
		const expected = await catalog.listSessions("cwd", rootDir);
		expect(expected).toMatchObject([{ id: "saved" }]);
		await rm(summaryCacheDirectory);
		expect(await catalog.listSessions("cwd", rootDir)).toEqual(expected);
		const cache = join(summaryCacheDirectory, (await readdir(summaryCacheDirectory))[0]!);
		const valid = await readFile(cache, "utf8");
		for (const invalid of ["{", '{"version":-1}', valid.replace("saved", "alien")]) {
			await writeFile(cache, invalid);
			expect(await catalog.listSessions("cwd", rootDir)).toEqual(expected);
			expect(await readFile(cache, "utf8")).toBe(valid);
		}
		await rm(rootDir, { recursive: true });
		expect(await catalog.listSessions("cwd", rootDir)).toEqual([]);
		expect(await readdir(summaryCacheDirectory)).toEqual([]);
	});

	it("keeps sidebar ordering based on message activity when a session file is touched while opening", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "older", createdAt: 10, cwd });
		await repository.append("older", 0, [
			started("older", 100),
			userMessage("older", "older question", 110),
			assistantMessage("older", "older answer", 120),
			completed("older", 130),
		]);
		await repository.create({ sessionId: "newer", createdAt: 20, cwd });
		await repository.append("newer", 0, [
			started("newer", 200),
			userMessage("newer", "newer question", 210),
			assistantMessage("newer", "newer answer", 220),
			completed("newer", 230),
		]);
		const olderPath = repository.resolveConversationPath("older");
		await repository.close();

		// Import/resume may rewrite or touch the file without adding a new message. That
		// storage detail must not make a merely opened conversation look newly active.
		const touchedAt = new Date("2030-01-01T00:00:00.000Z");
		await utimes(olderPath, touchedAt, touchedAt);

		const catalog = new FileConversationRuntimeSessionCatalog();
		const sessions = await catalog.listSessions(cwd, rootDir);

		expect(sessions.map(({ id, modifiedAt }) => ({ id, modifiedAt }))).toEqual([
			{ id: "newer", modifiedAt: 220 },
			{ id: "older", modifiedAt: 120 },
		]);
	});

	it("falls back to file modification time when a session has no conversation messages", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "empty", createdAt: 10, cwd });
		const sessionPath = repository.resolveConversationPath("empty");
		await repository.close();
		const touchedAt = new Date("2026-08-27T12:00:00.000Z");
		await utimes(sessionPath, touchedAt, touchedAt);

		const catalog = new FileConversationRuntimeSessionCatalog();
		const [session] = await catalog.listSessions(cwd, rootDir);

		expect(session?.modifiedAt).toBe(touchedAt.getTime());
	});

	it("recovers a fully written publication left behind by an interrupted shutdown", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		const sessionId = "orphaned-publication";
		await repository.create({ sessionId, createdAt: 10, cwd });
		const sessionPath = repository.resolveConversationPath(sessionId);
		await repository.close();
		const temporaryPath = `${sessionPath}.interrupted.publish.tmp`;
		await rename(sessionPath, temporaryPath);

		const catalog = new FileConversationRuntimeSessionCatalog();
		await expect(catalog.listSessions(cwd, rootDir)).resolves.toEqual([
			expect.objectContaining({ id: sessionId, path: sessionPath }),
		]);
		expect(await readdir(rootDir)).toEqual([expect.stringContaining("conversation.jsonl")]);
	});

	it("keeps a session visible when shutdown tears only the final journal record", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		const sessionId = "torn-tail-session";
		await repository.create({ sessionId, createdAt: 10, cwd });
		const sessionPath = repository.resolveConversationPath(sessionId);
		await repository.close();
		await appendFile(sessionPath, '{"recordType":"conversation.event"', "utf8");

		await expect(new FileConversationRuntimeSessionCatalog().listSessions(cwd, rootDir)).resolves.toEqual([
			expect.objectContaining({ id: sessionId, path: sessionPath }),
		]);
		const reopened = new FileConversationRepository({ rootDir });
		await expect(reopened.load(sessionId)).resolves.toMatchObject({ sessionId, version: 0 });
		await reopened.close();
		expect(await readFile(sessionPath, "utf8")).toMatch(/\n$/);
	});

	it("lists, reads, renames and deletes conversation artifacts without exposing storage details", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		const sessionId = "greenfield/session";
		await repository.create({ sessionId, createdAt: 100, agentId: "reviewer" });
		await repository.append(sessionId, 0, [
			started(sessionId),
			userMessage(sessionId, "hello"),
			assistantMessage(sessionId, "world"),
			completed(sessionId),
		]);
		const stored = await repository.load(sessionId);
		await repository.saveSnapshot(sessionId, {
			sessionId,
			version: stored.version,
			messages: stored.messages,
			createdAt: 200,
		});
		const sessionPath = repository.resolveConversationPath(sessionId);
		const snapshotPath = sessionPath.replace(/\.conversation\.jsonl$/, ".snapshot.json");
		await repository.close();
		await writeFile(join(rootDir, "corrupt.conversation.jsonl"), "not-json\n", "utf8");

		const catalog = new FileConversationRuntimeSessionCatalog({
			roots: [{ cwd, sessionDir: rootDir }],
			artifactCleaner: {
				deleteSessionArtifacts: vi.fn(async (deletedSessionId) => {
					expect(deletedSessionId).toBe(sessionId);
				}),
			},
		});
		const reader = new FileConversationRuntimeSessionFileHistoryReader();

		expect(await catalog.listProjects()).toEqual([{ cwd, sessionCount: 1 }]);
		expect(await catalog.listSessions(cwd, rootDir)).toEqual([
			expect.objectContaining({
				id: sessionId,
				path: sessionPath,
				agentId: "reviewer",
				cwd,
				firstMessage: "hello",
				lastMessagePreview: "world",
			}),
		]);
		expect(await catalog.ownsSession(sessionPath)).toBe(true);
		expect(reader.canRead(sessionPath)).toBe(true);
		expect(reader.read(sessionPath).history).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "message",
					message: expect.objectContaining({ role: "user", content: "hello" }),
				}),
			]),
		);

		await catalog.renameSession(sessionPath, "renamed");
		expect((await catalog.listSessions(cwd, rootDir))[0]?.name).toBe("renamed");

		await catalog.deleteSessionArtifacts(sessionPath);
		expect(existsSync(sessionPath)).toBe(false);
		expect(existsSync(`${sessionPath}.lock`)).toBe(false);
		expect(existsSync(`${sessionPath}.owner.lock`)).toBe(false);
		expect(existsSync(snapshotPath)).toBe(false);
	});

	it("keeps the session file when auxiliary artifact cleanup fails so deletion can be retried", async () => {
		const rootDir = await createTemporaryRoot();
		const repository = new FileConversationRepository({ rootDir });
		const sessionId = "retryable-cleanup";
		await repository.create({ sessionId, createdAt: 100 });
		const sessionPath = repository.resolveConversationPath(sessionId);
		await repository.close();
		const catalog = new FileConversationRuntimeSessionCatalog({
			artifactCleaner: {
				deleteSessionArtifacts: async () => {
					throw new Error("artifact cleanup failed");
				},
			},
		});

		await expect(catalog.deleteSessionArtifacts(sessionPath)).rejects.toThrow("artifact cleanup failed");
		expect(existsSync(sessionPath)).toBe(true);
	});

	it("rejects lifecycle writes while another process-lifetime owner holds the conversation", async () => {
		const rootDir = await createTemporaryRoot();
		const repository = new FileConversationRepository({ rootDir });
		const sessionId = "owned-session";
		await repository.create({ sessionId, createdAt: 100 });
		const sessionPath = repository.resolveConversationPath(sessionId);
		await repository.close();

		const ownershipManager = new FileConversationOwnershipManager();
		const owner = await ownershipManager.acquire(sessionPath);
		const catalog = new FileConversationRuntimeSessionCatalog({ ownershipManager });
		try {
			await expect(catalog.renameSession(sessionPath, "blocked")).rejects.toBeInstanceOf(
				ConversationOwnershipConflictError,
			);
			await expect(catalog.deleteSessionArtifacts(sessionPath)).rejects.toBeInstanceOf(
				ConversationOwnershipConflictError,
			);
			expect(existsSync(sessionPath)).toBe(true);
		} finally {
			await owner.release();
		}

		await catalog.deleteSessionArtifacts(sessionPath);
		expect(existsSync(sessionPath)).toBe(false);
	});
});

async function createTemporaryRoot(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "vetta-runtime-session-services-"));
	temporaryRoots.push(root);
	return root;
}

function started(sessionId: string, timestamp = 1): TurnStartedEvent {
	return {
		type: "turn.started",
		sessionId,
		turnId: "turn-1",
		snapshotId: "snapshot-1",
		timestamp,
	};
}

function userMessage(sessionId: string, text: string, timestamp = 2): MessageAppendedEvent {
	return {
		type: "message.appended",
		sessionId,
		turnId: "turn-1",
		message: { role: "user", content: text, timestamp },
		timestamp,
	};
}

function assistantMessage(sessionId: string, text: string, timestamp = 3): MessageAppendedEvent {
	return {
		type: "message.appended",
		sessionId,
		turnId: "turn-1",
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			api: "openai-responses",
			provider: "openai",
			model: "test-model",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp,
		},
		timestamp,
	};
}

function completed(sessionId: string, timestamp = 4): TurnCompletedEvent {
	return {
		type: "turn.completed",
		sessionId,
		turnId: "turn-1",
		stopReason: "stop",
		timestamp,
	};
}
