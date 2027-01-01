import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getAgent567HomePath } from "@567agent/action-rpc";
import AdmZip from "adm-zip";
import type { AbilityLedgerEntry } from "../../../preload/api-types/abilities.js";
import { readBuiltinSkillsManifest } from "../../builtin-skills.js";
import { installPluginFromArchive, listPlugins } from "../../plugins/plugin-catalog.js";
import { readAbilityLedger } from "../ability-ledger.js";
import { installStagedSkill } from "../open-marketplace/open-marketplace-installer.js";
import { skillInstallerDependencies as skills } from "../open-marketplace/skill-installer-dependencies.js";
import { GitHubInstallError } from "./github-client.js";
import type { GitHubInstallHost } from "./github-install-service.js";

export const gitHubInstallHost: GitHubInstallHost = {
	installed() {
		const ledger = readAbilityLedger();
		const result = new Map<string, AbilityLedgerEntry | null>();
		const manifest = skills.readManifest();
		// Orphaned directories and development links are occupied even if the ledger was lost.
		for (const [kind, dir] of [
			["skill", skills.getBaseDir()],
			["plugin", join(getAgent567HomePath(), "plugins")],
		] as const) {
			if (existsSync(dir))
				for (const file of readdirSync(dir, { withFileTypes: true })) {
					const key = `${kind}:${file.name}`;
					result.set(
						key,
						file.isDirectory() && (kind !== "skill" || Object.hasOwn(manifest, file.name))
							? (ledger[key] ?? null)
							: null,
					);
				}
		}
		for (const plugin of listPlugins()) {
			const key = `plugin:${plugin.id}`;
			if (
				!result.has(key) ||
				plugin.source !== "remote" ||
				plugin.devWatch ||
				plugin.activeVersion !== ledger[key]?.version
			)
				result.set(key, null);
		}
		for (const [name, skill] of Object.entries(manifest)) {
			const key = `skill:${name}`;
			if (
				!result.has(key) ||
				skill.name !== name ||
				skill.source !== "market" ||
				skill.version !== ledger[key]?.version
			)
				result.set(key, null);
		}
		for (const name of Object.keys(readBuiltinSkillsManifest())) result.set(`skill:${name}`, null);
		return result;
	},
	async install({ candidate, origin, pack }, assertCurrent) {
		const { slug, type, version } = candidate;
		if (type === "plugin") {
			const buffer = pack();
			const sha256 = createHash("sha256").update(buffer).digest("hex");
			if (origin.releaseTag && sha256 !== origin.fingerprint) throw new GitHubInstallError("unsafe");
			await installPluginFromArchive(
				buffer,
				{ source: "remote", enable: false, expectedId: slug, expectedVersion: version, expectedSha256: sha256 },
				{
					assertCurrent,
					metadata: { origin, catalogId: `repository:${origin.repositoryId}:plugin:${slug}`, slug },
				},
			);
			return;
		}
		skills.assertInstallableName(slug);
		await installStagedSkill(
			{ slug, type, name: candidate.title, description: candidate.description, version, configVersion: 1 },
			origin,
			skills,
			(target) => {
				new AdmZip(pack()).extractAllTo(target, false);
			},
			assertCurrent,
		);
	},
};
