import { type DefaultTreeAdapterMap, parseFragment } from "parse5";

export type GitHubUpdateSource = "github" | "gh-proxy" | "auto" | "custom";

export const GH_PROXY_UPDATE_PREFIX = "https://gh-proxy.com/";
export const MORETOOLS_GITHUB_PROXY_URL = "https://www.moretools.app/zh-CN/github-proxy";
export const AUTO_GITHUB_PROXY_PREFIXES = [
	"https://github.cnxiaobai.com/",
	"https://ghproxy.monkeyray.net/",
	"https://ghproxy.net/",
];

/** Normalize a user supplied HTTPS URL prefix or return null when it is unsafe/invalid. */
export function normalizeGitHubUpdateProxyUrl(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (trimmed.includes("?") || trimmed.includes("#")) return null;
	try {
		const url = new URL(trimmed);
		if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) {
			return null;
		}
		const normalizedPath = url.pathname.replace(/\/+$/, "");
		return `${url.origin}${normalizedPath}/`;
	} catch {
		return null;
	}
}

/** Resolve the optional GitHub URL prefix selected by persisted update settings. */
export function resolveGitHubUpdateProxyPrefix(source: GitHubUpdateSource, customProxyUrl: unknown): string | null {
	if (source === "github") return null;
	if (source === "auto") return null;
	if (source === "gh-proxy") return GH_PROXY_UPDATE_PREFIX;
	return normalizeGitHubUpdateProxyUrl(customProxyUrl);
}

export function parseMoreToolsGitHubProxyPrefixes(html: string): string[] {
	// Only literal host names in the listing are candidates, never hrefs or embedded scripts.
	const nodes: DefaultTreeAdapterMap["node"][] = [parseFragment(html)];
	const prefixes = new Set<string>();
	while (nodes.length) {
		const node = nodes.pop()!;
		if ("tagName" in node && /^(script|style|noscript|template|textarea|title|svg)$/.test(node.tagName)) continue;
		if ("childNodes" in node) {
			for (let index = node.childNodes.length - 1; index >= 0; index--) nodes.push(node.childNodes[index]);
		}
		if (!("value" in node)) continue;
		const value = node.value.trim();
		if (!/^https:\/\/(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}\/?$/i.test(value)) continue;
		const prefix = normalizeGitHubUpdateProxyUrl(value);
		if (!prefix) continue;
		const { hostname } = new URL(prefix);
		if (
			/(^|\.)(moretools\.app|github\.com|githubusercontent\.com|localhost|local|internal|lan|home\.arpa)$/.test(
				hostname,
			)
		)
			continue;
		prefixes.add(prefix);
	}
	return [...prefixes];
}

/** Prefix a known public github.com URL while leaving every other host untouched. */
export function applyGitHubUpdateProxyPrefix(url: string, prefix: string): string {
	if (!url.startsWith("https://github.com/")) return url;
	return `${prefix}${url}`;
}
