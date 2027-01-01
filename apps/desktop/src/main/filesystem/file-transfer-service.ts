import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { copyFile, cp, lstat, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
	FileTransferAction,
	FileTransferConflictPolicy,
	FileTransferItemResult,
	FileTransferPlanItem,
	FileTransferResult,
} from "../../preload/fs-types.js";
import { assertFilesystemRealPathWithinProject } from "./filesystem-service.js";

function normalizePathForComparison(value: string): string {
	const normalized = resolve(value);
	return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isPathWithin(root: string, targetPath: string): boolean {
	const rel = relative(normalizePathForComparison(root), normalizePathForComparison(targetPath));
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function resolveTransferDirectory(path: string): Promise<string> {
	const directory = await assertFilesystemRealPathWithinProject(resolve(path));
	const targetStat = await stat(directory);
	if (!targetStat.isDirectory()) throw new Error("Transfer destination is not a directory");
	return directory;
}

// A dangling link occupies its name even when its target does not exist.
function entryExists(path: string): boolean {
	return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

async function resolveTransferSource(path: string): Promise<string> {
	const source = resolve(path);
	return join(await realpath(dirname(source)), basename(source));
}

async function assertNoSymbolicLinks(path: string): Promise<void> {
	const pathStat = await lstat(path);
	if (pathStat.isSymbolicLink()) throw new Error("Symbolic links are not supported for external transfer");
	if (pathStat.isFile()) return;
	if (!pathStat.isDirectory()) throw new Error("Unsupported transfer entry");
	const entries = await readdir(path);
	for (const entry of entries) {
		await assertNoSymbolicLinks(join(path, entry));
	}
}

async function inspectSource(sourcePath: string, destinationDirectory: string): Promise<FileTransferPlanItem> {
	const resolvedSource = await resolveTransferSource(sourcePath);
	const sourceStat = await lstat(resolvedSource);
	if (sourceStat.isSymbolicLink()) throw new Error("Symbolic links are not supported for external transfer");
	if (!sourceStat.isFile() && !sourceStat.isDirectory()) {
		throw new Error("Only files and directories can be transferred");
	}
	if (sourceStat.isDirectory() && isPathWithin(resolvedSource, destinationDirectory)) {
		throw new Error("A directory cannot be transferred into itself");
	}
	const name = basename(resolvedSource);
	return {
		name,
		isDirectory: sourceStat.isDirectory(),
		hasConflict: entryExists(join(destinationDirectory, name)),
	};
}

export async function inspectFilesystemTransfer(
	sourcePaths: readonly string[],
	destinationDirectory: string,
): Promise<FileTransferPlanItem[]> {
	const resolvedDestination = await resolveTransferDirectory(destinationDirectory);
	return Promise.all(sourcePaths.map((sourcePath) => inspectSource(sourcePath, resolvedDestination)));
}

function keepBothName(name: string, isDirectory: boolean, index: number): string {
	if (isDirectory) return `${name} (${index})`;
	const extension = extname(name);
	const stem = extension ? name.slice(0, -extension.length) : name;
	return `${stem} (${index})${extension}`;
}

function reserveKey(path: string): string {
	return process.platform === "win32" ? path.toLowerCase() : path;
}

function resolveAvailableDestination(
	destinationDirectory: string,
	name: string,
	isDirectory: boolean,
	reserved: Set<string>,
): string {
	let candidate = join(destinationDirectory, name);
	let index = 1;
	while (entryExists(candidate) || reserved.has(reserveKey(candidate))) {
		candidate = join(destinationDirectory, keepBothName(name, isDirectory, index));
		index++;
	}
	reserved.add(reserveKey(candidate));
	return candidate;
}

async function copyEntry(sourcePath: string, destinationPath: string, isDirectory: boolean): Promise<void> {
	if (isDirectory) {
		await cp(sourcePath, destinationPath, { recursive: true, errorOnExist: true, force: false });
		return;
	}
	await copyFile(sourcePath, destinationPath);
}

async function copyThroughStaging(
	sourcePath: string,
	destinationPath: string,
	isDirectory: boolean,
	replace: boolean,
): Promise<void> {
	const destinationDirectory = dirname(destinationPath);
	const transferId = randomUUID();
	const stagingPath = join(destinationDirectory, `.agent567-transfer-${transferId}`);
	const backupPath = join(destinationDirectory, `.agent567-transfer-backup-${transferId}`);
	let backedUp = false;
	try {
		await copyEntry(sourcePath, stagingPath, isDirectory);
		if (entryExists(destinationPath)) {
			if (!replace) throw new Error("Transfer destination already exists");
			await rename(destinationPath, backupPath);
			backedUp = true;
		}
		await rename(stagingPath, destinationPath);
		if (backedUp) await rm(backupPath, { recursive: true, force: true });
	} catch (error) {
		await rm(stagingPath, { recursive: true, force: true });
		if (backedUp && !entryExists(destinationPath) && entryExists(backupPath)) {
			await rename(backupPath, destinationPath);
		}
		throw error;
	}
}

async function transferOne(
	resolvedSource: string,
	destinationDirectory: string,
	action: FileTransferAction,
	conflictPolicy: FileTransferConflictPolicy,
	reserved: Set<string>,
	sources: readonly string[],
): Promise<FileTransferItemResult> {
	const sourceStat = await lstat(resolvedSource);
	const isDirectory = sourceStat.isDirectory();
	const name = basename(resolvedSource);
	if (sourceStat.isSymbolicLink() || (!sourceStat.isFile() && !isDirectory)) {
		throw new Error("Only regular files and directories can be transferred");
	}
	await assertNoSymbolicLinks(resolvedSource);
	if (isDirectory && isPathWithin(resolvedSource, destinationDirectory)) {
		throw new Error("A directory cannot be transferred into itself");
	}
	const sameParent =
		normalizePathForComparison(dirname(resolvedSource)) === normalizePathForComparison(destinationDirectory);
	// Move into the same folder is a no-op. Same-folder copy must create a new name
	// (otherwise the source would collide with itself).
	if (sameParent && action === "move") {
		return { name, status: "skipped" };
	}
	if (sameParent && action === "copy") {
		const destinationPath = resolveAvailableDestination(destinationDirectory, name, isDirectory, reserved);
		await copyThroughStaging(resolvedSource, destinationPath, isDirectory, false);
		return { name, status: "copied", destinationPath };
	}

	const defaultDestination = join(destinationDirectory, name);
	const hasConflict = entryExists(defaultDestination) || reserved.has(reserveKey(defaultDestination));
	if (hasConflict && conflictPolicy === "skip") return { name, status: "skipped" };
	if (conflictPolicy === "replace" && sources.some((source) => isPathWithin(defaultDestination, source))) {
		throw new Error("Cannot replace a transfer source or its parent");
	}

	const destinationPath =
		conflictPolicy === "keep-both"
			? resolveAvailableDestination(destinationDirectory, name, isDirectory, reserved)
			: defaultDestination;
	reserved.add(reserveKey(destinationPath));

	if (action === "move" && !entryExists(destinationPath)) {
		try {
			await rename(resolvedSource, destinationPath);
			return { name, status: "moved", destinationPath };
		} catch (error: unknown) {
			if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
		}
	}

	await copyThroughStaging(resolvedSource, destinationPath, isDirectory, conflictPolicy === "replace");
	if (action === "move") {
		await rm(resolvedSource, { recursive: true, force: true });
		return { name, status: "moved", destinationPath };
	}
	return { name, status: "copied", destinationPath };
}

export async function transferFilesystemEntries(input: {
	sourcePaths: readonly string[];
	destinationDirectory: string;
	action: FileTransferAction;
	conflictPolicy: FileTransferConflictPolicy;
}): Promise<FileTransferResult> {
	const destinationDirectory = await resolveTransferDirectory(input.destinationDirectory);
	const resolved = await Promise.allSettled(input.sourcePaths.map(resolveTransferSource));
	const sources = resolved.flatMap((source) => (source.status === "fulfilled" ? [source.value] : []));
	const reserved = new Set<string>();
	const items: FileTransferItemResult[] = [];
	for (const [index, source] of resolved.entries()) {
		try {
			if (source.status === "rejected") throw source.reason;
			items.push(
				await transferOne(
					source.value,
					destinationDirectory,
					input.action,
					input.conflictPolicy,
					reserved,
					sources,
				),
			);
		} catch (error: unknown) {
			items.push({
				name: basename(input.sourcePaths[index]),
				status: "failed",
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return { items };
}
