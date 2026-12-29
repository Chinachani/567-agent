import { createHash } from "node:crypto";
import type { RequestOptions } from "node:http";
import { CancellationError } from "builder-util-runtime";
import type { ElectronHttpExecutor } from "electron-updater/out/electronHttpExecutor.js";
import type { FileFetch } from "./downloads/range-download.js";
import { readLimited } from "./github-proxy-discovery.js";
import { RELEASES_PAGE } from "./update-release-history.js";

const RELEASES_API = "https://api.github.com/repos/Chinachani/567-agent/releases";
const MAX_MANIFEST_BYTES = 256 * 1024;

export type ManifestExecutor = Pick<ElectronHttpExecutor, "request">;

function officialManifest(options: RequestOptions): string | undefined {
	if (
		options.protocol !== "https:" ||
		options.hostname !== "github.com" ||
		options.port ||
		options.auth ||
		(options.method && options.method !== "GET")
	)
		return undefined;
	// GenericProvider appends a cache buster, but custom feed queries must stay on their own transport.
	return /^\/Chinachani\/567-agent\/releases\/latest\/download\/(latest(?:-linux)?\.yml)(?:\?noCache=[a-z0-9]+)?$/.exec(
		options.path ?? "",
	)?.[1];
}

async function readManifest(name: string, fetch: FileFetch, signal: AbortSignal): Promise<string> {
	const request = async (url: string, binary: boolean, limit: number) => {
		const response = await fetch(url, {
			credentials: "omit",
			redirect: binary ? "follow" : "error",
			signal,
			headers: { Accept: binary ? "application/octet-stream" : "application/vnd.github+json" },
		});
		if (response.status !== 200) {
			void response.body?.cancel().catch(() => {});
			throw new Error("Release metadata unavailable");
		}
		return readLimited(response, limit);
	};
	const release = JSON.parse((await request(`${RELEASES_API}/latest`, false, 1024 * 1024)).toString());
	const tag = release?.tag_name;
	if (
		release?.draft !== false ||
		release.prerelease !== false ||
		typeof tag !== "string" ||
		!/^v\d+\.\d+\.\d+$/.test(tag) ||
		release.html_url !== `${RELEASES_PAGE}/tag/${tag}` ||
		!Array.isArray(release.assets)
	) {
		throw new Error("Invalid stable release");
	}
	const asset = release.assets.find((item: { name?: string }) => item?.name === name);
	if (
		!Number.isSafeInteger(asset?.id) ||
		asset.id < 1 ||
		asset.state !== "uploaded" ||
		asset.browser_download_url !== `${RELEASES_PAGE}/download/${tag}/${name}` ||
		!Number.isSafeInteger(asset.size) ||
		asset.size < 1 ||
		asset.size > MAX_MANIFEST_BYTES ||
		typeof asset.digest !== "string" ||
		!/^sha256:[a-f0-9]{64}$/.test(asset.digest)
	) {
		throw new Error("Missing release manifest");
	}
	// GitHub serves the asset directly or redirects to its release CDN. Verify the original bytes before parsing YAML.
	const bytes = await request(`${RELEASES_API}/assets/${asset.id}`, true, asset.size);
	if (bytes.length !== asset.size || `sha256:${createHash("sha256").update(bytes).digest("hex")}` !== asset.digest) {
		throw new Error("Release manifest checksum mismatch");
	}
	return bytes.toString("utf8");
}

/** github.com can time out even when api.github.com and the release CDN are reachable. */
export function installOfficialManifestReader(executor: ManifestExecutor, fetch: FileFetch): void {
	const original = executor.request.bind(executor);
	executor.request = async (options, token, data) => {
		const name = data == null && officialManifest(options);
		if (!name) return original(options, token, data);
		if (token?.cancelled) throw new CancellationError();
		const controller = new AbortController();
		const cancel = () => controller.abort(new CancellationError());
		token?.on("cancel", cancel);
		try {
			const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
			const manifest = await readManifest(name, fetch, signal);
			signal.throwIfAborted();
			return manifest;
		} catch {
			controller.signal.throwIfAborted();
			return original(options, token, data);
		} finally {
			token?.off("cancel", cancel);
		}
	};
}
