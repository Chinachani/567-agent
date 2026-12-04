import { randomUUID } from "node:crypto";
import { type FileHandle, link, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

/** Append complete journal records and wait until the file is durable. */
export async function appendFileDurably(path: string, content: string): Promise<void> {
	const file = await open(path, "a");
	try {
		await file.writeFile(content, "utf8");
		await file.sync();
	} finally {
		await file.close();
	}
}

/** Replace a file with a fully written and synced temporary file. */
export async function replaceFileDurably(path: string, content: string): Promise<void> {
	const temporaryPath = `${path}.${randomUUID()}.durable.tmp`;
	try {
		await writeAndSync(temporaryPath, content);
		await rename(temporaryPath, path);
		await syncDirectory(dirname(path));
	} finally {
		await rm(temporaryPath, { force: true });
	}
}

/** Publish a new file without exposing an incomplete file to readers. */
export async function publishFileExclusiveDurably(targetPath: string, content: string): Promise<void> {
	const temporaryPath = `${targetPath}.${randomUUID()}.publish.tmp`;
	try {
		await writeAndSync(temporaryPath, content);
		await link(temporaryPath, targetPath);
		await syncDirectory(dirname(targetPath));
	} finally {
		await rm(temporaryPath, { force: true });
	}
}

/** Best-effort directory durability. Filesystems may reject syncing directories. */
export async function syncDirectory(path: string): Promise<void> {
	let directory: FileHandle | undefined;
	try {
		directory = await open(path, "r");
		await directory.sync();
	} catch (error) {
		const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
		if (
			code !== "EINVAL" &&
			code !== "EISDIR" &&
			code !== "ENOTSUP" &&
			code !== "EOPNOTSUPP" &&
			code !== "EPERM" &&
			code !== "EBADF"
		)
			throw error;
	} finally {
		await directory?.close();
	}
}

async function writeAndSync(path: string, content: string): Promise<void> {
	const file = await open(path, "wx");
	try {
		await file.writeFile(content, "utf8");
		await file.sync();
	} finally {
		await file.close();
	}
}
