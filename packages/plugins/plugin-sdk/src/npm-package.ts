import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { PluginIdSchema, PluginVersionSchema } from "./manifest-schema.js";
import { validatePluginRelativePath } from "./manifest.js";

export const VETTA_NPM_PACKAGE_SCHEMA_VERSION = 1 as const;

export const VettaNpmPluginMetadataSchema = Type.Object(
	{
		schemaVersion: Type.Literal(VETTA_NPM_PACKAGE_SCHEMA_VERSION),
		type: Type.Literal("desktop-plugin"),
		pluginId: PluginIdSchema,
		archive: Type.String({ minLength: 1 }),
	},
	{ additionalProperties: false },
);

export type VettaNpmPluginMetadata = Static<typeof VettaNpmPluginMetadataSchema>;

export interface VettaNpmPluginPackage {
	name: string;
	version: string;
	vetta: VettaNpmPluginMetadata;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseNpmArchivePath(value: string): string {
	// Reject parent segments before the general manifest normalizer can collapse them.
	const path = value.trim().replaceAll("\\", "/");
	if (path.includes(":") || path.includes("\0") || path.split("/").includes("..")) {
		throw new Error("Invalid plugin npm archive path");
	}
	if (!/\.(?:567plugin|vettapkg|zip)$/iu.test(path)) {
		throw new Error("Invalid plugin npm archive extension: expected .567plugin, .vettapkg or .zip");
	}
	return validatePluginRelativePath(path, "npm archive");
}

/** Parse the npm distribution envelope without trusting package-owned metadata. */
export function parseVettaNpmPluginPackage(value: unknown): VettaNpmPluginPackage {
	if (!isRecord(value)) throw new Error("Invalid npm plugin package: package.json must contain an object");
	if (typeof value.name !== "string" || value.name.trim().length === 0) {
		throw new Error("Invalid npm plugin package: name is required");
	}
	if (!Value.Check(PluginVersionSchema, value.version)) {
		throw new Error("Invalid npm plugin package: version must be a semantic version");
	}
	const field = Object.hasOwn(value, "agent567") ? "agent567" : "vetta";
	if (field === "agent567" && Object.hasOwn(value, "vetta")) {
		throw new Error("Invalid npm plugin package: declare only one plugin metadata field");
	}
	if (!Value.Check(VettaNpmPluginMetadataSchema, value[field])) {
		throw new Error(`Invalid npm plugin package: package.json#${field} does not match schema version 1`);
	}
	// Keep the published parser's return shape for tools built against the original SDK.
	const metadata = value[field] as VettaNpmPluginMetadata;
	return {
		name: value.name.trim(),
		version: value.version,
		vetta: {
			...metadata,
			archive: parseNpmArchivePath(metadata.archive),
		},
	};
}
