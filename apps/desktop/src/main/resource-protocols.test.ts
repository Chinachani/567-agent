import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createLocalFileUrl } from "../shared/file-protocol.js";
import { createEphemeralMediaUrl } from "./media-protocol.js";
import { revokeEphemeralMediaToken } from "./media-token-store.js";
import { toInstalledPluginUrl } from "./plugins/plugin-package.js";
import { getPluginBlobRef, putPluginBlob } from "./plugins/plugin-storage-service.js";
import { RESOURCE_PROTOCOL_PRIVILEGES, registerResourceProtocols } from "./resource-protocols.js";
import { listThemes } from "./themes/theme-store.js";

type Handler = (request: Request) => Response | Promise<Response>;
const { home, handlers, assertReadable } = await vi.hoisted(async () => {
	const { mkdtemp } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join, normalize } = await import("node:path");
	const home = await mkdtemp(join(tmpdir(), "agent567-protocol-"));
	return {
		home,
		handlers: new Map<string, Handler>(),
		assertReadable(path: string) {
			if (normalize(path) === join(home, "private.txt")) throw new Error("Access denied");
		},
	};
});

vi.mock("electron", () => ({
	app: { isPackaged: false },
	webContents: { getAllWebContents: () => [] },
	protocol: {
		isProtocolHandled: (scheme: string) => handlers.has(scheme),
		handle(scheme: string, handler: Handler) {
			if (handlers.has(scheme)) throw new Error(`Duplicate scheme: ${scheme}`);
			handlers.set(scheme, handler);
		},
	},
}));
vi.mock("@567agent/action-rpc", () => ({ getAgent567HomePath: () => home }));
vi.mock("./credentials/desktop-credential-vault.js", () => ({ getDesktopCredentialVault: () => ({}) }));
vi.mock("./logger.js", () => ({ getAppLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }));
vi.mock("./ipc/fs.js", () => ({ assertPathReadableForPreview: assertReadable }));
vi.mock("./filesystem/filesystem-service.js", () => ({ assertPathReadableForPreview: assertReadable }));
vi.mock("./filesystem/remote-filesystem.js", () => ({
	openRemoteMediaSource: async (path: string) => {
		if (path !== "ssh://work/project/clip.webm") throw new Error("Invalid remote path");
		return { path, size: 0, allowsDeclaredMimeType: false };
	},
}));

async function load(url: string, headers?: HeadersInit): Promise<Response> {
	const handler = handlers.get(new URL(url).protocol.slice(0, -1));
	if (!handler) throw new Error(`Missing handler for ${url}`);
	return handler(new Request(url, { headers }));
}

beforeAll(async () => {
	registerResourceProtocols();
	await writeFile(join(home, "private.txt"), "private");
	await writeFile(join(home, "a #1%.css"), "body {}");
	const plugin = join(home, "plugins", "demo", "versions", "1.0.0");
	await mkdir(plugin, { recursive: true });
	await writeFile(join(plugin, "entry.js"), "export default 1");
	const theme = join(home, "themes", "protocol-demo");
	await mkdir(theme, { recursive: true });
	await writeFile(join(theme, "style.css"), ".theme {}");
	await writeFile(
		join(theme, "theme.json"),
		JSON.stringify({
			id: "protocol-demo",
			displayName: { en: "Demo" },
			version: "1.0.0",
			sdkVersion: "1",
			entry: "entry.js",
			styles: ["style.css"],
			moduleFederation: { remoteName: "demo", expose: "./theme" },
		}),
	);
});

afterAll(() => rm(home, { recursive: true, force: true }));

it("declares and binds each scheme once, with streaming limited to files and media", () => {
	registerResourceProtocols();
	const names = [
		...["host", "plugin", "theme", "media", "file"].flatMap((kind) => [`agent567-${kind}`, `vetta-${kind}`]),
	].sort();
	expect(RESOURCE_PROTOCOL_PRIVILEGES.map(({ scheme }) => scheme).sort()).toEqual(names);
	expect([...handlers.keys()].sort()).toEqual(names);
	for (const { scheme, privileges } of RESOURCE_PROTOCOL_PRIVILEGES) {
		expect(privileges).toEqual({
			standard: true,
			secure: true,
			supportFetchAPI: true,
			corsEnabled: true,
			...(/-(file|media)$/.test(scheme) && { stream: true }),
		});
	}
});

describe.each(["agent567", "vetta"])("%s resources", (prefix) => {
	const alias = (url: string) => url.replace(/^agent567-/, `${prefix}-`);

	it("resolves relative files and preserves encoded paths and preview authorization", async () => {
		const page = alias(createLocalFileUrl(join(home, "index.html")));
		const style = new URL("a%20%231%25.css", page);
		expect(style.href).toBe(alias(createLocalFileUrl(join(home, "a #1%.css"))));
		expect(await (await load(style.href)).text()).toBe("body {}");
		const path = join(home, "private.txt");
		expect((await load(alias(createLocalFileUrl(path)))).status).toBe(403);
		expect((await load(`${prefix}-media://local/stream?path=${encodeURIComponent(path)}`)).status).toBe(403);
		expect((await load(style.href.replace("://local/", "://other/"))).status).toBe(403);
	});

	it("keeps SSH paths remote and ignores declared MIME outside plugin data", async () => {
		const path = "ssh://work/project/clip.webm";
		expect((await load(alias(createLocalFileUrl(path)))).status).toBe(200);
		const response = await load(
			`${prefix}-media://local/stream?path=${encodeURIComponent(path)}&kind=video&mime=text/html`,
		);
		expect(response.headers.get("content-type")).toBe("video/webm");
	});

	it("serves stored blobs with Range and honors revocation of opaque inputs", async () => {
		const blob = await putPluginBlob("demo", {
			data: Buffer.from("abcdef").toString("base64"),
			mimeType: "image/png",
		});
		expect(blob.url).toMatch(/^agent567-media:\/\/local\/stream\?/);
		expect(await getPluginBlobRef("demo", blob.id)).toEqual(blob);
		const response = await load(alias(blob.url), { Range: "bytes=1-3" });
		expect(response.status).toBe(206);
		expect(response.headers.get("content-range")).toBe("bytes 1-3/6");
		expect(response.headers.get("content-type")).toBe("image/png");
		expect(await response.text()).toBe("bcd");
		const url = createEphemeralMediaUrl(join(home, "a #1%.css"), "text/css");
		expect(url).toMatch(/^agent567-media:\/\/local\/stream\?token=[a-f0-9-]+$/);
		expect(await (await load(alias(url))).text()).toBe("body {}");
		revokeEphemeralMediaToken(new URL(url).searchParams.get("token") ?? "");
		expect((await load(alias(url))).status).toBe(410);
	});

	it("loads versioned plugin and theme resources and rejects escaped paths", async () => {
		const plugin = alias(toInstalledPluginUrl("demo", "1.0.0", "entry.js"));
		const script = await load(plugin);
		expect(script.headers.get("cache-control")).toBe("no-store");
		expect(await script.text()).toBe("export default 1");
		const theme = listThemes().find((item) => item.id === "protocol-demo");
		expect(theme?.entryUrl).toBe("agent567-theme://remote--protocol-demo/entry.js?v=1.0.0");
		expect(theme?.styleUrls).toEqual(["agent567-theme://remote--protocol-demo/style.css?v=1.0.0"]);
		const style = await load(alias(theme?.styleUrls[0] ?? ""));
		expect(style.headers.get("cache-control")).toContain("immutable");
		expect(await style.text()).toBe(".theme {}");
		for (const host of ["plugin://demo", "theme://remote--protocol-demo"]) {
			expect((await load(`${prefix}-${host}/..%2F..%2Fprivate.txt`)).status).toBe(403);
			expect((await load(`${prefix}-${host}/%ZZ`)).status).toBe(403);
		}
		expect((await load(`${prefix}-theme://invalid--protocol-demo/style.css`)).status).toBe(400);
	});
});
