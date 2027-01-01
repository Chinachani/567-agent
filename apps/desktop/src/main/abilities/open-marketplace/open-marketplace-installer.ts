import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, renameSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { GitHubMarketplaceOrigin } from "../../../preload/api-types/abilities.js";
import type { GitHubRepositoryOrigin } from "../../../preload/api-types/github-install.js";
import type { InstalledSkill } from "../../skills/skill-service.js";
import type { AbilityLifecycleLogContext } from "../ability-lifecycle-log.js";
import type { MarketplaceAbilityManifest } from "./marketplace-schema.js";
import { assertSafeSkillTree, validateSkillPackage } from "./skill-package.js";

export type OpenMarketplaceSkillManifest = Extract<MarketplaceAbilityManifest, { type: "skill" }>;

export interface OpenMarketplaceInstallerDependencies {
	assertInstallableName: (name: string) => void;
	getBaseDir: () => string;
	tmpBaseDir: string;
	readManifest: () => Record<string, InstalledSkill>;
	writeManifest: (manifest: Record<string, InstalledSkill>) => void;
	recordInstall: (
		type: "skill",
		slug: string,
		version: string,
		metadata: {
			origin: GitHubMarketplaceOrigin | GitHubRepositoryOrigin;
			configVersion: number;
			catalogId: string;
			slug: string;
		},
	) => void;
	recordEvent: (input: {
		name: string;
		type: "skill";
		source: "market";
		operation: "installed" | "updated";
		logContext: AbilityLifecycleLogContext;
	}) => void;
}

function ensureDirWritable(dir: string): void {
	if (!existsSync(dir)) return;
	try {
		const mode = statSync(dir).mode & 0o777;
		if ((mode & 0o200) === 0) chmodSync(dir, mode | 0o200);
	} catch {
		// Let the following filesystem operation report the concrete error.
	}
}

export async function installOpenMarketplaceAbility(
	snapshotRoot: string,
	ability: OpenMarketplaceSkillManifest,
	origin: GitHubMarketplaceOrigin,
	dependencies: OpenMarketplaceInstallerDependencies,
): Promise<void> {
	dependencies.assertInstallableName(ability.slug);
	const sourceDir = join(snapshotRoot, ability.source.path);
	validateSkillPackage(sourceDir, ability);

	return installStagedSkill(ability, origin, dependencies, (target) =>
		cpSync(sourceDir, target, { recursive: true, errorOnExist: true }),
	);
}

export async function installStagedSkill(
	ability: Pick<OpenMarketplaceSkillManifest, "slug" | "version" | "name" | "description" | "type" | "configVersion">,
	origin: GitHubMarketplaceOrigin | GitHubRepositoryOrigin,
	dependencies: OpenMarketplaceInstallerDependencies,
	stage: (target: string) => void,
	assertCurrent?: () => void,
): Promise<void> {
	const sourceId = origin.kind === "github-marketplace" ? origin.sourceId : undefined;
	const catalogId =
		origin.kind === "github-repository"
			? `repository:${origin.repositoryId}:skill:${ability.slug}`
			: `github:${sourceId ?? origin.repository}:skill:${ability.slug}`;
	mkdirSync(dependencies.tmpBaseDir, { recursive: true });
	const stagingParent = await mkdtemp(join(dependencies.tmpBaseDir, "open-ability-"));
	const stagedDir = join(stagingParent, ability.slug);
	const baseDir = dependencies.getBaseDir();
	const destinationDir = join(baseDir, ability.slug);
	const backupDir = join(stagingParent, `${ability.slug}.previous`);
	let previousEntry: InstalledSkill | undefined;
	let movedPrevious = false;
	let installedNew = false;
	let keepBackup = false;

	try {
		stage(stagedDir);
		assertSafeSkillTree(stagedDir);
		// Keep the final recheck, directory swap and manifest/ledger writes in one main-process turn.
		dependencies.assertInstallableName(ability.slug);
		assertCurrent?.();
		const previousManifest = dependencies.readManifest();
		previousEntry = previousManifest[ability.slug];
		const target = lstatSync(destinationDir, { throwIfNoEntry: false });
		if (target && !target.isDirectory()) throw new Error("Invalid skill destination");
		mkdirSync(baseDir, { recursive: true });
		ensureDirWritable(baseDir);
		if (target) {
			renameSync(destinationDir, backupDir);
			movedPrevious = true;
		}
		renameSync(stagedDir, destinationDir);
		installedNew = true;

		const installedAt = previousEntry?.installedAt ?? new Date().toISOString();
		const nextManifest: Record<string, InstalledSkill> = {
			...previousManifest,
			[ability.slug]: {
				name: ability.slug,
				version: ability.version,
				installedAt,
				source: "market",
				enabled: previousEntry?.enabled ?? true,
				type: ability.type,
				alias: ability.name,
				marketDescription: ability.description,
			},
		};
		dependencies.writeManifest(nextManifest);
		dependencies.recordInstall(ability.type, ability.slug, ability.version, {
			origin,
			configVersion: ability.configVersion,
			catalogId,
			slug: ability.slug,
		});
		dependencies.recordEvent({
			name: ability.slug,
			type: ability.type,
			source: "market",
			operation: previousEntry ? "updated" : "installed",
			logContext: {
				version: ability.version,
				installMode: "marketplace",
				artifactKind: "snapshot-source",
				...(sourceId ? { marketplaceSourceId: sourceId } : {}),
				marketplaceName: origin.kind === "github-marketplace" ? origin.marketplace : origin.repository,
				marketplaceVersion: origin.kind === "github-marketplace" ? origin.marketplaceVersion : origin.commit,
				marketplaceRepository: origin.repository,
				...(origin.ref ? { marketplaceRef: origin.ref } : {}),
			},
		});
	} catch (error) {
		try {
			if (installedNew && existsSync(destinationDir)) renameSync(destinationDir, stagedDir);
			if (movedPrevious) renameSync(backupDir, destinationDir);
		} catch {
			// The staging area may now hold the only copy of the previous installation.
			keepBackup = movedPrevious;
		}
		if (installedNew) {
			try {
				const current = { ...dependencies.readManifest() };
				if (previousEntry) current[ability.slug] = previousEntry;
				else delete current[ability.slug];
				dependencies.writeManifest(current);
			} catch {
				// Keep the original installation failure even when manifest storage is unavailable.
			}
		}
		throw error;
	} finally {
		if (!keepBackup) await rm(stagingParent, { recursive: true, force: true }).catch(() => undefined);
	}
}
