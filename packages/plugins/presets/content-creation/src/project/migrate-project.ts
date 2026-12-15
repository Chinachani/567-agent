import type { ConfigRecord } from "@567agent/toolkit/versioned-config";
import { resolveContentProjectRuntime } from "./legacy-runtime";
import { migrateContentProjectConfig } from "./migrate-config";
import { parseContentProjectFile } from "./document-schema";
import { hydrateContentProject } from "./persistence";
import type { ContentProjectDocument } from "./types";

export interface ContentProjectMigrationResult {
	project: ContentProjectDocument;
	migrated: boolean;
}

export function migrateContentProjectDocument(
	value: unknown,
	runtimeValue: unknown,
	cwd: string | null,
): ContentProjectMigrationResult | null {
	if (!isRecord(value)) return null;
	let migration;
	try {
		migration = migrateContentProjectConfig(value);
	} catch {
		return null;
	}
	const document = parseContentProjectFile(migration.config);
	if (!document) return null;

	const runtimeResult = resolveContentProjectRuntime(
		runtimeValue,
		value,
		document.projectId,
		document.updatedAt,
	);
	return {
		migrated: migration.migrated || runtimeResult.migrated,
		project: hydrateContentProject(document, cwd, runtimeResult.runtime),
	};
}

function isRecord(value: unknown): value is ConfigRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
