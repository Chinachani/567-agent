import { MORETOOLS_GITHUB_PROXY_URL, parseMoreToolsGitHubProxyPrefixes } from "../shared/github-download-source.js";

const DISCOVERY_TIMEOUT_MS = 8_000;
const PROBE_TIMEOUT_MS = 3_500;
const MAGIC = new Map([
	["exe", "4d5a"],
	["appimage", "7f454c46"],
	["deb", "213c6172"],
	["rpm", "edabeedb"],
	["zip", "504b0304"],
]);

async function readLimited(response: Response, limit: number): Promise<Buffer> {
	if (!response.ok || !response.body) throw new Error("Missing GitHub mirror response");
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
		await reader.cancel();
	}
}

/** Only public, versioned packages from the bundled repository are eligible for mirror routing. */
export async function discoverGitHubProxyPrefix(
	asset: URL,
	signal: AbortSignal,
	fixed?: string,
): Promise<string | null> {
	if (!/^https:\/\/github\.com\/Chinachani\/567-agent\/releases\/download\/v\d+\.\d+\.\d+\/[\w.-]+$/.test(asset.href))
		return null;
	if (fixed) return fixed;
	const magic = MAGIC.get(asset.pathname.split(".").at(-1)?.toLowerCase() ?? "");
	if (!magic) return null;
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]);
	try {
		const page = await fetch(MORETOOLS_GITHUB_PROXY_URL, { signal: deadline, credentials: "omit" });
		const prefixes = parseMoreToolsGitHubProxyPrefixes((await readLimited(page, 1024 * 1024)).toString());
		// Probe a pair at a time so one slow host cannot consume the entire discovery budget.
		for (let i = 0; i < Math.min(prefixes.length, 12) && !deadline.aborted; i += 2) {
			const pair = new AbortController();
			try {
				return await Promise.any(
					prefixes.slice(i, i + 2).map(async (prefix) => {
						const response = await fetch(`${prefix}${asset.href}`, {
							headers: { Range: "bytes=0-3", "Accept-Encoding": "identity" },
							credentials: "omit",
							signal: AbortSignal.any([deadline, pair.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]),
						});
						if (
							response.status !== 206 ||
							!/^bytes 0-3\/[1-9]\d+$/.test(response.headers.get("content-range") ?? "")
						) {
							await response.body?.cancel();
							throw new Error("Mirror does not support byte ranges");
						}
						const header = await readLimited(response, 4);
						if (header.length !== 4 || !header.toString("hex").startsWith(magic)) {
							throw new Error("Invalid installer header");
						}
						return prefix;
					}),
				);
			} catch {
				// Neither host returned an installer. Try the next pair.
			} finally {
				pair.abort();
			}
		}
	} catch {
		// Discovery is best effort. The original URL is always available.
	}
	return null;
}
