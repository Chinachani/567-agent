import type { DesktopApi } from "./api.js";

/** Only expose read-only viewer operations through either contextBridge alias. */
export function sessionViewerApi({ session, window, i18n, appLifecycle, api567 }: Omit<DesktopApi, "hostAccess">) {
	return {
		// Shared message components resolve these catalogs locally without querying installed tools or providers.
		models: { get: async () => ({ providers: {} }), fetchRemote: async () => ({ providers: {} }) },
		skills: { list: async () => [] },
		abilities: { listOpenMarketplaces: async () => ({ abilities: [] }) },
		session: { openViewer: session.openViewer, subscribeViewer: session.subscribeViewer },
		window: { isSessionWindow: true, isSessionViewer: true, sessionTarget: window.sessionTarget },
		i18n: {
			initialState: i18n.initialState,
			initialLanguage: i18n.initialLanguage,
			onLanguageChanged: i18n.onLanguageChanged,
		},
		appLifecycle: {
			whenReady: appLifecycle.whenReady,
			getBootProgress: appLifecycle.getBootProgress,
			onBootProgress: appLifecycle.onBootProgress,
		},
		api567: {
			getStatus: async () => ({ isLoggedIn: (await api567.getStatus()).isLoggedIn }),
			onStatusChanged: (notify: (status: { isLoggedIn: boolean }) => void) =>
				api567.onStatusChanged(({ isLoggedIn }) => notify({ isLoggedIn })),
		},
	};
}
