import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { changesSince, parseStatus } from "../src/git/parseStatus";
import {
	diffStat,
	diffStatForEntries,
	discardPaths,
	fileDiff,
	gitCommit,
	readStatus,
	stageAll,
	stagePaths,
	unstagePaths,
} from "../src/git/run";
import { setGitCommand } from "../src/git/runtime";

const root = "/repo";
const tracked = "1 .M N... 100644 100644 100644 aaaaaaa bbbbbbb main.ts\0";
const rename = "2 R. N... 100644 100644 100644 aaaaaaa bbbbbbb R100 new name\0? old name\0";
const overflow = new Error("Error invoking remote method: Command output exceeded 10485760 bytes: git");

function files(count: number): string {
	return Array.from({ length: count }, (_, i) => "? deps/file " + i + "\0").join("");
}

function success(stdout = "") {
	return { exitCode: 0, stdout, stderr: "" };
}

const run = vi.fn(async (_file: string, _args: string[] = []) => success());
const commands = () => run.mock.calls.map(([, args]) => args);

beforeEach(() => {
	run.mockReset();
	setGitCommand({ run, spawn: vi.fn(), appIcon: vi.fn() });
});

describe("bounded Git status", () => {
	it("lets Git fold only untracked directories and respect ignore rules in an isolated fixture", async () => {
		const dir = mkdtempSync(join(tmpdir(), "567-git-status-"));
		try {
			// Minimal empty repository. The only Git process allowed here is read-only status.
			const gitDir = join(dir, ".git");
			mkdirSync(join(gitDir, "objects"), { recursive: true });
			mkdirSync(join(gitDir, "refs"));
			writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
			mkdirSync(join(dir, "vendor files"));
			writeFileSync(join(dir, "vendor files", "one.txt"), "");
			writeFileSync(join(dir, "vendor files", "ignored.log"), "");
			writeFileSync(join(dir, ".gitignore"), "*.log\n");
			run.mockImplementation(async (file, args = []) => {
				expect(file).toBe("git");
				expect(args[0]).toBe("status");
				const stdout = execFileSync("git", ["--no-optional-locks", ...args], {
					cwd: dir,
					encoding: "utf8",
					env: {
						PATH: process.env.PATH,
						GIT_CONFIG_NOSYSTEM: "1",
						GIT_CONFIG_GLOBAL: join(gitDir, "empty-config"),
						GIT_DIR: gitDir,
						GIT_WORK_TREE: dir,
					},
				});
				return success(stdout);
			});
			expect((await readStatus(dir)).unstaged.map((entry) => entry.path)).toEqual([".gitignore", "vendor files/one.txt"]);
			for (let i = 0; i < 1000; i++) writeFileSync(join(dir, "vendor files", String(i)), "");
			const groups = await readStatus(dir);
			expect(groups.unstaged).toEqual([{ path: ".gitignore", code: "U" }]);
			expect(groups.untrackedSummary?.directories).toEqual(["vendor files/"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("keeps 1000 individual files, excluding a rename's original name from the threshold", async () => {
		run.mockResolvedValueOnce(success(rename + files(1000)));
		const groups = await readStatus(root);
		expect(groups.staged).toEqual([{ path: "new name", code: "R", origPath: "? old name" }]);
		expect(groups.unstaged).toHaveLength(1000);
		expect(groups.unstaged[999]).toEqual({ path: "deps/file 999", code: "U" });
		expect(groups.untrackedSummary).toBeUndefined();
		expect(commands()).toEqual([["status", "--porcelain=v2", "-z", "--untracked-files=all"]]);
	});

	it("retries in normal mode and never sends a collapsed directory to a diff or line count", async () => {
		run.mockResolvedValueOnce(success(files(1001))).mockResolvedValueOnce(success(tracked + "? deps/\0? notes.txt\0"));
		const groups = await readStatus(root);
		expect(commands()[1]).toEqual(["status", "--porcelain=v2", "-z", "--untracked-files=normal"]);
		expect(groups.untrackedSummary).toEqual({ directories: ["deps/"], truncated: false });
		expect(groups.unstaged).toEqual([{ path: "main.ts", code: "M" }, { path: "notes.txt", code: "U" }]);
		run.mockClear();
		run.mockResolvedValueOnce(success("3\t2\tmain.ts\n")).mockResolvedValueOnce(success("1\t0\tnotes.txt\n"));
		expect(await diffStat(root, groups)).toEqual({ additions: 4, deletions: 2, untrackedTruncated: true });
		const directory = { path: "deps/", code: "U" } as const;
		expect(await fileDiff(root, directory, "unstaged")).toBe("");
		await diffStatForEntries(root, [directory]);
		expect(commands()).toEqual([
			["diff", "HEAD", "--numstat"],
			["diff", "--no-index", "--numstat", "--", "/dev/null", "notes.txt"],
		]);
	});

	it("bounds flat listings and per-turn stats while retaining tracked records after the cutoff", async () => {
		run.mockRejectedValueOnce(overflow).mockResolvedValueOnce(success(files(20_000) + tracked + rename));
		const groups = await readStatus(root);
		expect(groups.untrackedSummary).toEqual({ directories: [], truncated: true });
		expect(groups.unstaged).toHaveLength(1001);
		expect(groups.unstaged.at(-1)?.path).toBe("main.ts");
		expect(groups.staged[0]?.path).toBe("new name");
		run.mockClear();
		expect((await diffStatForEntries(root, groups.unstaged)).untrackedTruncated).toBe(true);
		expect(commands().filter((args) => args.includes("--no-index"))).toHaveLength(50);
		expect(commands()).toContainEqual(["--literal-pathspecs", "diff", "HEAD", "--numstat", "--", "main.ts"]);
	});

	it("uses tracked-only status when both untracked modes overflow", async () => {
		run.mockRejectedValueOnce(overflow).mockRejectedValueOnce(overflow).mockResolvedValueOnce(success(tracked));
		const groups = await readStatus(root);
		expect(groups.unstaged).toEqual([{ path: "main.ts", code: "M" }]);
		expect(groups.untrackedSummary?.truncated).toBe(true);
		expect(commands().map((args) => args.at(-1))).toEqual(["--untracked-files=all", "--untracked-files=normal", "--untracked-files=no"]);
	});

	it("propagates unrelated failures without retrying or showing a clean repository", async () => {
		run.mockRejectedValueOnce(new Error("permission denied"));
		await expect(readStatus(root)).rejects.toThrow("permission denied");
		run.mockResolvedValueOnce({ exitCode: 128, stdout: "", stderr: "bad index" });
		await expect(readStatus(root)).rejects.toThrow("bad index");
		expect(run).toHaveBeenCalledTimes(2);
	});

	it("does not attribute newly visible files to this turn after a partial baseline", () => {
		const current = parseStatus(tracked + "? deps/old\0? deps-new/created\0");
		expect(changesSince(parseStatus("? deps/\0"), current).map((entry) => entry.path)).toEqual(["main.ts", "deps-new/created"]);
		expect(changesSince(parseStatus(files(1001)), current)).toEqual([{ path: "main.ts", code: "M" }]);
	});
});

describe("file action scope (mock command API only)", () => {
	it("rejects invalid selections before any part of a batch is written", async () => {
		await expect(stagePaths(root, [])).rejects.toThrow();
		await expect(stagePaths(root, ["deps/"], true)).rejects.toThrow();
		await expect(unstagePaths(root, ["."])).rejects.toThrow();
		await expect(discardPaths(root, ["main.ts"], ["deps/"])).rejects.toThrow();
		expect(run).not.toHaveBeenCalled();
	});

	it("stops stale selections before any reset, stage, restore or clean", async () => {
		run.mockResolvedValueOnce(success("? deps/child\0"));
		await expect(stagePaths(root, ["deps"], true)).rejects.toThrow();
		run.mockResolvedValueOnce(success(tracked + "? deps/child\0"));
		await expect(discardPaths(root, ["main.ts"], ["deps"])).rejects.toThrow();
		run.mockResolvedValueOnce(success(tracked));
		await expect(discardPaths(root, [], ["main.ts"])).rejects.toThrow();
		expect(commands().every((args) => args.includes("status"))).toBe(true);
	});

	it("keeps pathspec metacharacters literal for individual files", async () => {
		const path = ":(glob)*";
		run.mockResolvedValueOnce(success("? " + path + "\0"));
		await stagePaths(root, [path]);
		run.mockResolvedValueOnce(success("? " + path + "\0"));
		await discardPaths(root, [], [path]);
		await fileDiff(root, { path, code: "M" }, "unstaged");
		expect(commands()).toContainEqual(["--literal-pathspecs", "add", "--", path]);
		expect(commands()).toContainEqual(["--literal-pathspecs", "clean", "-f", "-q", "--", path]);
		expect(commands()).toContainEqual(["--literal-pathspecs", "diff", "--", path]);
	});

	it("blocks a stale stage-all shortcut if a folder appeared before the queued write", async () => {
		run.mockResolvedValue(success("? deps/\0"));
		await expect(stageAll(root)).rejects.toThrow();
		await expect(gitCommit(root, "message", { stageAll: true })).rejects.toThrow();
		expect(commands().every((args) => args.includes("status"))).toBe(true);
	});
});
