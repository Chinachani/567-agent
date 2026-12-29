import { expect, it, vi } from "vitest";
import { MORETOOLS_GITHUB_PROXY_URL } from "../shared/github-download-source.js";
import type { FileFetch } from "./downloads/range-download.js";
import { githubInstallerMirrors, resolveGitHubInstaller } from "./github-proxy-discovery.js";

const base = "https://github.com/Chinachani/567-agent/releases";
const asset = new URL(`${base}/download/v2.0.1/567-Agent-2.0.1-win-x64.exe`);
const size = 439106000;
const installer = resolveGitHubInstaller(asset, "2.0.1", size)!;
const signal = new AbortController().signal;
const range = { status: 206, headers: { "Content-Range": `bytes 0-3/${size}` } };

function pending(signal: AbortSignal): Promise<Response> {
	return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
}

it.each([
	["567-Agent-2.0.1-win-x64.exe", size, "4d5a9000"],
	["567-agent-2.0.1-amd64.deb", 360023284, "213c6172"],
	["567-agent-2.0.1.AppImage", 408854703, "7f454c46"],
	["567-agent-2.0.1.rpm", 334682338, "edabeedb"],
	["567-Agent-2.0.1-mac-arm64.zip", 2048, "504b0304"],
] as const)(
	"pins the generic feed for %s and probes the selected package while MoreTools is stalled",
	async (name, bytes, magic) => {
		const selected = resolveGitHubInstaller(new URL(`${base}/latest/download/${name}`), "2.0.1", bytes)!;
		const winner = `https://github.cnxiaobai.com/${base}/download/v2.0.1/${name}`;
		const requests = new Map<string, RequestInit>();
		const fetch: FileFetch = async (url, init) => {
			requests.set(url, init);
			if (url !== winner) return pending(init.signal!);
			return new Response(Buffer.from(magic, "hex"), {
				status: 206,
				headers: { "content-range": `Bytes 0-3/${bytes}` },
			});
		};
		const first = await githubInstallerMirrors(selected, fetch, signal, "auto").next();
		expect(first.value?.href).toBe(winner);
		expect(requests.get(winner)).toMatchObject({
			credentials: "omit",
			redirect: "error",
			headers: { Range: "bytes=0-3", "Accept-Encoding": "identity" },
		});
		expect(requests.get(MORETOOLS_GITHUB_PROXY_URL)?.signal?.aborted).toBe(true);
		expect(requests.get(`https://ghproxy.net/${selected.url.href}`)?.signal?.aborted).toBe(true);
		expect(requests.get(`https://ghproxy.monkeyray.net/${selected.url.href}`)?.signal?.aborted).toBe(true);
	},
);

it.each([
	new Response("access denied"),
	new Response("<htm", range),
	new Response("MZ extra", range),
	new Response("MZ", range),
	new Response("MZok", { status: 206, headers: { "Content-Range": "bytes 0-3/1024" } }),
	new Response("MZok", { status: 206, headers: { "Content-Range": `bytes 1-4/${size}` } }),
	new Response("MZok", { status: 206, headers: { ...range.headers, "Content-Length": "40" } }),
	new Response("MZok", { status: 206, headers: { ...range.headers, "Content-Encoding": "gzip" } }),
	new Response(null, { status: 302, headers: { location: "https://localhost/" } }),
])("rejects an invalid range, size or signature before using the official source", async (broken) => {
	const fetch: FileFetch = async (url) => {
		if (url.startsWith("https://ghproxy.net/")) return broken;
		return new Response(null, { status: 403 });
	};
	expect((await githubInstallerMirrors(installer, fetch, signal, "auto").next()).done).toBe(true);
});

it("uses a later directory candidate despite slow hosts, duplicate listings, DNS failures and rate limits", async () => {
	const directory = ["ghproxy.net", "slow.example", "dns.example", "busy.example", "working.example"]
		.map((name) => `<code>https://${name}/</code>`)
		.join("");
	const requests: string[] = [];
	const fetch: FileFetch = async (url, init) => {
		requests.push(url);
		if (url === MORETOOLS_GITHUB_PROXY_URL) return new Response(directory);
		switch (new URL(url).hostname) {
			case "slow.example":
				return pending(init.signal!);
			case "dns.example":
				throw new Error("DNS");
			case "working.example":
				return new Response("MZok", range);
			default:
				return new Response(null, { status: 429 });
		}
	};
	const first = await githubInstallerMirrors(installer, fetch, signal, "auto").next();
	expect(first.value?.href).toBe(`https://working.example/${asset.href}`);
	expect(requests.filter((url) => url.startsWith("https://ghproxy.net/"))).toHaveLength(1);
});

it("ends a stalled directory search within the shared deadline even with hundreds of candidates", async () => {
	vi.useFakeTimers();
	const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
		const controller = new AbortController();
		setTimeout(() => controller.abort(), milliseconds);
		return controller.signal;
	});
	try {
		const directory = Array.from({ length: 150 }, (_, index) => `<span>https://mirror${index}.example/</span>`).join(
			"",
		);
		const requests: AbortSignal[] = [];
		const fetch: FileFetch = async (url, init) => {
			if (url === MORETOOLS_GITHUB_PROXY_URL) return new Response(directory);
			requests.push(init.signal!);
			return pending(init.signal!);
		};
		const first = githubInstallerMirrors(installer, fetch, signal, "auto").next();
		await vi.advanceTimersByTimeAsync(8_000);
		await expect(first).resolves.toMatchObject({ done: true });
		expect(requests.length).toBeGreaterThan(5);
		expect(requests.every((request) => request.aborted)).toBe(true);
	} finally {
		timeout.mockRestore();
		vi.useRealTimers();
	}
});

it("aborts all pending requests on pause instead of selecting another source", async () => {
	const controller = new AbortController();
	const signals: AbortSignal[] = [];
	const first = githubInstallerMirrors(
		installer,
		async (_url, init) => {
			signals.push(init.signal!);
			return pending(init.signal!);
		},
		controller.signal,
		"auto",
	).next();
	controller.abort();
	await expect(first).rejects.toThrow();
	expect(signals.length).toBeGreaterThan(0);
	expect(signals.every((item) => item.aborted)).toBe(true);
});

it("does not mirror decorated URLs, unrelated assets, metadata or inconsistent releases", () => {
	for (const url of [
		`${asset.href}?key=fixture`,
		`${asset.href}#fragment`,
		asset.href.replace("Chinachani", "another"),
		asset.href.replace("github.com", "other.com"),
		asset.href.replace("github.com", "fixture@github.com"),
		asset.href.replace("v2.0.1", "v2.0.2"),
		`${asset.href}.blockmap`,
		`${base}/latest/download/latest.yml`,
		`${base}/download/v2.0.1/latest-linux.yml`,
	])
		expect(resolveGitHubInstaller(new URL(url), "2.0.1", size)).toBeNull();
	for (const bytes of [undefined, -1, 0, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
		expect(resolveGitHubInstaller(asset, "2.0.1", bytes)).toBeNull();
	}
});

it("uses just the selected fixed prefix, without probing other services", async () => {
	const fetch = vi.fn();
	const mirrors = githubInstallerMirrors(installer, fetch, signal, new URL("https://gh-proxy.com/"));
	expect((await mirrors.next()).value?.href).toBe(`https://gh-proxy.com/${asset.href}`);
	expect((await mirrors.next()).done).toBe(true);
	expect(fetch).not.toHaveBeenCalled();
});
