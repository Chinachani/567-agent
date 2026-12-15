import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createLocalFileUrl } from "../src/shared/file-protocol.js";

describe("desktop resource protocols", () => {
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
