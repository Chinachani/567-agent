import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DesktopApi } from "../src/preload/api.js";
import { createLocalFileUrl } from "../src/shared/file-protocol.js";
import { MEDIA_STREAM_URL } from "../src/shared/resource-protocols.js";

describe("desktop resource protocols", () => {
	it("decodes cached chat images and persisted gallery images in Chromium", async () => {
		const home = process.env.AGENT567_HOME;
		if (!home) throw new Error("Missing isolated E2E home");
		const id = randomUUID();
		const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
		const gallery = join(home, "plugin-data", "image-gen");
		const blob = join(gallery, "blobs", `${id}.blob`);
		const metadata = join(gallery, "blob-metadata", `${id}.json`);
		try {
			await browser.waitUntil(() => browser.execute(() => Boolean(window.agent567?.dialog)));
			const path = await browser.execute(
				async (session: string, data: string) => {
					const { dialog, fs }: DesktopApi = window.agent567;
					const [image] = await dialog.persistImages(session, [{ id: "paste", data, mimeType: "image/png" }]);
					const preview = await fs.readFile(image.path);
					if (preview.encoding !== "base64" || preview.content !== data) throw new Error("Image preview failed");
					return image.path;
				},
				id,
				png,
			);
			await mkdir(join(gallery, "blobs"), { recursive: true });
			await mkdir(join(gallery, "blob-metadata"), { recursive: true });
			await writeFile(blob, Buffer.from(png, "base64"));
			await writeFile(metadata, JSON.stringify({ path: `blobs/${id}.blob`, mimeType: "image/png" }));
			const urls = [
				createLocalFileUrl(path),
				`${MEDIA_STREAM_URL}?path=${encodeURIComponent(path)}`,
				`${MEDIA_STREAM_URL}?path=${encodeURIComponent(blob)}&mime=image%2Fpng`,
			];
			const sizes = await browser.execute(
				async (sources: string[]) =>
					Promise.all(
						sources.map(async (source) => {
							const image = new Image();
							image.src = source;
							await image.decode();
							return [image.naturalWidth, image.naturalHeight];
						}),
					),
				urls,
			);
			expect(sizes).toEqual([
				[1, 1],
				[1, 1],
				[1, 1],
			]);
		} finally {
			await rm(join(home, "image-cache", id), { recursive: true, force: true });
			await rm(blob, { force: true });
			await rm(metadata, { force: true });
		}
	});

	it("fetches all four resources through both URL generations in the renderer", async () => {
		const home = process.env.AGENT567_HOME;
		if (!home) throw new Error("Missing isolated E2E home");
		const id = `protocol-${randomUUID()}`;
		const plugin = join(home, "plugins", id);
		const theme = join(home, "themes", id);
		const local = await mkdtemp(join(homedir(), ".agent567-protocol-"));
		try {
			await mkdir(plugin, { recursive: true });
			await mkdir(theme, { recursive: true });
			const file = join(local, "sample #1.txt");
			await writeFile(file, "sample");
			await writeFile(join(plugin, "entry.js"), "export default 1");
			await writeFile(join(theme, "style.css"), "body {}");
			const urls = [
				createLocalFileUrl(file),
				`agent567-media://local/stream?path=${encodeURIComponent(file)}`,
				`agent567-plugin://${id}/entry.js?v=1`,
				`agent567-theme://remote--${id}/style.css?v=1`,
			];
			for (const prefix of ["agent567", "vetta"]) {
				const results = await browser.execute(
					async (resources: string[]) => Promise.all(resources.map(async (url) => (await fetch(url)).text())),
					urls.map((url) => url.replace(/^agent567-/, `${prefix}-`)),
				);
				expect(results).toEqual(["sample", "sample", "export default 1", "body {}"]);
			}
		} finally {
			await Promise.all([local, plugin, theme].map((dir) => rm(dir, { recursive: true, force: true })));
		}
	});
});
