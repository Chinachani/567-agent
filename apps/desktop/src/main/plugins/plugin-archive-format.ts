export const PLUGIN_PACKAGE_EXTENSION = ".567plugin";
export const LEGACY_PLUGIN_PACKAGE_EXTENSION = ".vettapkg";

export type PluginArchiveKind = "567plugin" | "vettapkg" | "legacy-zip" | "remote-archive";

export function pluginArchiveKind(filename: string): PluginArchiveKind {
	const lower = filename.toLowerCase();
	if (lower.endsWith(PLUGIN_PACKAGE_EXTENSION)) return "567plugin";
	if (lower.endsWith(LEGACY_PLUGIN_PACKAGE_EXTENSION)) return "vettapkg";
	if (lower.endsWith(".zip")) return "legacy-zip";
	return "remote-archive";
}
