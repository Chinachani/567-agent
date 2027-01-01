import { createHash } from "node:crypto";
import { z } from "zod";
import { pluginArchiveKind } from "../../plugins/plugin-archive-format.js";
import { type GitHubAddress, safeSegment } from "./github-address.js";

const MB = 1024 * 1024;
const repositorySchema = z.object({ id: z.number().int().positive(), full_name: z.string() });
const releaseSchema = z.object({
	tag_name: z.string(),
	draft: z.boolean(),
	prerelease: z.boolean(),
	assets: z.array(z.object({ name: z.string(), size: z.number().int().nonnegative(), digest: z.string().nullish() })),
});
const downloadHosts = new Set([
	"api.github.com",
	"github.com",
	"codeload.github.com",
	"release-assets.githubusercontent.com",
	"objects.githubusercontent.com",
	"github-releases.githubusercontent.com",
]);

export class GitHubInstallError extends Error {
	constructor(
		readonly code:
			| "address"
			| "notFound"
			| "network"
			| "limited"
			| "unsafe"
			| "large"
			| "expired"
			| "conflict"
			| "failed",
	) {
		super(`github-install:${code}`);
	}
}

/** Only public GitHub endpoints. Never forward marketplace credentials, cookies or arbitrary asset URLs. */
export class GitHubClient {
	constructor(private readonly fetcher: typeof fetch = fetch) {}

	private async download(url: string, signal: AbortSignal, limit: number): Promise<Buffer> {
		const timeout = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
		let target = new URL(url);
		for (let redirect = 0; redirect <= 4; redirect++) {
			if (
				target.protocol !== "https:" ||
				target.port ||
				target.username ||
				target.password ||
				!downloadHosts.has(target.hostname)
			)
				throw new GitHubInstallError("unsafe");
			const response = await this.fetcher(target.href, {
				signal: timeout,
				redirect: "manual",
				credentials: "omit",
				headers: { "User-Agent": "567-Agent-Desktop" },
			});
			const location = response.headers.get("location");
			if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
				await response.body?.cancel();
				if (location && [301, 302, 303, 307, 308].includes(response.status)) {
					target = new URL(location, target);
					continue;
				}
				if (response.status === 404) throw new GitHubInstallError("notFound");
				if (response.status === 429 || response.status === 403) throw new GitHubInstallError("limited");
				throw new GitHubInstallError(response.ok ? "large" : "network");
			}
			const chunks: Uint8Array[] = [];
			let size = 0;
			const reader = response.body.getReader();
			try {
				while (true) {
					const { value, done } = await reader.read();
					if (done) break;
					size += value.byteLength;
					if (size > limit) throw new GitHubInstallError("large");
					chunks.push(value);
				}
				return Buffer.concat(chunks, size);
			} finally {
				await reader.cancel().catch(() => undefined);
			}
		}
		throw new GitHubInstallError("network");
	}

	private async api(path: string, signal: AbortSignal): Promise<unknown> {
		const buffer = await this.download(`https://api.github.com/repos/${path}`, signal, 5 * MB);
		return JSON.parse(buffer.toString("utf8"));
	}

	async repository(name: string, signal: AbortSignal) {
		const repository = repositorySchema.parse(await this.api(name, signal));
		if (repository.full_name.toLowerCase() !== name.toLowerCase()) throw new GitHubInstallError("conflict");
		return repository;
	}

	async archive(name: string, ref: string | undefined, signal: AbortSignal) {
		const path = (ref ?? "HEAD").split("/").map(encodeURIComponent).join("/");
		return this.download(`https://codeload.github.com/${name}/zip/${path}`, signal, 100 * MB);
	}

	async *packages(name: string, address: GitHubAddress, signal: AbortSignal) {
		const path = address.releaseTag ? `tags/${encodeURIComponent(address.releaseTag)}` : "latest";
		const releases =
			address.releaseTag || address.latest
				? [releaseSchema.parse(await this.api(`${name}/releases/${path}`, signal))]
				: z.array(releaseSchema).parse(await this.api(`${name}/releases?per_page=30`, signal));
		const families = new Set<string>();
		let remaining = 100 * MB;
		for (const release of releases) {
			const tag = release.tag_name;
			if (release.draft || (!address.releaseTag && release.prerelease) || !tag.split("/").every(safeSegment))
				continue;
			for (const asset of release.assets) {
				if (!safeSegment(asset.name) || (address.asset && address.asset !== asset.name)) continue;
				const kind = pluginArchiveKind(asset.name);
				if (kind !== "567plugin" && kind !== "vettapkg") continue;
				const family = asset.name
					.toLowerCase()
					.replace(/(?:[-_.@]?v?\d+\.\d+[^/]*)?\.(?:567plugin|vettapkg)$/u, "");
				if (families.has(family)) continue;
				if (families.size >= 20 || asset.size > Math.min(remaining, 50 * MB)) throw new GitHubInstallError("large");
				families.add(family);
				const url = `https://github.com/${name}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset.name)}`;
				const buffer = await this.download(url, signal, asset.size);
				const digest = createHash("sha256").update(buffer).digest("hex");
				if (buffer.length !== asset.size || (asset.digest && asset.digest.toLowerCase() !== `sha256:${digest}`))
					throw new GitHubInstallError("unsafe");
				remaining -= buffer.length;
				yield { tag, buffer, digest };
			}
		}
	}
}
