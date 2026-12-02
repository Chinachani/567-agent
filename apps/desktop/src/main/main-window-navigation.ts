/** The renderer entry is fixed by the host. Hash routing must still work in local packages. */
export function isMainWindowAppNavigation(targetUrl: string, appUrl: string): boolean {
	try {
		const target = new URL(targetUrl);
		const renderer = new URL(appUrl);
		if (renderer.protocol === "file:") {
			return target.protocol === "file:" && target.host === renderer.host && target.pathname === renderer.pathname;
		}
		return (target.protocol === "http:" || target.protocol === "https:") && target.origin === renderer.origin;
	} catch {
		return false;
	}
}
