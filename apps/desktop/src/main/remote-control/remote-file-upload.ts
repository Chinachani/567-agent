import { createHash, randomUUID } from "node:crypto";
import { type FileHandle, link, lstat, open, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { decodeChunk } from "./encrypted-session-migration-transfer.js";
import { localAttachmentDirectory, remoteAttachmentName } from "./remote-attachment-path.js";

export const ATTACHMENT_CHUNK_BYTES = 192 * 1024;
const FILE_UPLOAD_LIMIT = 1024 * 1024 * 1024;
const TIMEOUT_MS = 10 * 60 * 1000;

/** One explicit delivery per connection. Only the last chunk is retained for duplicate ACKs. */
export class RemoteFileUpload {
	private readonly hash = createHash("sha256");
	private lastChunk?: Buffer;
	private nextIndex = 0;
	private file?: FileHandle;
	private temporaryPath?: string;
	private timer?: ReturnType<typeof setTimeout>;
	private busy?: Promise<unknown>;
	private closing?: Promise<void>;

	constructor(
		readonly sessionId: string,
		readonly transferId: string,
		private readonly totalBytes: number,
		private readonly fileName: string,
		private readonly getWorkspace: (openIfNeeded: boolean) => Promise<string>,
		private readonly onClosed: () => void,
	) {
		if (typeof transferId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(transferId))
			throw new Error("Invalid file transfer id");
		if (!Number.isSafeInteger(totalBytes) || totalBytes < 1 || totalBytes > FILE_UPLOAD_LIMIT)
			throw new Error("Invalid file transfer size");
		if (typeof fileName !== "string" || fileName.length > 255 || !fileName.trim() || /[/\\\x00-\x1f]/.test(fileName))
			throw new Error("Invalid file name");
	}

	start() {
		return this.run(async () => {
			const directory = await localAttachmentDirectory(await this.getWorkspace(true));
			const path = join(directory, `.upload-${randomUUID()}.part`);
			if (this.closing) throw new Error("File transfer cancelled");
			this.file = await open(path, "wx", 0o600);
			this.temporaryPath = path;
			return { accepted: true, nextChunkIndex: 0 };
		});
	}

	append(index: number, dataBase64: string) {
		return this.run(async () => {
			if (!this.file || !Number.isSafeInteger(index) || index < 0) throw new Error("Invalid file chunk index");
			const bytes = decodeChunk(dataBase64);
			if (index === this.nextIndex - 1 && this.lastChunk?.equals(bytes)) {
				bytes.fill(0);
				return { nextChunkIndex: this.nextIndex };
			}
			const remaining = this.totalBytes - this.nextIndex * ATTACHMENT_CHUNK_BYTES;
			if (index !== this.nextIndex || bytes.length !== Math.min(remaining, ATTACHMENT_CHUNK_BYTES)) {
				bytes.fill(0);
				throw new Error("Unexpected file chunk order or size");
			}
			this.lastChunk?.fill(0);
			this.lastChunk = bytes;
			await this.file.writeFile(bytes);
			this.hash.update(bytes);
			this.nextIndex += 1;
			return { nextChunkIndex: this.nextIndex };
		});
	}

	finish(sha256: unknown) {
		return this.run(async () => {
			if (
				!this.file ||
				!this.temporaryPath ||
				this.nextIndex !== Math.ceil(this.totalBytes / ATTACHMENT_CHUNK_BYTES)
			)
				throw new Error("File transfer is incomplete");
			if (typeof sha256 !== "string" || this.hash.digest("hex") !== sha256)
				throw new Error("File transfer checksum does not match");
			await this.file.sync();
			const directory = await localAttachmentDirectory(await this.getWorkspace(false));
			if (dirname(this.temporaryPath) !== directory) throw new Error("Upload workspace changed");
			if ((await this.ownedFileSize()) !== this.totalBytes) throw new Error("File changed during transfer");
			const name = remoteAttachmentName(this.fileName);
			if (this.closing) throw new Error("File transfer cancelled");
			// Publish without replacing any existing entry. The temporary link is removed on close.
			await link(this.temporaryPath, join(directory, name));
			return { path: `.567agent/remote-attachments/${name}`, sizeBytes: this.totalBytes };
		}, true);
	}

	private async run<T>(operation: () => Promise<T>, final = false): Promise<T> {
		if (this.closing || this.busy) throw new Error("File transfer is unavailable or busy");
		clearTimeout(this.timer);
		const pending = operation();
		this.busy = pending;
		try {
			const result = await pending;
			if (final) await this.cancel();
			else if (!this.closing) {
				this.timer = setTimeout(() => void this.cancel(), TIMEOUT_MS);
				this.timer.unref?.();
			}
			return result;
		} catch (error) {
			await this.cancel();
			if (error instanceof Error && "code" in error) throw new Error("Unable to save file on desktop");
			throw error;
		} finally {
			this.busy = undefined;
		}
	}

	cancel(): Promise<void> {
		this.closing ??= this.close();
		return this.closing;
	}

	// Another application may have moved the partial file or replaced its directory.
	private async ownedFileSize(): Promise<number | undefined> {
		if (!this.file || !this.temporaryPath) return;
		const [stored, current] = await Promise.all([this.file.stat(), lstat(this.temporaryPath)]);
		if (current.isFile() && stored.dev === current.dev && stored.ino === current.ino) return stored.size;
	}

	private async close(): Promise<void> {
		clearTimeout(this.timer);
		await this.busy?.catch(() => undefined);
		this.lastChunk?.fill(0);
		const ownedSize = await this.ownedFileSize().catch(() => undefined);
		if (this.temporaryPath && ownedSize !== undefined) await unlink(this.temporaryPath).catch(() => undefined);
		await this.file?.close().catch(() => undefined);
		this.onClosed();
	}
}
