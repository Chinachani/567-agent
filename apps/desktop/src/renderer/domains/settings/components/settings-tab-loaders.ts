import type { SettingsTab } from "@shared/store/atoms";
import type { ComponentType } from "react";

type SettingsTabLoader = () => Promise<{ default: ComponentType }>;

/** The same imports serve both React.lazy and intent prefetch. */
export const SETTINGS_TAB_LOADERS = {
	sshHosts: async () => ({ default: (await import("./SshHostsSettings")).SshHostsSettings }),
	account: async () => ({ default: (await import("./AccountSettings")).AccountSettings }),
	context: async () => ({ default: (await import("./AgentSettings")).AgentSettings }),
	appearance: async () => ({ default: (await import("./AppearanceSettings")).AppearanceSettings }),
	appshot: async () => ({ default: (await import("./AppshotSettings")).AppshotSettings }),
	archive: async () => ({ default: (await import("./ArchivedProjectsSettings")).ArchivedProjectsSettings }),
	extensions: async () => ({ default: (await import("./ExtensionsSettings")).ExtensionsSettings }),
	environment: async () => ({ default: (await import("./EnvironmentSettings")).EnvironmentSettings }),
	general: async () => ({ default: (await import("./GeneralSettings")).GeneralSettings }),
	im: async () => ({ default: (await import("./ImBridgeSettings")).ImBridgeSettings }),
	knowledge: async () => ({ default: (await import("./KnowledgeBaseSettings")).KnowledgeBaseSettings }),
	models: async () => ({ default: (await import("./ModelsSettings")).ModelsSettings }),
	permissions: async () => ({ default: (await import("./PermissionsSettings")).PermissionsSettings }),
	remote: async () => ({ default: (await import("./RemotePairingSettings")).RemotePairingSettings }),
	shortcuts: async () => ({ default: (await import("./ShortcutsSettings")).ShortcutsSettings }),
	team: async () => ({ default: (await import("./TeamSettings")).TeamSettings }),
	webhook: async () => ({ default: (await import("./WebhookSettings")).WebhookSettings }),
} satisfies Record<Exclude<SettingsTab, "mcp">, SettingsTabLoader>;

type SettingsContentTab = keyof typeof SETTINGS_TAB_LOADERS;
const prefetched = new Map<SettingsContentTab, ReturnType<SettingsTabLoader>>();

export function loadSettingsTab(tab: SettingsContentTab): ReturnType<SettingsTabLoader> {
	const existing = prefetched.get(tab);
	if (existing) return existing;
	const pending = SETTINGS_TAB_LOADERS[tab]();
	prefetched.set(tab, pending);
	void pending.catch(() => {
		// React.lazy still handles navigation errors; prefetch remains optional.
		prefetched.delete(tab);
	});
	return pending;
}

export function prefetchSettingsTab(tab: string): void {
	if (Object.hasOwn(SETTINGS_TAB_LOADERS, tab)) void loadSettingsTab(tab as SettingsContentTab);
}
