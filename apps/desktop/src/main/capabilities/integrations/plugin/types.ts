import type { CapabilityAccessHandle } from "@vetta-org/capability-sdk";

export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const PLUGIN_CAPABILITY_PERMISSIONS = {
	AI_MODELS_LIST: "ai.models.list",
	AI_COMPLETE: "ai.complete",
	FILESYSTEM_READ: "fs.read",
	FILESYSTEM_WRITE: "fs.write",
	NETWORK_FETCH: "network.fetch",
	STORAGE_READ: "storage.read",
	STORAGE_WRITE: "storage.write",
	MEDIA_GENERATE: "media.generate",
	OCR_RECOGNIZE: "ai.ocr.recognize",
	OCR_PROVIDER_REGISTER: "ai.ocr.provider.register",
	MODELS_MANAGE: "models.manage",
	BROWSER_READ: "browser.read",
	BROWSER_OPEN: "browser.open",
	BROWSER_INTERACT: "browser.interact",
	BROWSER_PROFILE_PERSIST: "browser.profile.persist",
	BROWSER_ATTACH: "browser.attach",
	BROWSER_RUNTIME_MANAGE: "browser.runtime.manage",
} as const;

export interface PluginCapabilityAdapterOptions {
	readonly isOfficialPlugin: (pluginId: string) => boolean;
	/** Undefined means the plugin is disabled or absent. An empty set is an enabled plugin with no grants. */
	readonly resolvePermissions: (pluginId: string) => readonly string[] | undefined;
	readonly resolveBrowserAllowedHosts?: (pluginId: string) => readonly string[];
	readonly onSessionClosed?: (pluginId: string) => void;
	readonly onBrowserSessionsReleased?: (pluginId: string, browserSessionIds: readonly string[]) => void;
}

export type BrowserSessionPermission =
	| typeof PLUGIN_CAPABILITY_PERMISSIONS.BROWSER_READ
	| typeof PLUGIN_CAPABILITY_PERMISSIONS.BROWSER_ATTACH
	| typeof PLUGIN_CAPABILITY_PERMISSIONS.BROWSER_PROFILE_PERSIST;

export interface PluginCapabilitySession {
	readonly access: CapabilityAccessHandle;
	readonly permissions: ReadonlySet<string>;
	readonly official: boolean;
	readonly cleanup?: { deadline: number; expiresAt: number; timer: NodeJS.Timeout };
	readonly ownerId: string;
	readonly pluginId: string;
	readonly browserSessions: Map<string, BrowserSessionPermission>;
}

export interface PluginCapabilityRequirement {
	readonly official?: boolean;
	/** Only the file storage adapter may request this during deactivation. */
	readonly storageFile?: true;
	readonly permission?: string;
}

/** Internal session/permission resolution used by method modules. */
export interface PluginCapabilitySessionAccess {
	client(sessionId: string, requirement: PluginCapabilityRequirement): CapabilityAccessHandle["client"];
	session(sessionId: string, requirement: PluginCapabilityRequirement): PluginCapabilitySession;
	browserAllowedHosts(pluginId: string): readonly string[];
	claimBrowserSession(
		owner: PluginCapabilitySession,
		browserSessionId: string,
		permission: BrowserSessionPermission,
	): void;
	assertBrowserSessionOwned(sessionId: string, browserSessionId: string): PluginCapabilitySession;
	releaseBrowserSession(sessionId: string, browserSessionId: string): void;
}
