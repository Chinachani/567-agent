import {
	AUTO_GITHUB_PROXY_PREFIXES,
	applyGitHubUpdateProxyPrefix,
	MORETOOLS_GITHUB_PROXY_URL,
	parseMoreToolsGitHubProxyPrefixes,
} from "../shared/github-download-source.js";
import type { FileFetch } from "./downloads/range-download.js";
import { RELEASES_PAGE } from "./update-release-history.js";

const DISCOVERY_TIMEOUT_MS = 8_000;
const PROBE_TIMEOUT_MS = 5_500;
const MAX_MIRROR_TRANSFERS = 3;
const MAGIC = new Map([
	["exe", "4d5a"],
	["appimage", "7f454c46"],
	["deb", "213c6172"],
	["rpm", "edabeedb"],
	["zip", "504b0304"],
]);

export interface GitHubInstaller {
	url: URL;
	size: number;
	magic: string;
}

/** Generic feeds use latest/download. Pin both the mirror and fallback to the checked release. */
export function resolveGitHubInstaller(asset: URL, version: string, size?: number): GitHubInstaller | null {
	if (!size || !Number.isSafeInteger(size) || size < 4 || !/^\d+\.\d+\.\d+$/.test(version)) return null;
	const name = asset.pathname.split("/").at(-1) ?? "";
	if (!/^[\w.-]+$/.test(name)) return null;
	const magic = MAGIC.get(name.split(".").at(-1)?.toLowerCase() ?? "");
	const pinned = `${RELEASES_PAGE}/download/v${version}/${name}`;
	if (!magic || (asset.href !== pinned && asset.href !== `${RELEASES_PAGE}/latest/download/${name}`)) return null;
	return { url: new URL(pinned), size, magic };
}

export async function readLimited(response: Response, limit: number): Promise<Buffer> {
	if (!response.body) throw new Error("Missing GitHub mirror response");
	const reader = response.body.getReader();
	const parts: Uint8Array[] = [];
	let length = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) return Buffer.concat(parts);
			length += value.length;
			if (length > limit) throw new Error("GitHub mirror response too large");
			parts.push(value);
		}
	} finally {
		void reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

async function probe(
	installer: GitHubInstaller,
	prefix: string,
	fetch: FileFetch,
	deadline: AbortSignal,
): Promise<string> {
	const signal = AbortSignal.any([deadline, AbortSignal.timeout(PROBE_TIMEOUT_MS)]);
	const response = await fetch(applyGitHubUpdateProxyPrefix(installer.url.href, prefix), {
		headers: { Range: "bytes=0-3", "Accept-Encoding": "identity" },
		credentials: "omit",
		redirect: "error",
		signal,
	});
	const length = response.headers.get("content-length");
	if (
		response.status !== 206 ||
		response.headers.get("content-range")?.toLowerCase() !== `bytes 0-3/${installer.size}` ||
		(length !== null && length !== "4") ||
		(response.headers.get("content-encoding") ?? "identity").toLowerCase() !== "identity"
	) {
		void response.body?.cancel().catch(() => {});
		throw new Error("Invalid installer range");
	}
	const header = await readLimited(response, 4);
	signal.throwIfAborted();
	if (header.length !== 4 || !header.toString("hex").startsWith(installer.magic))
		throw new Error("Invalid installer header");
	return prefix;
}

async function probeDirectory(
	installer: GitHubInstaller,
	fetch: FileFetch,
	excluded: Set<string>,
	deadline: AbortSignal,
) {
	const page = await fetch(MORETOOLS_GITHUB_PROXY_URL, {
		signal: AbortSignal.any([deadline, AbortSignal.timeout(PROBE_TIMEOUT_MS)]),
		credentials: "omit",
		redirect: "error",
	});
	if (page.status !== 200) {
		void page.body?.cancel().catch(() => {});
		throw new Error("GitHub proxy directory unavailable");
	}
	const candidates = parseMoreToolsGitHubProxyPrefixes((await readLimited(page, 1024 * 1024)).toString())
		.filter((prefix) => !AUTO_GITHUB_PROXY_PREFIXES.includes(prefix) && !excluded.has(prefix))
		.slice(0, 16);
	// A slow host must not block the other worker from trying the next candidate.
	async function nextAvailable(): Promise<string> {
		while (candidates.length && !deadline.aborted) {
			const prefix = candidates.shift()!;
			try {
				return await probe(installer, prefix, fetch, deadline);
			} catch {
				// Skip timeouts, rate limits and responses that are not this installer.
			}
		}
		throw new Error("No usable GitHub mirror");
	}
	return Promise.any([nextAvailable(), nextAvailable()]);
}

/** The caller advances only when a verified candidate fails during the transfer. */
export async function* githubInstallerMirrors(
	installer: GitHubInstaller,
	fetch: FileFetch,
	signal: AbortSignal,
	source: "auto" | URL,
) {
	signal.throwIfAborted();
	if (source !== "auto") {
		yield new URL(applyGitHubUpdateProxyPrefix(installer.url.href, source.href));
		return;
	}
	const failed = new Set<string>();
	while (failed.size < MAX_MIRROR_TRANSFERS) {
		signal.throwIfAborted();
		const race = new AbortController();
		const deadline = AbortSignal.any([signal, race.signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]);
		let winner: string;
		try {
			const probes = AUTO_GITHUB_PROXY_PREFIXES.filter((prefix) => !failed.has(prefix)).map((prefix) =>
				probe(installer, prefix, fetch, deadline),
			);
			winner = await Promise.any([...probes, probeDirectory(installer, fetch, failed, deadline)]);
		} catch {
			signal.throwIfAborted();
			return;
		} finally {
			race.abort();
		}
		signal.throwIfAborted();
		failed.add(winner);
		yield new URL(applyGitHubUpdateProxyPrefix(installer.url.href, winner));
	}
}
