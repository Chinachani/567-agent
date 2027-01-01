import { isPluginApiCompatible, type PluginManifest } from "@vetta-org/plugin-sdk/manifest";
import type { GitHubCandidate, GitHubRepositoryOrigin } from "../../../preload/api-types/github-install.js";
import { PLUGIN_API_VERSION } from "../../plugins/plugin-api-version.js";
import { readPluginManifestFromArchive } from "../../plugins/plugin-package.js";
import { compareAppVersions, isValidAppVersion } from "../open-marketplace/marketplace-compatibility.js";
import { type GitHubAddress, refCandidates, repositoryOriginSchema, safeSegment } from "./github-address.js";
import { type GitHubClient, GitHubInstallError } from "./github-client.js";
import { RepositoryArchive } from "./repository-archive.js";

export interface ScannedAbility {
	candidate: GitHubCandidate;
	origin: GitHubRepositoryOrigin;
	pack: () => Buffer;
}

async function openRepository(client: GitHubClient, name: string, address: GitHubAddress, signal: AbortSignal) {
	for (const { ref, directory } of refCandidates(address)) {
		try {
			const archive = new RepositoryArchive(await client.archive(name, ref, signal));
			if (archive.hasDirectory(directory ?? "")) return { archive, ref, directory };
		} catch (error) {
			if (!(error instanceof GitHubInstallError && error.code === "notFound")) throw error;
		}
	}
	throw new GitHubInstallError("notFound");
}

function pluginCandidate(
	manifest: PluginManifest,
	directory: string,
	complete: boolean,
	releaseTag?: string,
): GitHubCandidate {
	const compatible = isPluginApiCompatible(PLUGIN_API_VERSION, manifest.pluginApiVersion);
	return {
		type: "plugin",
		key: `plugin:${manifest.id}`,
		slug: manifest.id,
		title: manifest.name.startsWith("%") ? manifest.id : manifest.name,
		description: manifest.description?.startsWith("%") ? "" : (manifest.description ?? ""),
		permissions: manifest.permissions ?? [],
		commands: manifest.commands ?? [],
		version: manifest.version,
		directory,
		releaseTag,
		status: !complete ? "source" : compatible ? "available" : "incompatible",
	};
}

export async function scanGitHub(client: GitHubClient, address: GitHubAddress, signal: AbortSignal) {
	const { id: repositoryId, full_name: name } = await client.repository(`${address.owner}/${address.repo}`, signal);
	const repository = `https://github.com/${name}`;
	const entries = new Map<string, ScannedAbility>();
	let opened: Awaited<ReturnType<typeof openRepository>> | undefined;
	let archiveError: GitHubInstallError | undefined;
	if (!address.releaseTag && !address.releasesOnly) {
		try {
			opened = await openRepository(client, name, address, signal);
		} catch (error) {
			// A repository may distribute only releases, or have a default branch too large to inspect.
			// An explicit subtree must always resolve before a release can be matched to it.
			if (
				address.refPath ||
				!(error instanceof GitHubInstallError) ||
				(error.code !== "large" && error.code !== "notFound")
			)
				throw error;
			archiveError = error;
		}
	}
	const base = { kind: "github-repository" as const, repository, repositoryId, ref: opened?.ref };
	if (opened) {
		const { archive, directory: scope } = opened;
		const plugins = archive.findPlugins(scope);
		for (const { manifest, directory, complete } of plugins) {
			if (!safeSegment(manifest.version)) continue;
			const candidate = pluginCandidate(manifest, directory, complete);
			const origin = repositoryOriginSchema.parse({
				...base,
				directory,
				commit: archive.commit,
				fingerprint: complete ? archive.fingerprint(directory) : "0".repeat(64),
			});
			entries.set(candidate.key, { candidate, origin, pack: () => archive.pack(directory) });
		}
		for (const { name: slug, title, description, version, directory, fingerprint } of archive.findSkills(
			plugins,
			scope,
		)) {
			const key = `skill:${slug}`;
			const candidate: GitHubCandidate = {
				type: "skill",
				key,
				slug,
				title: title ?? slug,
				description,
				version: version ?? fingerprint.slice(0, 12),
				directory,
				permissions: [],
				commands: [],
				status: "available",
			};
			const origin = repositoryOriginSchema.parse({ ...base, directory, commit: archive.commit, fingerprint });
			entries.set(key, { candidate, origin, pack: () => archive.pack(directory) });
		}
	}
	// A subdirectory may only claim a release for an identity declared inside it.
	if (!opened?.directory || [...entries.values()].some((entry) => entry.candidate.type === "plugin")) {
		for await (const { buffer, digest, tag } of client.packages(name, address, signal)) {
			const archive = new RepositoryArchive(buffer, true);
			const manifest = readPluginManifestFromArchive(buffer);
			const found = archive.findPlugins().find((plugin) => plugin.manifest.id === manifest.id);
			if (!found?.complete || !safeSegment(manifest.version)) throw new GitHubInstallError("unsafe");
			const previous = entries.get(`plugin:${manifest.id}`)?.candidate;
			if (opened?.directory && !previous) continue;
			// A release can supply missing build output. For complete packages, never downgrade
			// or replace an incomparable version. Prefer a published build on a version tie.
			if (previous && previous.status !== "source") {
				if (!isValidAppVersion(previous.version) || !isValidAppVersion(manifest.version)) continue;
				const order = compareAppVersions(manifest.version, previous.version);
				if (order < 0 || (order === 0 && previous.releaseTag)) continue;
			}
			const directory = previous?.directory ?? "";
			const candidate = pluginCandidate(manifest, directory, true, tag);
			const origin = repositoryOriginSchema.parse({ ...base, directory, releaseTag: tag, fingerprint: digest });
			entries.set(candidate.key, { candidate, origin, pack: () => buffer });
		}
	}
	if (archiveError && !entries.size) throw archiveError;
	return { repository, ref: opened?.ref, entries };
}
