import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, posix } from "node:path";
import { formatSshProjectUri, parseProjectLocation } from "@567agent/ssh-transport";
import { FILE_EXPLORER_ENTRY_EXISTS_ERROR } from "../../preload/file-explorer-entry-name.js";
import type { FileTreeMoveResult } from "../../preload/fs-types.js";
import { resolveTreeScope, withinTree } from "./file-tree-scope.js";
import { assertFilesystemRealPathWithinProject, moveFilesystemPath } from "./filesystem-service.js";

interface MoveReceipt {
	from: string;
	to: string;
	originalParent: string;
	identity: string;
}

async function parentIdentity(path: string): Promise<string> {
	const parent = await assertFilesystemRealPathWithinProject(dirname(path));
	const info = await stat(parent, { bigint: true });
	return [parent, info.dev, info.ino].join(":");
}

async function entryIdentity(path: string): Promise<string> {
	const parent = await parentIdentity(path);
	// A directory's own timestamps miss changes to existing children. Bound the receipt
	// cost and omit undo for very large trees rather than trusting a partial snapshot.
	const hash = createHash("sha256").update(parent);
	const pending = [path];
	let remaining = 2048;
	while (pending.length) {
		const current = pending.pop();
		if (!current) break;
		const info = await lstat(current, { bigint: true });
		hash.update(
			JSON.stringify([
				current,
				...[info.dev, info.ino, info.mode, info.ctimeNs, info.mtimeNs, info.size].map(String),
			]),
		);
		if (info.isDirectory()) {
			const children = await readdir(current);
			remaining -= children.length;
			if (remaining < 0) throw new Error("Undo snapshot too large");
			for (const name of children.sort()) pending.push(join(current, name));
		}
	}
	return hash.digest("hex");
}

function recordFailure(result: FileTreeMoveResult, error: unknown): void {
	result.failed++;
	if (error instanceof Error && error.message === FILE_EXPLORER_ENTRY_EXISTS_ERROR) result.conflicts++;
}

/** Receipts never leave the host. The renderer may consume a batch once, in its originating window. */
export class FileTreeMoves {
	private readonly history = new Map<string, { owner: number; entries: MoveReceipt[]; expires: number }>();
	private pending: Promise<void> = Promise.resolve();

	private enqueue(operation: () => Promise<FileTreeMoveResult>): Promise<FileTreeMoveResult> {
		const result = this.pending.then(operation);
		this.pending = result.then(
			() => {},
			() => {},
		);
		return result;
	}

	move(owner: number, root: string, paths: string[], destination: string): Promise<FileTreeMoveResult> {
		return this.enqueue(async () => {
			const result: FileTreeMoveResult = { moved: [], failed: 0, conflicts: 0 };
			const entries: MoveReceipt[] = [];
			const authorize = await resolveTreeScope(root);
			const target = await authorize(destination);
			const dest = parseProjectLocation(destination);
			for (const from of new Set(paths)) {
				try {
					if (!withinTree(root, from) || withinTree(from, root) || withinTree(from, destination)) {
						throw new Error("Invalid move source");
					}
					const source = parseProjectLocation(from);
					const parent =
						source.kind === "ssh"
							? formatSshProjectUri(source.hostId, posix.dirname(source.remotePath))
							: dirname(from);
					const canonicalParent = await authorize(parent);
					const canonicalSource =
						source.kind === "ssh"
							? `${canonicalParent.replace(/\/$/, "")}/${posix.basename(source.remotePath)}`
							: join(canonicalParent, basename(from));
					if (withinTree(canonicalSource, target)) throw new Error("Cannot move into a descendant");
					if (withinTree(canonicalParent, target) && withinTree(target, canonicalParent)) continue;
					const to =
						source.kind === "ssh" && dest.kind === "ssh"
							? formatSshProjectUri(dest.hostId, posix.join(dest.remotePath, posix.basename(source.remotePath)))
							: join(destination, basename(from));
					const originalParent = source.kind === "ssh" ? null : await parentIdentity(from);
					await moveFilesystemPath(from, destination);
					result.moved.push({ from, to });
					// SSH stat provides neither device/inode nor a stable revision. Never move an unverified replacement back.
					if (originalParent) {
						const identity = await entryIdentity(to).catch(() => null);
						if (identity) entries.push({ from, to, originalParent, identity });
					}
				} catch (error) {
					recordFailure(result, error);
				}
			}
			if (entries.length > 0 && entries.length === result.moved.length) {
				const id = randomUUID();
				const expires = Date.now() + 30_000;
				this.history.set(id, { owner, entries, expires });
				setTimeout(() => this.history.delete(id), 30_000).unref();
				result.undoId = id;
			}
			return result;
		});
	}

	undo(owner: number, id: string): Promise<FileTreeMoveResult> {
		const batch = this.history.get(id);
		if (!batch || batch.owner !== owner || batch.expires <= Date.now()) throw new Error("Move unavailable");
		this.history.delete(id);
		return this.enqueue(async () => {
			const result: FileTreeMoveResult = { moved: [], failed: 0, conflicts: 0 };
			for (const entry of batch.entries) {
				try {
					if (
						(await parentIdentity(entry.from)) !== entry.originalParent ||
						(await entryIdentity(entry.to)) !== entry.identity
					) {
						throw new Error("Moved entry has changed");
					}
					await moveFilesystemPath(entry.to, dirname(entry.from));
					result.moved.push({ from: entry.to, to: entry.from });
				} catch (error) {
					recordFailure(result, error);
				}
			}
			return result;
		});
	}
}
