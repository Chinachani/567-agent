import type { InstalledPlugin } from "../../preload/api-types/plugins.js";

// Synchronous, main-only transitions. All installation paths (including direct archive
// imports) must retire an earlier installation's cleanup access before broadcasting.
export interface PluginAccessChange {
	readonly pluginId: string;
	readonly kind: "stopped" | "installed" | "replaced" | "permissions";
	readonly permissions: readonly string[];
}

const listeners = new Set<(change: PluginAccessChange) => void>();

export function onPluginAccessChanged(listener: (change: PluginAccessChange) => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function notifyPluginAccessChanged(plugin: InstalledPlugin, kind: PluginAccessChange["kind"]): void {
	const permissions = plugin.permissions.filter((permission) => plugin.grantedPermissions.includes(permission));
	for (const listener of listeners) listener({ pluginId: plugin.id, kind, permissions });
}
