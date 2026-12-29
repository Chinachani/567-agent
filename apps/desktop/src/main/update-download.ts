import type { DownloadOptions } from "builder-util-runtime";
import { CancellationError } from "builder-util-runtime";
import type { ResolvedUpdateFileInfo } from "electron-updater";
import { type GitHubUpdateSource, resolveGitHubUpdateProxyPrefix } from "../shared/github-download-source.js";
import {
	type FileDownloadOptions,
	type FileFetch,
	LegacyDownloadRequired,
	RangeFileDownloader,
} from "./downloads/range-download.js";
import { type GitHubInstaller, githubInstallerMirrors, resolveGitHubInstaller } from "./github-proxy-discovery.js";

export type UpdateFetch = FileFetch;
const MAX_INSTALLER_BYTES = 8 * 1024 * 1024 * 1024;
const MIRROR_STALL_MS = 15_000;

interface UpdateSourceSettings {
	updateSource?: GitHubUpdateSource;
	updateProxyUrl?: string;
}

interface InstallerPlan {
	installer: GitHubInstaller;
	sha512: string;
	mirror: "auto" | URL | null;
}

/** Preserve metadata, differential transfer, checksums and platform installation. */
export class UpdateDownloader {
	private readonly downloader: RangeFileDownloader;
	private readonly plans = new WeakMap<DownloadOptions["cancellationToken"], Map<string, InstallerPlan>>();

	constructor(
		cacheRoot: string,
		private readonly fetch: UpdateFetch,
		private readonly readSource?: () => UpdateSourceSettings,
	) {
		this.downloader = new RangeFileDownloader(cacheRoot, fetch);
	}

	// electron-updater forwards the cancellation token and checksum to its executor, but omits size.
	// Keep the official file list and source choice scoped to this download, including multi-asset feeds.
	prepare(token: DownloadOptions["cancellationToken"], version: string, files: ResolvedUpdateFileInfo[]): boolean {
		if (!this.readSource) return false;
		const { updateSource = "github", updateProxyUrl } = this.readSource();
		const fixed = resolveGitHubUpdateProxyPrefix(updateSource, updateProxyUrl);
		const mirror = updateSource === "auto" ? "auto" : fixed ? new URL(fixed) : null;
		const plans = new Map<string, InstallerPlan>();
		for (const { url, info } of files) {
			const installer = resolveGitHubInstaller(url, version, info.size);
			if (installer && installer.size <= MAX_INSTALLER_BYTES && info.sha512) {
				plans.set(url.href, { installer, sha512: info.sha512, mirror });
			}
		}
		if (!plans.size) return false;
		this.plans.set(token, plans);
		return mirror !== null;
	}

	async download(
		url: URL,
		destination: string,
		options: DownloadOptions,
		legacy?: UpdaterDownloadExecutor["download"],
	): Promise<string> {
		if (!options.sha512 && !options.sha2) throw new Error("An update checksum is required");
		const controller = new AbortController();
		const cancel = () => controller.abort(new CancellationError());
		if (options.cancellationToken.cancelled) throw new CancellationError();
		options.cancellationToken.on("cancel", cancel);
		try {
			const headers = new Headers();
			for (const [name, value] of Object.entries(options.headers ?? {})) {
				if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
			}
			const candidate = this.plans.get(options.cancellationToken)?.get(url.href);
			const plan = candidate?.sha512 === options.sha512 ? candidate : undefined;
			const transfer = {
				installerUrl: plan?.installer.url,
				signal: controller.signal,
				sha512: options.sha512 ?? undefined,
				sha2: options.sha2 ?? undefined,
				maxBytes: MAX_INSTALLER_BYTES,
				onProgress: options.onProgress,
			};
			const official = plan?.installer.url ?? url;
			if (plan?.mirror) {
				for await (const mirror of githubInstallerMirrors(
					plan.installer,
					this.fetch,
					controller.signal,
					plan.mirror,
				)) {
					try {
						return await this.downloadMirror(mirror, destination, transfer, plan.installer.size);
					} catch {
						controller.signal.throwIfAborted();
					}
				}
			}
			controller.signal.throwIfAborted();
			try {
				return await this.downloader.download(official, destination, { ...transfer, headers });
			} catch (error) {
				controller.signal.throwIfAborted();
				if (legacy && error instanceof LegacyDownloadRequired) return await legacy(official, destination, options);
				throw error;
			}
		} finally {
			options.cancellationToken.off("cancel", cancel);
		}
	}

	private async downloadMirror(url: URL, destination: string, transfer: FileDownloadOptions, size: number) {
		const stalled = new AbortController();
		const abort = () => stalled.abort(new Error("Update mirror stalled"));
		let timer = setTimeout(abort, MIRROR_STALL_MS);
		try {
			return await this.downloader.download(url, destination, {
				...transfer,
				signal: AbortSignal.any([transfer.signal, stalled.signal]),
				maxBytes: size,
				onProgress: (progress) => {
					if (progress.total !== size) throw new Error("Unexpected installer size");
					clearTimeout(timer);
					// Final assembly and checksum verification are local operations.
					if (progress.transferred < size) timer = setTimeout(abort, MIRROR_STALL_MS);
					transfer.onProgress?.(progress);
				},
			});
		} finally {
			clearTimeout(timer);
		}
	}
}

export interface UpdaterDownloadExecutor {
	download(url: URL, destination: string, options: DownloadOptions): Promise<string>;
}
export function installUpdateDownloader(executor: UpdaterDownloadExecutor, downloader: UpdateDownloader): void {
	const original = executor.download.bind(executor);
	executor.download = (url, destination, options) => {
		if (!options.sha512 && !options.sha2) return original(url, destination, options);
		return downloader.download(url, destination, options, original);
	};
}
