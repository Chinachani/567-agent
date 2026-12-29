import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeRelay, RemoteConnection } from "@567agent/remote-control";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopRemoteConnector } from "./desktop-remote-connector.js";
import { ATTACHMENT_CHUNK_BYTES, RemoteFileUpload } from "./remote-file-upload.js";

vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));
vi.mock("../i18n/index.js", () => ({ mainT: (key: string) => key }));

const transferId = "phone-attachment-0001";
const name = `${"流式文件".repeat(40)}.zip`;
const chunk = Buffer.alloc(ATTACHMENT_CHUNK_BYTES, 1);
const encoded = chunk.toString("base64");
const receipt = { transferId, sha256: createHash("sha256").update(chunk).update("end").digest("hex") };
const metadata = { transferId, fileName: name, totalBytes: chunk.length + 3 };

describe("explicit remote file delivery", () => {
	let cwd: string;
	let directory: string;
	beforeEach(async () => {
		cwd = await mkdtemp(join(tmpdir(), "567-file-upload-"));
		directory = join(cwd, ".567agent", "remote-attachments");
	});
	afterEach(async () => {
		vi.useRealTimers();
		await rm(cwd, { recursive: true, force: true });
	});

	function upload(bytes = metadata.totalBytes) {
		return new RemoteFileUpload("target", transferId, bytes, name, async () => cwd, vi.fn());
	}

	it("routes negotiated uploads by session, verifies each ACK, and never stages a prompt", async () => {
		const relay = new FakeRelay();
		const capabilities = { chat: true, sessionRead: true };
		const connection = (role: "mobile" | "desktop") =>
			new RemoteConnection(relay.createTransport("files", role), {
				role,
				deviceId: role,
				deviceName: role,
				capabilities,
			});
		const mobile = connection("mobile");
		const storeRemotePromptAttachment = vi.fn();
		const openSession = vi.fn(async (sessionId: string) => ({ sessionId }));
		const workspace = vi.fn(async () => cwd);
		const connector = new DesktopRemoteConnector(connection("desktop"), {
			listSessions: async () => [],
			openSession,
			fileUploadWorkspace: workspace,
			storeRemotePromptAttachment,
			createSession: vi.fn(),
			prompt: vi.fn(),
			abort: vi.fn(),
			resume: vi.fn(),
			diagnostics: vi.fn(),
		});
		const extension = (method: string, payload: unknown) =>
			mobile.request("session.context", { extensionMethod: `session.file.transfer.${method}`, payload }, "target");
		const append = (index: number, dataBase64: string, sessionId = "target") =>
			mobile.request("session.attachment.transfer.chunk", { transferId, index, dataBase64 }, sessionId);
		try {
			await mobile.connect();
			await connector.start();
			await expect(mobile.request("session.list")).resolves.toMatchObject({
				supportedMethods: expect.arrayContaining(["session.file.transfer.start", "session.file.transfer.finish"]),
			});
			await expect(extension("start", metadata)).resolves.toEqual({ accepted: true, nextChunkIndex: 0 });
			await expect(extension("start", metadata)).rejects.toThrow();
			await expect(append(0, encoded, "other")).rejects.toThrow();
			await expect(append(0, encoded)).resolves.toEqual({ nextChunkIndex: 1 });
			await expect(append(0, encoded)).resolves.toEqual({ nextChunkIndex: 1 });
			await expect(append(1, "ZW5k")).resolves.toEqual({ nextChunkIndex: 2 });
			await expect(mobile.request("session.attachment.transfer.finish", { transferId }, "target")).rejects.toThrow();
			const result = (await extension("finish", receipt)) as { path: string; sizeBytes: number };
			expect(result.sizeBytes).toBe(metadata.totalBytes);
			expect(result.path).toMatch(/^\.567agent\/remote-attachments\/[^/]+\.zip$/);
			expect(await readFile(join(cwd, result.path))).toEqual(Buffer.concat([chunk, Buffer.from("end")]));
			expect(storeRemotePromptAttachment).not.toHaveBeenCalled();
			expect(openSession).toHaveBeenCalledOnce();
			expect(workspace).toHaveBeenCalledTimes(2);
			await expect(extension("finish", receipt)).rejects.toThrow();
			await extension("start", metadata);
			await connector.stop();
			expect(await readdir(directory)).toHaveLength(1);
		} finally {
			await mobile.close();
			await connector.stop();
		}
	});

	it("discards a short, reordered, conflicting or corrupted upload", async () => {
		for (const action of [
			(file: RemoteFileUpload) => file.append(1, "YQ=="),
			(file: RemoteFileUpload) => file.append(0, "YQ=="),
			(file: RemoteFileUpload) => file.append(1, "%%%"),
			(file: RemoteFileUpload) => file.finish(receipt.sha256),
			async (file: RemoteFileUpload) => {
				await file.append(1, "ZW5k");
				return file.finish("0".repeat(64));
			},
		]) {
			const file = upload();
			await file.start();
			await file.append(0, encoded);
			await expect(action(file)).rejects.toThrow();
			expect(await readdir(directory)).toEqual([]);
		}
	});

	it("bounds the declared size, cancels active writes and expires idle files", async () => {
		expect(() => upload(1024 ** 3 + 1)).toThrow();
		const large = upload(1024 ** 3);
		await large.start();
		await Promise.all([large.append(0, encoded), large.cancel()]);
		expect(await readdir(directory)).toEqual([]);
		vi.useFakeTimers();
		const idle = upload();
		await idle.start();
		await vi.advanceTimersByTimeAsync(600_001);
		await expect(idle.append(0, encoded)).rejects.toThrow();
		await idle.cancel();
		expect(await readdir(directory)).toEqual([]);
	});

	it("leaves a replacement at the temporary path intact when a transfer is cancelled", async () => {
		const file = upload();
		await file.start();
		const [partial] = await readdir(directory);
		const path = join(directory, partial!);
		await rename(path, join(directory, "moved"));
		await writeFile(path, "replacement");
		await file.cancel();
		expect(await readFile(path, "utf8")).toBe("replacement");
	});

	it("refuses a linked parent", async () => {
		await symlink(cwd, join(cwd, ".567agent"), "junction");
		await expect(upload().start()).rejects.toThrow();
	});
});
