import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileTreeMoves } from "./file-tree-moves.js";
import { allowProjectRoot, renameFilesystemPath } from "./filesystem-service.js";

const renameFailure = vi.hoisted(() => vi.fn<() => Error | undefined>());
vi.mock(import("node:fs/promises"), async (importOriginal) => {
	const fs = await importOriginal();
	return {
		...fs,
		rename: async (...args: Parameters<typeof fs.rename>) => {
			const failure = renameFailure();
			if (failure) throw failure;
			return fs.rename(...args);
		},
	};
});

const remote = vi.hoisted(() => ({
	realPath: vi.fn(async (path: string) => path),
	rename: vi.fn(),
	stat: vi.fn(async () => null),
}));
vi.mock("../ssh/ssh-runtime.js", () => ({ getSshConnection: () => remote }));

let root: string;
let left: string;
let right: string;
let target: string;
let moves: FileTreeMoves;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "agent567-moves-"));
	allowProjectRoot(root);
	left = join(root, "left");
	right = join(root, "right");
	target = join(root, "target");
	await Promise.all([left, right, target].map((path) => mkdir(path)));
	moves = new FileTreeMoves();
});

afterEach(async () => rm(root, { recursive: true, force: true }));

it("restores selected files and folders to their individual parents once, leaving conflicts untouched", async () => {
	const file = join(left, "readme");
	const folder = join(right, "docs");
	const conflict = join(right, "readme");
	await writeFile(file, "left");
	await writeFile(conflict, "right");
	await mkdir(folder);
	await writeFile(join(folder, "entry"), "nested");
	const result = await moves.move(1, root, [file, folder, conflict], target);
	expect(result.conflicts).toBe(1);
	expect(await readFile(join(target, "readme"), "utf8")).toBe("left");
	expect(await readFile(conflict, "utf8")).toBe("right");
	await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
	const id = result.undoId ?? "";
	expect(() => moves.undo(2, id)).toThrow("unavailable");
	const restored = await moves.undo(1, id);
	expect(restored.failed).toBe(0);
	expect(await readFile(file, "utf8")).toBe("left");
	expect(await readFile(join(folder, "entry"), "utf8")).toBe("nested");
	await expect(readFile(join(target, "readme"))).rejects.toMatchObject({ code: "ENOENT" });
	expect(() => moves.undo(1, id)).toThrow("unavailable");
});

it.skipIf(process.platform === "win32")(
	"preserves relative, dangling and cyclic links through a folder move and undo",
	async () => {
		const folder = join(left, "docs");
		await mkdir(folder);
		await writeFile(join(folder, "entry"), "nested");
		await symlink("entry", join(folder, "link"));
		await symlink("missing", join(folder, "dangling"));
		await symlink(".", join(folder, "cycle"));
		const checkLinks = async (directory: string) => {
			expect(await readlink(join(directory, "link"))).toBe("entry");
			expect(await readFile(join(directory, "link"), "utf8")).toBe("nested");
			expect(await readlink(join(directory, "dangling"))).toBe("missing");
			expect(await readlink(join(directory, "cycle"))).toBe(".");
		};
		const result = await moves.move(1, root, [folder], target);
		expect(result.failed).toBe(0);
		await checkLinks(join(target, "docs"));
		expect((await moves.undo(1, result.undoId ?? "")).failed).toBe(0);
		await checkLinks(folder);
	},
);

it("moves a link itself and refuses occupied directories or dangling destination links", async () => {
	const alias = join(left, "alias");
	const occupied = join(target, "alias");
	await writeFile(join(right, "entry"), "safe");
	await symlink(right, alias, "junction");
	await symlink(join(root, "missing"), occupied, "junction");
	await mkdir(join(target, "right"));
	const result = await moves.move(1, root, [alias, right], target);
	expect(result).toMatchObject({ moved: [], conflicts: 2 });
	expect((await lstat(occupied)).isSymbolicLink()).toBe(true);
	await rm(occupied);
	const moved = await moves.move(1, root, [alias], target);
	expect(moved.failed).toBe(0);
	expect((await lstat(occupied)).isSymbolicLink()).toBe(true);
	expect(await readFile(join(right, "entry"), "utf8")).toBe("safe");
	expect((await moves.undo(1, moved.undoId ?? "")).failed).toBe(0);
	expect((await lstat(alias)).isSymbolicLink()).toBe(true);
});

it("leaves the source intact if the filesystem cannot rename across devices", async () => {
	const source = join(left, "source");
	await writeFile(source, "safe");
	renameFailure.mockReturnValueOnce(Object.assign(new Error("Cross-device move"), { code: "EXDEV" }));
	expect(await moves.move(1, root, [source], target)).toEqual({ moved: [], failed: 1, conflicts: 0 });
	expect(await readFile(source, "utf8")).toBe("safe");
	await expect(lstat(join(target, "source"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps both files when a tree move and a rename compete for a name", async () => {
	const source = join(left, "source");
	const other = join(right, "other");
	const destination = join(target, "source");
	await writeFile(source, "first");
	await writeFile(other, "second");
	const [move, renamed] = await Promise.all([
		moves.move(1, root, [source], target),
		renameFilesystemPath(other, destination).then(
			() => true,
			() => false,
		),
	]);
	expect(move.conflicts).toBe(renamed ? 1 : 0);
	expect(await readFile(destination, "utf8")).toBe(renamed ? "second" : "first");
	expect(await readFile(renamed ? source : other, "utf8")).toBe(renamed ? "first" : "second");
});

it("does not undo onto an occupied path or move back a modified or replaced file", async () => {
	const names = ["occupied", "modified", "replaced"];
	const paths = names.map((name) => join(left, name));
	await Promise.all(paths.map((path) => writeFile(path, "old")));
	const result = await moves.move(1, root, paths, target);
	await writeFile(paths[0], "new owner");
	await writeFile(join(target, "modified"), "updated");
	await rm(join(target, "replaced"));
	await writeFile(join(target, "replaced"), "new");
	const undo = await moves.undo(1, result.undoId ?? "");
	expect(undo.failed).toBe(3);
	expect(await readFile(paths[0], "utf8")).toBe("new owner");
	expect(await Promise.all(names.map((name) => readFile(join(target, name), "utf8")))).toEqual([
		"old",
		"updated",
		"new",
	]);
});

it("ignores same-parent moves, refuses descendants and rejects a symlink into another authorized tree", async () => {
	const source = join(left, "source");
	await writeFile(source, "stay");
	const noOp = await moves.move(1, root, [source], left);
	expect(noOp.moved).toEqual([]);
	expect(noOp.undoId).toBeUndefined();
	expect((await moves.move(1, root, [left], left)).failed).toBe(1);
	const alias = join(left, "link");
	await symlink(target, alias, "junction");
	await expect(moves.move(1, left, [source], alias)).rejects.toThrow("Invalid tree path");
	await expect(moves.move(1, root, [source], "ssh://other/project")).rejects.toThrow();
	expect(await readFile(source, "utf8")).toBe("stay");
});

it("keeps SSH operations on the registered host and project, without guessing remote undo identity", async () => {
	const rootUri = "ssh://host/Project";
	allowProjectRoot(rootUri);
	allowProjectRoot("ssh://other/Project");
	const file = `${rootUri}/file`;
	for (const invalid of ["ssh://other/Project", "ssh://host/project", `${rootUri}/../outside`, root]) {
		await expect(moves.move(1, rootUri, [file], invalid)).rejects.toThrow();
	}
	expect((await moves.move(1, rootUri, [file], rootUri)).moved).toEqual([]);
	expect(remote.rename).not.toHaveBeenCalled();
	const result = await moves.move(1, rootUri, [file], `${rootUri}/docs`);
	expect(result.moved).toEqual([{ from: file, to: `${rootUri}/docs/file` }]);
	expect(remote.rename).toHaveBeenCalledWith("/Project/file", "/Project/docs/file");
	expect(result.undoId).toBeUndefined();
});

it("leaves edited descendants and expired batches in place", async () => {
	const folder = join(left, "docs");
	await mkdir(folder);
	await writeFile(join(folder, "nested"), "initial");
	const first = await moves.move(1, root, [folder], target);
	await writeFile(join(target, "docs", "nested"), "changed");
	expect((await moves.undo(1, first.undoId ?? "")).failed).toBe(1);
	expect(await readFile(join(target, "docs", "nested"), "utf8")).toBe("changed");
	const second = await moves.move(1, root, [join(target, "docs")], right);
	const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
	try {
		expect(() => moves.undo(1, second.undoId ?? "")).toThrow("unavailable");
	} finally {
		now.mockRestore();
	}
});
