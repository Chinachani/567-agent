import { afterEach, expect, it, vi } from "vitest";
import { MORETOOLS_GITHUB_PROXY_URL } from "../shared/github-download-source.js";
import { discoverGitHubProxyPrefix } from "./github-proxy-discovery.js";

const asset = new URL("https://github.com/Chinachani/567-agent/releases/download/v2.0.0/567-Agent-2.0.0-win-x64.exe");
const signal = new AbortController().signal;
const directory =
	'<script src="https://analytics.example/"></script><span>https://first.example/</span><span>https://second.example/</span>';
const range = { status: 206, headers: { "Content-Range": "bytes 0-3/1024" } };
afterEach(() => vi.unstubAllGlobals());

it.each([new Response("access denied"), new Response("<htm", range), new Response("MZ extra", range)])(
	"skips broken mirrors and checks a bounded byte range",
	async (broken) => {
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(new Response(directory))
			.mockResolvedValueOnce(broken)
			.mockResolvedValueOnce(new Response("MZok", range));
		vi.stubGlobal("fetch", fetch);
		await expect(discoverGitHubProxyPrefix(asset, signal)).resolves.toBe("https://second.example/");
		expect(fetch).toHaveBeenNthCalledWith(
			2,
			`https://first.example/${asset.href}`,
			expect.objectContaining({ credentials: "omit", headers: expect.objectContaining({ Range: "bytes=0-3" }) }),
		);
	},
);

it("uses the packaged source when the discovery page is unavailable", async () => {
	const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 403 }));
	vi.stubGlobal("fetch", fetch);
	await expect(discoverGitHubProxyPrefix(asset, signal)).resolves.toBeNull();
	expect(fetch).toHaveBeenCalledExactlyOnceWith(MORETOOLS_GITHUB_PROXY_URL, expect.any(Object));
});

it("does not send private, decorated or unrelated URLs to discovered hosts", async () => {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	for (const url of [
		`${asset.href}?key=fixture`,
		asset.href.replace("Chinachani", "another"),
		asset.href.replace("github.com", "other.com"),
	]) {
		expect(await discoverGitHubProxyPrefix(new URL(url), signal)).toBeNull();
	}
	expect(fetch).not.toHaveBeenCalled();
});

it("keeps a fixed prefix on public installers only, without contacting the directory", async () => {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	const prefix = "https://gh-proxy.com/";
	expect(await discoverGitHubProxyPrefix(asset, signal, prefix)).toBe(prefix);
	expect(await discoverGitHubProxyPrefix(new URL(`${asset.href}?signed=yes`), signal, prefix)).toBeNull();
	expect(fetch).not.toHaveBeenCalled();
});
