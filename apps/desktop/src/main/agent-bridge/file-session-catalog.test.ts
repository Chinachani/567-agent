import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inspectFileSession, listFileSessions, readDshHistory, readDshTurn } from "./file-session-catalog.js";
import { localSessionFiles, type SessionFiles } from "./session-files.js";

let root: string;
let dir: string;
let file: string;
const cwd = "/work";
const pinned = new Date(1700000000000);

function log(title: string, project = cwd, id = "one") {
	return `${[
		{ type: "session", id, cwd: project, createdAt: 1 },
		{ type: "session/title", data: { title } },
		{ type: "request/header", data: { model: "deepseek", provider: "local" } },
	]
		.map((row) => JSON.stringify(row))
		.join("\n")}\n`;
}

function adapter() {
	return {
		...localSessionFiles,
		home: async () => root,
		configuredRoot: async () => root,
		list: vi.fn(localSessionFiles.list),
		head: vi.fn(localSessionFiles.head),
	};
}

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "dsh-catalog-")));
	dir = join(root, "sessions", "--work--", "one");
	file = join(dir, "session.v3.jsonl");
	await mkdir(dir, { recursive: true });
	await writeFile(file, log("first"));
	await utimes(file, pinned, pinned);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(root, { recursive: true, force: true });
});

it("reuses stable DSH directories and headers but rechecks rewrites, new generations and deleted logs", async () => {
	vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
	const files = adapter();
	const list = () => listFileSessions(files, "dsh", cwd);
	const [first] = await list();
	expect(first).toMatchObject({ file, title: "first", updatedAt: pinned.getTime() });
	files.list.mockClear();
	files.head.mockClear();
	expect(await listFileSessions(files, "dsh", cwd, new Set(["one"]))).toEqual([first]);
	expect(files.list).not.toHaveBeenCalled();
	expect(files.head).not.toHaveBeenCalled();
	await writeFile(file, log("other"));
	await utimes(file, pinned, pinned);
	expect(await list()).toMatchObject([{ title: "other" }]);
	await appendFile(file, `${JSON.stringify({ type: "session/title", data: { title: "latest" } })}\n`);
	expect(await list()).toMatchObject([{ title: "latest" }]);
	const newer = join(dir, "session.v4.jsonl");
	await writeFile(newer, log("v4"));
	await utimes(newer, pinned, pinned);
	expect(await list()).toMatchObject([{ file: newer, title: "v4" }]);
	await rm(newer);
	expect(await list()).toMatchObject([{ file, title: "latest" }]);
	await rm(file);
	expect(await list()).toEqual([]);
});

it("does not reuse recent logs on coarse clocks and revalidates history, receipts and send eligibility", async () => {
	const files = adapter();
	const [session] = await listFileSessions(files, "dsh", cwd);
	expect(session).toBeDefined();
	files.head.mockClear();
	await listFileSessions(files, "dsh", cwd);
	expect(files.head).toHaveBeenCalled();
	await writeFile(file, log("wrong", "/else"));
	expect(await listFileSessions(files, "dsh", cwd)).toEqual([]);
	expect(await inspectFileSession(files, "dsh", cwd, session!)).toBe(false);
	await expect(readDshHistory(files, cwd, session!)).rejects.toThrow("no longer available");
	expect(await readDshTurn(files, cwd, "one", "receipt")).toBeUndefined();
});

it.skipIf(typeof zlib.zstdCompressSync !== "function")(
	"picks the most recently written log of the highest generation for each session",
	async () => {
		const files = adapter();
		const compressed = `${file}.zstd`;
		await writeFile(compressed, zlib.zstdCompressSync(log("compressed")));
		await writeFile(join(dir, "session.jsonl"), log("older generation"));
		expect(await listFileSessions(files, "dsh", cwd)).toMatchObject([{ file: compressed, title: "compressed" }]);
		const latest = new Date(2000000000000);
		await utimes(file, latest, latest);
		expect(await listFileSessions(files, "dsh", cwd)).toMatchObject([
			{ file, title: "first", updatedAt: latest.getTime() },
		]);
	},
);

it.skipIf(process.platform === "win32")("drops a cached log replaced by a link outside the project", async () => {
	const files = adapter();
	vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
	expect(await listFileSessions(files, "dsh", cwd)).toHaveLength(1);
	const other = join(root, "another.jsonl");
	await writeFile(other, log("outside"));
	await rm(file);
	await symlink(other, file);
	expect(await listFileSessions(files, "dsh", cwd)).toEqual([]);
});

it("keeps adapters without reliable file identities on fresh reads", async () => {
	const files: SessionFiles = { ...adapter(), identity: undefined };
	expect(await listFileSessions(files, "dsh", cwd)).toMatchObject([{ title: "first" }]);
	await writeFile(file, log("other"));
	expect(await listFileSessions(files, "dsh", cwd)).toMatchObject([{ title: "other" }]);
});
