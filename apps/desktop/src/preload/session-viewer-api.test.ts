import type { IpcRenderer, WebUtils } from "electron";
import { expect, it, vi } from "vitest";
import type { DesktopApi } from "./api.js";
import { createSessionApi } from "./apis/session.js";
import { createSystemApi } from "./apis/system.js";
import { sessionViewerApi } from "./session-viewer-api.js";

it("only bridges viewer reads and strips account details from bootstrap data", async () => {
	const invoke = vi.fn().mockResolvedValue({ history: [] });
	const ipc = { invoke } as unknown as IpcRenderer;
	const desktop = {
		...createSystemApi(ipc, {} as WebUtils),
		...createSessionApi(ipc),
		i18n: {},
		appLifecycle: {},
		api567: { getStatus: async () => ({ isLoggedIn: true, username: "fixture" }) },
	} as unknown as DesktopApi;
	const api = sessionViewerApi(desktop);
	expect(Object.keys(api.session)).toEqual(["openViewer", "subscribeViewer"]);
	for (const key of ["fs", "settings", "agentTeams", "plugins", "clipboard", "config", "sessionDrafts"])
		expect(api).not.toHaveProperty(key);
	expect(api.window).not.toHaveProperty("openSession");
	expect(api.i18n).not.toHaveProperty("setLanguage");
	await expect(api.api567.getStatus()).resolves.toEqual({ isLoggedIn: true });
	await expect(api.models.get()).resolves.toEqual({ providers: {} });
	await expect(api.models.fetchRemote()).resolves.toEqual({ providers: {} });
	await expect(api.skills.list()).resolves.toEqual([]);
	await expect(api.abilities.listOpenMarketplaces()).resolves.toEqual({ abilities: [] });
	expect(invoke).not.toHaveBeenCalled();
	await api.session.openViewer("/a");
	expect(invoke).toHaveBeenCalledExactlyOnceWith("vetta:session:viewer-open", "/a");
	await desktop.session.abort("b");
	expect(invoke).toHaveBeenLastCalledWith("vetta:session:abort", "b");
});

it.each([true, false])("applies the viewer flag to both real preload aliases (viewer=%s)", async (viewer) => {
	const bridge = new Map<string, DesktopApi>();
	const invoke = vi.fn(async () => ({ history: [] }));
	const listeners = vi.fn();
	vi.resetModules();
	vi.doMock("electron", () => ({
		contextBridge: { exposeInMainWorld: (name: string, api: DesktopApi) => bridge.set(name, api) },
		ipcRenderer: { invoke, sendSync: vi.fn(() => "en") },
		webUtils: {},
	}));
	vi.doMock("./telemetry.js", () => ({}));
	vi.stubGlobal("window", { addEventListener: listeners });
	const initialLength = process.argv.length;
	if (viewer) process.argv.push("--agent567-session-window", "--agent567-session-viewer");
	try {
		await import("./index.js");
		const api = bridge.get("agent567")!;
		expect(api).toBeDefined();
		expect(bridge.get("vetta")).toBe(api);
		expect(api.window.isSessionViewer).toBe(viewer);
		api.hostAccess.claim();
		if (viewer) {
			expect(listeners).not.toHaveBeenCalled();
			expect(Object.keys(api.session)).toEqual(["openViewer", "subscribeViewer"]);
			expect(api).not.toHaveProperty("quickPanel");
			expect(api).not.toHaveProperty("agentBridge");
			await api.session.openViewer("/a");
			expect(invoke).toHaveBeenCalledExactlyOnceWith("vetta:session:viewer-open", "/a");
		} else {
			expect(listeners).toHaveBeenCalled();
			await api.session.abort("a");
			expect(invoke).toHaveBeenCalledExactlyOnceWith("vetta:session:abort", "a");
		}
	} finally {
		process.argv.length = initialLength;
		vi.unstubAllGlobals();
		vi.doUnmock("electron");
		vi.doUnmock("./telemetry.js");
	}
});
