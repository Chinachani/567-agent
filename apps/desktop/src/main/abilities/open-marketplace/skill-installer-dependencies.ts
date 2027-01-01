import { join } from "node:path";
import { getAgent567HomePath } from "@567agent/action-rpc";
import {
	assertSkillNameNotRetired,
	getSkillBaseDir,
	readSkillsManifest,
	recordSkillResourceEvent,
	writeSkillsManifest,
} from "../../skills/skill-service.js";
import { recordAbilityInstall } from "../ability-ledger.js";
import type { OpenMarketplaceInstallerDependencies } from "./open-marketplace-installer.js";
export const skillInstallerDependencies: OpenMarketplaceInstallerDependencies = {
	assertInstallableName: assertSkillNameNotRetired,
	getBaseDir: getSkillBaseDir,
	tmpBaseDir: join(getAgent567HomePath(), "tmp"),
	readManifest: readSkillsManifest,
	writeManifest: writeSkillsManifest,
	recordInstall: (type, slug, version, metadata) => recordAbilityInstall(type, slug, version, metadata),
	recordEvent: (input) => recordSkillResourceEvent(input),
};
