import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { createLocalFileUrl } from "../shared/file-protocol.js";
import { MEDIA_STREAM_URL } from "../shared/resource-protocols.js";
import { storeAgentAvatarFile } from "./agent-teams/agent-avatar-store.js";
import { handleFileRequest } from "./file-protocol.js";
import { openPreviewSource, readFilesystemFile, writeFilesystemFile } from "./filesystem/filesystem-service.js";
import { persistImageCache, persistImageFileCache } from "./image-cache/image-cache-service.js";
import { handleMediaRequest } from "./media-protocol.js";
import { getPluginBlobRef, putPluginBlob, putPluginBlobFromFile } from "./plugins/plugin-storage-service.js";

// Windows normally places the system temp folder under the user's profile. Keep the
// two roots separate on every platform to exercise a custom install on another drive.
const { root, profile, dataRoot } = await vi.hoisted(async () => {
	const { mkdtemp } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const root = await mkdtemp(join(tmpdir(), "agent567-preview-"));
	const dataRoot = join(root, "数据 #1%", "data");
	vi.stubEnv("AGENT567_HOME", dataRoot);
	return { root, profile: join(root, "profile"), dataRoot };
});

vi.mock(import("node:os"), async (importOriginal) => ({
	...(await importOriginal()),
	homedir: () => profile,
}));

afterAll(async () => {
	vi.unstubAllEnvs();
	await rm(root, { recursive: true, force: true });
});

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const bytes = Buffer.from(png, "base64");

async function checkImage(response: Response) {
	expect(response.status).toBe(200);
	expect(response.headers.get("Content-Type")).toBe("image/png");
	expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
}

it("reads a pasted image through the same file preview used by Markdown", async () => {
	const [image] = await persistImageCache("session", [{ id: "paste", data: png, mimeType: "image/png" }]);
	await expect(readFilesystemFile(image.path)).resolves.toEqual({ encoding: "base64", content: png });
	await expect(writeFilesystemFile(image.path, "overwrite")).rejects.toThrow(/outside any known project/);
	expect(() => openPreviewSource(image.path)).toThrow(/outside any previewable directory/);
});

it("loads dropped image thumbnails and older chat links from the data directory", async () => {
	const source = join(root, "drop.png");
	await writeFile(source, bytes);
	const [image] = await persistImageFileCache("会话 1", [
		{ id: "drop", mimeType: "image/png", source: { kind: "file-path", path: source } },
	]);
	const url = createLocalFileUrl(image.path);
	await checkImage(await handleFileRequest(new Request(url)));
	await checkImage(await handleFileRequest(new Request(url.replace("agent567-file:", "vetta-file:"))));
	const viewer = new URL(MEDIA_STREAM_URL);
	viewer.searchParams.set("path", image.path);
	viewer.searchParams.set("mime", "text/html");
	await checkImage(await handleMediaRequest(new Request(viewer)));
});

it("limits cached SVGs to image rendering", async () => {
	const data = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>').toString("base64");
	const [image] = await persistImageCache("draft", [{ id: "drawing", data, mimeType: "image/svg+xml" }]);
	const response = await handleFileRequest(new Request(createLocalFileUrl(image.path)));
	expect(response.headers.get("Content-Type")).toBe("image/svg+xml");
	expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'none'");
	expect(Buffer.from(await response.arrayBuffer()).toString("base64")).toBe(data);
});

it("loads a saved agent avatar under the same installation layout", async () => {
	const source = join(root, "portrait.PNG");
	await writeFile(source, bytes);
	const avatar = await storeAgentAvatarFile(source);
	await checkImage(await handleFileRequest(new Request(avatar.url)));
});

it("serves generated images and restored gallery references with the stored MIME and Range", async () => {
	const source = join(root, "output.png");
	await writeFile(source, bytes);
	const saved = await putPluginBlobFromFile("image-gen", { path: source, mimeType: "image/png" });
	await checkImage(await handleMediaRequest(new Request(saved.url)));
	const restored = await getPluginBlobRef("image-gen", saved.id);
	const url = new URL(restored?.url ?? "");
	url.searchParams.set("mime", "text/html");
	const response = await handleMediaRequest(new Request(url, { headers: { Range: "bytes=0-7" } }));
	expect(response.status).toBe(206);
	expect(response.headers.get("Content-Type")).toBe("image/png");
	expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(0, 8));
	const path = url.searchParams.get("path") ?? "";
	await expect(readFilesystemFile(path)).rejects.toThrow(/outside any previewable directory/);
	expect((await handleFileRequest(new Request(createLocalFileUrl(path)))).status).toBe(403);
});

it("restores legacy gallery files by their recorded extension and rejects mismatched metadata", async () => {
	const gallery = join(dataRoot, "plugin-data", "image-gen");
	const saved = await putPluginBlob("image-gen", { id: "old.1", mimeType: "image/png", data: png });
	const metadata = join(gallery, "blob-metadata", "old.1.json");
	await rename(join(gallery, "blobs", "old.1.blob"), join(gallery, "blobs", "old.1.png"));
	await writeFile(metadata, JSON.stringify({ extension: "png", mimeType: "image/png" }));
	const restored = await getPluginBlobRef("image-gen", saved.id);
	const url = restored?.url.replace("agent567-media:", "vetta-media:") ?? "";
	await checkImage(await handleMediaRequest(new Request(url)));
	await writeFile(metadata, JSON.stringify({ path: "blobs/other.png", mimeType: "image/png" }));
	expect((await handleMediaRequest(new Request(url))).status).toBe(403);
});

it("keeps unrelated data, screenshot text and linked directories out of desktop previews", async () => {
	const cache = join(dataRoot, "image-cache");
	await mkdir(join(cache, "appshot"), { recursive: true });
	await mkdir(join(root, "elsewhere"));
	await writeFile(join(root, "elsewhere", "linked.png"), bytes);
	await symlink(join(root, "elsewhere"), join(cache, "linked"), "junction");
	const text = join(cache, "appshot", "capture.md");
	const config = join(dataRoot, "desktop-config.json");
	const disguised = join(dataRoot, "desktop-config.png");
	await writeFile(text, "private");
	await writeFile(config, "{}");
	await writeFile(disguised, bytes);
	for (const path of [config, text, disguised, join(cache, "linked", "linked.png")]) {
		await expect(readFilesystemFile(path)).rejects.toThrow(/outside any previewable directory/);
		expect((await handleFileRequest(new Request(createLocalFileUrl(path)))).status).toBe(403);
		const url = `${MEDIA_STREAM_URL}?path=${encodeURIComponent(path)}&mime=image/png`;
		expect((await handleMediaRequest(new Request(url))).status).toBe(403);
	}
});

it("rejects forged gallery references and other plugins' files", async () => {
	const other = await putPluginBlob("other", { data: png, mimeType: "image/png" });
	const invalid = await putPluginBlob("image-gen", { data: png, mimeType: "text/html" });
	const missing = await putPluginBlob("image-gen", { data: png, mimeType: "image/png" });
	await rm(join(dataRoot, "plugin-data", "image-gen", "blob-metadata", `${missing.id}.json`));
	for (const blob of [other, invalid, missing]) {
		const url = new URL(blob.url);
		url.searchParams.set("mime", "image/png");
		expect((await handleMediaRequest(new Request(url))).status).toBe(403);
	}
});
