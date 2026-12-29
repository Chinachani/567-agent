import { createHash } from "node:crypto";
import { posix } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { RemoteFiles } from "./remote-files.js";

const cwd = "/work/project";
const path = "album.png";
const size = 1024 ** 3;
const modifiedAt = 123.75;
const request = { path, original: true, offset: size - 2, length: 1024, modifiedAt };

function filesFixture() {
	const readRange = vi.fn(async (_offset: number, count: number) => Buffer.alloc(count, 4));
	const stat = vi.fn(async () => ({ size, modifiedAt, isFile: true }));
	const readHead = vi.fn();
	const realpath = vi.fn(async (target: string) => target);
	const files = new RemoteFiles({
		path: posix,
		home: "/home/test",
		fs: {
			openSource: () => ({ path, stat, readRange, readHead, read: vi.fn() }),
			scaleImage: vi.fn(),
			realpath,
			readDirectory: async () => [{ name: path, size, modifiedAt, isDirectory: false, path: posix.join(cwd, path) }],
		},
	});
	return { files, readRange, stat, readHead, realpath };
}

describe("original workspace files", () => {
	it("advertises and reads only the requested bytes, independently of preview limits", async () => {
		const { files, readRange, readHead } = filesFixture();
		expect((await files.list(cwd, {})).entries[0]).toMatchObject({ path, size, canSaveOriginal: true });
		await expect(files.read(cwd, { path, offset: 0 })).rejects.toMatchObject({ code: "too_large" });
		await expect(files.read(cwd, request)).resolves.toMatchObject({
			data: "BAQ=",
			offset: size - 2,
			totalSize: size,
			originalSha256: createHash("sha256")
				.update(Buffer.from([4, 4]))
				.digest("hex"),
		});
		expect(readRange).toHaveBeenCalledExactlyOnceWith(size - 2, 2);
		expect(readHead).not.toHaveBeenCalled();
	});

	it("checks the selected version before and after each chunk", async () => {
		const { files, readRange, stat } = filesFixture();
		await expect(files.read(cwd, { ...request, modifiedAt: 1 })).rejects.toMatchObject({ code: "file_changed" });
		await expect(files.read(cwd, { ...request, offset: size })).rejects.toMatchObject({ code: "invalid_frame" });
		stat.mockResolvedValueOnce({ size: size + 1, modifiedAt, isFile: true });
		await expect(files.read(cwd, request)).rejects.toMatchObject({ code: "too_large" });
		expect(readRange).not.toHaveBeenCalled();
		stat
			.mockResolvedValueOnce({ size, modifiedAt, isFile: true })
			.mockResolvedValueOnce({ size, modifiedAt: 999, isFile: true });
		await expect(files.read(cwd, request)).rejects.toMatchObject({ code: "file_changed" });
	});

	it("restricts originals to the selected project, including links", async () => {
		const { files, realpath, readRange } = filesFixture();
		await expect(files.read(cwd, { ...request, path: "../other/image.png" })).rejects.toMatchObject({
			code: "forbidden",
		});
		realpath.mockImplementation(async (target) => (target === cwd ? target : "/work/other/image.png"));
		await expect(files.read(cwd, request)).rejects.toMatchObject({ code: "forbidden" });
		expect(readRange).not.toHaveBeenCalled();
	});
});
