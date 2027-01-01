import type { AbilityLedgerEntry } from "../../../preload/api-types/abilities.js";
import type { GitHubCandidate, GitHubInspection } from "../../../preload/api-types/github-install.js";
import { compareAppVersions, isValidAppVersion } from "../open-marketplace/marketplace-compatibility.js";
import { parseGitHubAddress } from "./github-address.js";
import { GitHubClient, GitHubInstallError } from "./github-client.js";
import { type ScannedAbility, scanGitHub } from "./github-scan.js";

export interface GitHubInstallHost {
	installed(): Map<string, AbilityLedgerEntry | null>;
	install(entry: ScannedAbility, assertCurrent: () => void): Promise<void>;
}

const PREVIEW_TTL_MS = 10 * 60_000;

type PreviewEntry = ScannedAbility & { installedSkillFingerprint?: string };
type Preview = {
	id: string;
	controller: AbortController;
	entries: Map<string, PreviewEntry>;
	deadline: number;
	timer: NodeJS.Timeout;
};

function skillFingerprint(entry: AbilityLedgerEntry | null | undefined): string | undefined {
	return entry?.origin?.kind === "github-repository" ? entry.origin.fingerprint : undefined;
}

function statusOf(
	{ candidate, origin }: ScannedAbility,
	installed: Map<string, AbilityLedgerEntry | null>,
): GitHubCandidate["status"] {
	if (candidate.status !== "available") return candidate.status;
	if (!installed.has(candidate.key)) {
		return [...installed.keys()].some((key) => key.toLowerCase() === candidate.key.toLowerCase())
			? "conflict"
			: "available";
	}
	const local = installed.get(candidate.key);
	const previous = local?.origin;
	if (
		!local ||
		previous?.kind !== "github-repository" ||
		previous.repositoryId !== origin.repositoryId ||
		previous.repository.toLowerCase() !== origin.repository.toLowerCase()
	)
		return "conflict";
	if (candidate.type === "plugin") {
		if (
			!previous.releaseTag &&
			!origin.releaseTag &&
			(previous.directory !== origin.directory || previous.ref !== origin.ref)
		)
			return "conflict";
		if (previous.releaseTag && !origin.releaseTag) return "conflict";
		if (candidate.version === local.version) return "installed";
		if (!isValidAppVersion(candidate.version) || !isValidAppVersion(local.version)) return "conflict";
		return compareAppVersions(candidate.version, local.version) > 0 ? "update" : "conflict";
	}
	if (previous.directory !== origin.directory || previous.ref !== origin.ref) return "conflict";
	return previous.fingerprint === origin.fingerprint ? "installed" : "update";
}

/** One short-lived preview per trusted window. IPC carries keys, never paths or caller-supplied grants. */
export class GitHubInstallService {
	private preview?: Preview;
	private installing = false;
	constructor(
		private readonly host: GitHubInstallHost,
		private readonly client = new GitHubClient(),
	) {}

	async inspect(id: string, raw: string): Promise<GitHubInspection> {
		const address = parseGitHubAddress(raw);
		if (!address) throw new GitHubInstallError("address");
		this.discard();
		const controller = new AbortController();
		const deadline = performance.now() + PREVIEW_TTL_MS;
		const timer = setTimeout(() => this.discard(id), PREVIEW_TTL_MS);
		timer.unref();
		const preview: Preview = { id, controller, entries: new Map(), deadline, timer };
		this.preview = preview;
		try {
			const { repository, ref, entries } = await scanGitHub(this.client, address, controller.signal);
			if (this.preview !== preview) throw new GitHubInstallError("expired");
			const installed = this.host.installed();
			const candidates: GitHubCandidate[] = [];
			for (const [key, entry] of entries) {
				const status = statusOf(entry, installed);
				candidates.push({ ...entry.candidate, status });
				if (status !== "available" && status !== "update") continue;
				preview.entries.set(
					key,
					entry.candidate.type === "skill"
						? { ...entry, installedSkillFingerprint: skillFingerprint(installed.get(key)) }
						: entry,
				);
			}
			return { repository, ref, candidates };
		} catch (error) {
			if (this.preview === preview) this.discard();
			if (error instanceof GitHubInstallError) throw error;
			throw new GitHubInstallError(error instanceof TypeError ? "network" : "unsafe");
		}
	}

	async install(id: string, key: string): Promise<void> {
		const preview = this.preview;
		const entry = preview?.entries.get(key);
		if (!preview || preview.id !== id || !entry) throw new GitHubInstallError("expired");
		if (this.installing) throw new GitHubInstallError("conflict");
		const status = statusOf(entry, this.host.installed());
		if (status !== "available" && status !== "update") throw new GitHubInstallError("conflict");
		this.installing = true;
		try {
			await this.host.install(entry, () => {
				if (this.preview !== preview || performance.now() >= preview.deadline)
					throw new GitHubInstallError("expired");
				const current = this.host.installed();
				if (statusOf(entry, current) !== status) throw new GitHubInstallError("conflict");
				// A competing update from the same repository can still have status "update".
				if (
					entry.candidate.type === "skill" &&
					entry.installedSkillFingerprint !== skillFingerprint(current.get(key))
				)
					throw new GitHubInstallError("conflict");
			});
			preview.entries.delete(key);
		} catch (error) {
			if (error instanceof GitHubInstallError) throw error;
			throw new GitHubInstallError("failed");
		} finally {
			this.installing = false;
		}
	}

	discard(id?: string): void {
		if (!this.preview || (id !== undefined && this.preview.id !== id)) return;
		this.preview.controller.abort();
		clearTimeout(this.preview.timer);
		this.preview = undefined;
	}
}
