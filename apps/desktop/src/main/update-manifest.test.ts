import { createHash } from "node:crypto";
import { CancellationError, CancellationToken } from "builder-util-runtime";
import type { AppUpdater } from "electron-updater";
import type { ElectronHttpExecutor } from "electron-updater/out/electronHttpExecutor.js";
import { GenericProvider } from "electron-updater/out/providers/GenericProvider.js";
import { describe, expect, it, vi } from "vitest";
import { installOfficialManifestReader, type ManifestExecutor } from "./update-manifest.js";
import { RELEASES_PAGE } from "./update-release-history.js";

const manifest = "version: 2.0.2\nfiles:\n  - url: 567-agent-2.0.2-amd64.deb\n    sha512: test\n";
const api = "https://api.github.com/repos/Chinachani/567-agent/releases";
const request = {
	protocol: "https:",
	hostname: "github.com",
	path: "/Chinachani/567-agent/releases/latest/download/latest.yml",
};

function release(name: string) {
	return {
		draft: false,
		prerelease: false,
		tag_name: "v2.0.2",
		html_url: `${RELEASES_PAGE}/tag/v2.0.2`,
		assets: [
			{
				id: 5,
				name,
				state: "uploaded",
				browser_download_url: `${RELEASES_PAGE}/download/v2.0.2/${name}`,
				size: manifest.length,
				digest: `sha256:${createHash("sha256").update(manifest).digest("hex")}`,
			},
		],
	};
}

describe("official update manifest", () => {
	it.each(["win32", "linux"] as const)(
		"reads the real %s generic feed through the GitHub API with a cache buster",
		async (platform) => {
			const original = vi.fn().mockRejectedValue(new Error("github.com timed out"));
			const executor: ManifestExecutor = { request: original };
			const name = platform === "win32" ? "latest.yml" : "latest-linux.yml";
			const fetch = vi.fn(async (url: string, init: RequestInit) => {
				expect(init.credentials).toBe("omit");
				expect(new Headers(init.headers).has("x-user-staging-id")).toBe(false);
				if (url === `${api}/latest`) return Response.json(release(name));
				expect(url).toBe(`${api}/assets/5`);
				expect(new Headers(init.headers).get("accept")).toBe("application/octet-stream");
				return new Response(manifest);
			});
			installOfficialManifestReader(executor, fetch);
			const provider = new GenericProvider(
				{ provider: "generic", url: `${RELEASES_PAGE}/latest/download` },
				{ isAddNoCacheQuery: true } as unknown as AppUpdater,
				{ platform, executor: executor as ElectronHttpExecutor, isUseMultipleRangeRequest: true },
			);
			provider.setRequestHeaders({ "x-user-staging-id": "local" });
			const update = await provider.getLatestVersion();
			expect(update.version).toBe("2.0.2");
			expect(provider.resolveFiles(update)[0].url.href).toBe(
				`${RELEASES_PAGE}/latest/download/567-agent-2.0.2-amd64.deb`,
			);
			expect(original).not.toHaveBeenCalled();
			expect(fetch).toHaveBeenCalledTimes(2);
		},
	);

	it.each(["corrupt", "oversized", "foreign", "prerelease", "no digest", "rate limited"])(
		"returns to the original official feed on %s data",
		async (failure) => {
			const original = vi.fn().mockResolvedValue("original");
			const executor: ManifestExecutor = { request: original };
			const info = release("latest.yml");
			if (failure === "foreign") info.assets[0].browser_download_url = "https://example.com/latest.yml";
			if (failure === "prerelease") info.prerelease = true;
			if (failure === "no digest") info.assets[0].digest = "";
			const fetch = vi.fn(async (url: string) => {
				if (failure === "rate limited") return new Response("", { status: 429 });
				if (url === `${api}/latest`) return Response.json(info);
				return new Response(failure === "oversized" ? `${manifest}extra` : manifest.replace("2.0.2", "9.9.9"));
			});
			installOfficialManifestReader(executor, fetch);
			await expect(executor.request(request)).resolves.toBe("original");
			expect(original).toHaveBeenCalledOnce();
			expect(fetch).toHaveBeenCalledTimes(["corrupt", "oversized"].includes(failure) ? 2 : 1);
		},
	);

	it("leaves custom feeds and requests alone and stops immediately on cancellation", async () => {
		const original = vi.fn().mockResolvedValue("original");
		const executor: ManifestExecutor = { request: original };
		const fetch = vi.fn(
			async (_url: string, init: RequestInit) =>
				new Promise<Response>((_, reject) => {
					init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
				}),
		);
		installOfficialManifestReader(executor, fetch);
		await executor.request({ ...request, hostname: "private.example" });
		await executor.request({ ...request, path: `${request.path}?custom=1` });
		expect(fetch).not.toHaveBeenCalled();
		const token = new CancellationToken();
		const pending = executor.request(request, token);
		token.cancel();
		await expect(pending).rejects.toBeInstanceOf(CancellationError);
		expect(original).toHaveBeenCalledTimes(2);
	});
});
