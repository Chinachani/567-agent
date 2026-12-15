import type { DesktopCapturerSource, DisplayMediaRequestHandlerHandlerRequest, Streams } from "electron";
import { afterEach, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({
	ipcHandlers: new Map<string, (event: { senderFrame: object }, id?: string) => unknown>(),
	mainFrame: {},
	monitor: { open: vi.fn(), close: vi.fn(), nextFrame: vi.fn(), cancelPending: vi.fn() },
	handler: null as
		| null
		| ((request: DisplayMediaRequestHandlerHandlerRequest, callback: (streams: Streams) => void) => void),
	consent: vi.fn(),
	sources: vi.fn(),
	enabled: vi.fn(),
	captureTarget: vi.fn(),
	displayCount: 1,
	warn: vi.fn(),
	parent: undefined as { isDestroyed(): boolean; isVisible(): boolean } | undefined,
	remember: vi.fn(),
}));
vi.mock("./wayland-screen.js", () => ({ createWaylandScreen: () => os.monitor }));
vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	class Window extends EventEmitter {
		destroyed = false;
		webContents = Object.assign(new EventEmitter(), {
			id: 10,
			mainFrame: os.mainFrame,
			ipc: {
				handle: os.ipcHandlers.set.bind(os.ipcHandlers),
				on: os.ipcHandlers.set.bind(os.ipcHandlers),
			},
			executeJavaScript: vi.fn(async () => {}),
		});
		isDestroyed() {
			return this.destroyed;
		}
		destroy() {
			this.destroyed = true;
		}
		loadURL = vi.fn(async () => {});
	}
	return {
		BrowserWindow: Window,
		ipcMain: new EventEmitter(),
		dialog: { showMessageBox: os.consent },
		screen: Object.assign(new EventEmitter(), {
			getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }),
			getAllDisplays: () => Array.from({ length: os.displayCount }, (_, id) => ({ id: id + 1 })),
		}),
		webContents: { fromFrame: () => ({ id: 10 }) },
		session: {
			fromPartition: () => ({
				setDisplayMediaRequestHandler: (handler: typeof os.handler) => {
					os.handler = handler;
				},
				setPermissionCheckHandler: vi.fn(),
				setPermissionRequestHandler: vi.fn(),
			}),
		},
		desktopCapturer: { getSources: os.sources },
	};
});
vi.mock("../window-manager.js", () => ({ getMainWindow: () => os.parent }));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: os.warn }) }));
vi.mock("./system-input.js", () => ({
	createSystemInputAdapter: () => ({
		supported: true,
		setEnabled: os.enabled,
		setCaptureTarget: os.captureTarget,
		apply: vi.fn(),
	}),
}));

import { type DesktopRemoteDesktopHostHandle, startDesktopRemoteDesktopHost } from "./desktop-remote-desktop-host.js";

let host: DesktopRemoteDesktopHostHandle | undefined;
afterEach(async () => {
	await host?.stop();
	host = undefined;
	os.handler = null;
	os.ipcHandlers.clear();
	os.displayCount = 1;
	vi.resetAllMocks();
	vi.unstubAllEnvs();
});
const request = { frame: {}, videoRequested: true, audioRequested: false } as DisplayMediaRequestHandlerHandlerRequest;
async function start() {
	host = await startDesktopRemoteDesktopHost({
		appRoot: "/isolated",
		isPackaged: false,
		inputEnabled: false,
		signalingTargets: ["wss://example.invalid/host"],
		onAutoShareScreenChange: os.remember,
	});
}
function capture() {
	return new Promise<Streams | null>((resolve) =>
		os.handler!(request, (streams) => {
			// Electron 34 distinguishes an omitted video property from video: undefined.
			if (streams && Object.hasOwn(streams, "video") && streams.video === undefined)
				throw new TypeError("video must be a WebFrameMain or DesktopCapturerSource");
			resolve(streams);
		}),
	);
}
it("denies capture with an empty result and still accepts a later explicit request", async () => {
	os.consent
		.mockResolvedValueOnce({ response: 1 })
		.mockResolvedValueOnce({ response: 0 })
		.mockResolvedValueOnce({ response: 1 });
	const source = { id: "screen:1", display_id: "1", name: "Screen" } as DesktopCapturerSource;
	os.sources.mockResolvedValue([source]);
	await start();
	expect(await capture()).toBeNull();
	expect(os.sources).not.toHaveBeenCalled();
	expect(host!.inputSupported).toBe(false);
	expect((await capture())?.video).toBe(source);
	expect(os.captureTarget).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1920, height: 1080 });
});
it("handles portal rejection and expired native callbacks without an unhandled rejection or double callback", async () => {
	os.consent.mockResolvedValue({ response: 0 });
	os.sources.mockRejectedValue(new Error("Failed to get sources."));
	await start();
	expect(await capture()).toBeNull();
	const callback = vi.fn(() => {
		throw new Error("Request already gone");
	});
	os.handler!(request, callback);
	await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
	expect(callback.mock.calls[0]).toEqual([null]);
	expect(host!.inputSupported).toBe(false);
});

it("a late approval after the host stops cannot start capture or restore input permission", async () => {
	let approve!: (value: { response: number; checkboxChecked?: boolean }) => void;
	os.consent.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				approve = resolve;
			}),
	);
	await start();
	const result = capture();
	await vi.waitFor(() => expect(os.consent).toHaveBeenCalledOnce());
	await host!.stop();
	host = undefined;
	approve({ response: 0, checkboxChecked: true });
	expect(await result).toBeNull();
	expect(os.sources).not.toHaveBeenCalled();
	expect(os.remember).not.toHaveBeenCalled();
});

it("does not advertise input capability when a late native grant callback has expired", async () => {
	const source = { id: "screen:1", display_id: "1", name: "Screen" } as DesktopCapturerSource;
	os.sources.mockResolvedValue([source]);
	await start();
	host!.setAutoShareScreen(true);
	const callback = vi.fn(() => {
		throw new Error("Request already expired");
	});
	os.handler!(request, callback);
	await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
	expect(callback.mock.calls[0]).toEqual([{ video: source }]);
	expect(host!.inputSupported).toBe(false);
});

it("serializes system pickers and settles pending requests before closing the hidden window", async () => {
	os.consent.mockResolvedValue({ response: 0 });
	let select!: (sources: DesktopCapturerSource[]) => void;
	os.sources.mockImplementationOnce(
		() =>
			new Promise<DesktopCapturerSource[]>((resolve) => {
				select = resolve;
			}),
	);
	await start();
	const first = capture();
	await vi.waitFor(() => expect(os.sources).toHaveBeenCalledOnce());
	expect(await capture()).toBeNull();
	await host!.stop();
	host = undefined;
	expect(await first).toBeNull();
	select([{ id: "screen:1", display_id: "1", name: "Screen" } as DesktopCapturerSource]);
	await Promise.resolve();
	expect(os.enabled).not.toHaveBeenCalledWith(true);
});

it("shows approval independently when the main window is hidden in the tray", async () => {
	os.parent = { isDestroyed: () => false, isVisible: () => false };
	os.consent.mockResolvedValue({ response: 1 });
	await start();
	expect(await capture()).toBeNull();
	expect(os.consent.mock.calls[0]).toHaveLength(1);
	os.parent = undefined;
});

it.runIf(process.platform === "linux")(
	"maps a sole Wayland screen source without a display id to the primary display for tablet input",
	async () => {
		vi.stubEnv("XDG_SESSION_TYPE", "wayland");
		const source = { id: "screen:0:0", display_id: "", name: "" } as DesktopCapturerSource;
		// PipeWire reports a window even for an entire monitor when both types are requested.
		os.sources.mockImplementation(({ types }) => [
			types.includes("window") ? { ...source, id: "window:0:0" } : source,
		]);
		os.consent.mockResolvedValue({ response: 0 });
		await start();
		expect((await capture())?.video).toBe(source);
		expect(os.sources).toHaveBeenCalledWith({ types: ["screen"] });
		expect(os.captureTarget).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1920, height: 1080, soleMonitor: true });
	},
);

it.runIf(process.platform === "linux")("keeps Wayland window sharing separate from the monitor grant", async () => {
	vi.stubEnv("XDG_SESSION_TYPE", "wayland");
	const source = { id: "window:0:0", display_id: "", name: "" } as DesktopCapturerSource;
	os.sources.mockResolvedValue([source]);
	os.consent.mockResolvedValue({ response: 2, checkboxChecked: true });
	await start();
	expect((await capture())?.video).toBe(source);
	expect(os.sources).toHaveBeenCalledWith({ types: ["window"] });
	expect(os.captureTarget).toHaveBeenLastCalledWith(undefined);
	expect(os.remember).not.toHaveBeenCalled();
});

it.runIf(process.platform === "linux")("remembers a screen only after the system picker grants it", async () => {
	vi.stubEnv("XDG_SESSION_TYPE", "wayland");
	const screen = { id: "screen:0:0", display_id: "", name: "" } as DesktopCapturerSource;
	const saved = Promise.resolve();
	os.remember.mockReturnValue(saved);
	os.sources.mockRejectedValueOnce(new Error("Picker cancelled")).mockResolvedValue([screen]);
	os.consent.mockResolvedValue({ response: 0, checkboxChecked: true });
	await start();
	expect(await capture()).toBeNull();
	expect(os.remember).not.toHaveBeenCalled();
	expect((await capture())?.video).toBe(screen);
	expect(os.consent).toHaveBeenCalledTimes(2);
	expect(os.remember).toHaveBeenCalledWith(true);
	await saved;
	expect((await capture())?.video).toBe(screen);
	expect(os.consent).toHaveBeenCalledTimes(2);
});

it.runIf(process.platform === "linux")(
	"respects disabling automatic sharing while the system picker is open",
	async () => {
		vi.stubEnv("XDG_SESSION_TYPE", "wayland");
		const screen = { id: "screen:0:0", display_id: "", name: "" } as DesktopCapturerSource;
		os.consent.mockResolvedValue({ response: 0, checkboxChecked: true });
		os.sources.mockImplementationOnce(() => {
			host!.setAutoShareScreen(false);
			return [screen];
		});
		await start();
		expect((await capture())?.video).toBe(screen);
		expect(os.remember).not.toHaveBeenCalled();
	},
);

it.runIf(process.platform === "linux")("does not guess which monitor a Wayland picker returned", async () => {
	vi.stubEnv("XDG_SESSION_TYPE", "wayland");
	os.displayCount = 2;
	const source = { id: "screen:0:0", display_id: "", name: "" } as DesktopCapturerSource;
	os.sources.mockResolvedValue([source]);
	await start();
	host!.setAutoShareScreen(true);
	expect((await capture())?.video).toBe(source);
	expect(os.sources).toHaveBeenCalledWith({ types: ["screen"] });
	expect(os.captureTarget).toHaveBeenLastCalledWith(undefined);
});

it.runIf(process.platform === "linux")(
	"uses the sole system-selected Wayland source directly on initial capture and after sharing is stopped",
	async () => {
		vi.stubEnv("XDG_SESSION_TYPE", "wayland");
		const first = { id: "window:0:0", display_id: "", name: "" } as DesktopCapturerSource;
		const next = { id: "window:1:0", display_id: "", name: "" } as DesktopCapturerSource;
		os.sources.mockResolvedValueOnce([first]).mockResolvedValueOnce([next]);
		// A redundant app picker would cancel; the system already selected this source.
		os.consent.mockResolvedValue({ response: 0 });
		await start();
		host!.setAutoShareScreen(true);
		expect((await capture())?.video).toBe(first);
		expect((await capture())?.video).toBe(next);
		expect(os.sources).toHaveBeenCalledTimes(2);
		expect(os.consent).not.toHaveBeenCalled();
	},
);

it.runIf(process.platform === "linux")(
	"still asks for app approval before using the system-selected Wayland source for an unremembered phone",
	async () => {
		vi.stubEnv("XDG_SESSION_TYPE", "wayland");
		const source = { id: "window:0:0", display_id: "", name: "" } as DesktopCapturerSource;
		os.sources.mockResolvedValue([source]);
		os.consent.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
		await start();
		expect(await capture()).toBeNull();
		expect(os.sources).not.toHaveBeenCalled();
		expect((await capture())?.video).toBe(source);
		expect(os.consent).toHaveBeenCalledTimes(2);
	},
);

it.runIf(process.platform === "linux")(
	"keeps explicit source selection on X11 even when only one source is returned",
	async () => {
		vi.stubEnv("XDG_SESSION_TYPE", "x11");
		vi.stubEnv("WAYLAND_DISPLAY", "");
		const source = { id: "window:1:0", display_id: "", name: "Window" } as DesktopCapturerSource;
		os.sources.mockResolvedValue([source]);
		os.consent.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 });
		await start();
		expect((await capture())?.video).toBe(source);
		expect(os.consent).toHaveBeenCalledTimes(2);
	},
);

it.runIf(process.platform === "linux")(
	"does not silently choose a Wayland source if several candidates are returned",
	async () => {
		vi.stubEnv("XDG_SESSION_TYPE", "wayland");
		os.sources.mockResolvedValue([
			{ id: "window:1:0", display_id: "", name: "First" },
			{ id: "window:2:0", display_id: "", name: "Second" },
		]);
		os.consent.mockResolvedValue({ response: 0 });
		await start();
		host!.setAutoShareScreen(true);
		expect(await capture()).toBeNull();
		expect(os.consent).toHaveBeenCalledOnce();
	},
);

it.runIf(process.platform === "linux")(
	"limits Wayland frames and close to the current authorized main frame and stream",
	async () => {
		vi.stubEnv("XDG_SESSION_TYPE", "wayland");
		host = await startDesktopRemoteDesktopHost({
			appRoot: "/isolated",
			isPackaged: false,
			inputEnabled: false,
			signalingTargets: ["wss://example.invalid/host"],
			waylandScreenTokens: { read: async () => null, replace: async () => {} },
		});
		const open = os.ipcHandlers.get("agent567:screen:open")!;
		const frame = os.ipcHandlers.get("agent567:screen:frame")!;
		const close = os.ipcHandlers.get("agent567:screen:close")!;
		const main = { senderFrame: os.mainFrame };
		const foreign = { senderFrame: {} };
		os.consent.mockResolvedValueOnce({ response: 1 });
		expect(await open(main)).toEqual({ status: "cancelled" });
		host.setAutoShareScreen(true);
		expect(await open(foreign)).toEqual({ status: "cancelled" });
		expect(os.monitor.open).not.toHaveBeenCalled();
		os.monitor.open.mockResolvedValue("ready");
		os.monitor.nextFrame.mockResolvedValue(Buffer.from("frame"));
		const { id } = (await open(main)) as { id: string };
		expect(await frame(foreign, id)).toBeNull();
		expect(await frame(main, "expired")).toBeNull();
		close(foreign, id);
		close(main, "expired");
		expect(os.monitor.close).not.toHaveBeenCalled();
		expect(await frame(main, id)).toEqual(Buffer.from("frame"));
		close(main, id);
		expect(await frame(main, id)).toBeNull();
		expect(os.monitor.close).toHaveBeenCalledOnce();
	},
);

async function startWaylandCapture() {
	vi.stubEnv("XDG_SESSION_TYPE", "wayland");
	host = await startDesktopRemoteDesktopHost({
		appRoot: "/isolated",
		isPackaged: false,
		inputEnabled: false,
		signalingTargets: ["wss://example.invalid/host"],
		onAutoShareScreenChange: os.remember,
		waylandScreenTokens: { read: async () => null, replace: async () => {} },
	});
	return () => os.ipcHandlers.get("agent567:screen:open")!({ senderFrame: os.mainFrame });
}

it.runIf(process.platform === "linux")(
	"requests a persistent portal stream on the first remembered share",
	async () => {
		const open = await startWaylandCapture();
		os.consent.mockResolvedValue({ response: 0, checkboxChecked: true });
		os.monitor.open.mockResolvedValueOnce("cancelled").mockImplementationOnce(async (onGranted) => {
			expect(os.remember).not.toHaveBeenCalled();
			await onGranted();
			return "ready";
		});
		expect(await open()).toEqual({ status: "cancelled" });
		expect(os.remember).not.toHaveBeenCalled();
		expect(await open()).toMatchObject({ status: "ready" });
		expect(os.remember).toHaveBeenCalledExactlyOnceWith(true);
		expect(os.sources).not.toHaveBeenCalled();
	},
);

it.runIf(process.platform === "linux")("uses a one-shot window choice only for the same frame", async () => {
	const open = await startWaylandCapture();
	os.consent.mockResolvedValueOnce({ response: 2, checkboxChecked: true }).mockResolvedValue({ response: 1 });
	os.sources.mockResolvedValue([{ id: "window:1", display_id: "", name: "Editor" }]);
	expect(await open()).toEqual({ status: "unavailable" });
	const selected = await new Promise<Streams | null>((resolve) =>
		os.handler!({ ...request, frame: os.mainFrame } as DisplayMediaRequestHandlerHandlerRequest, resolve),
	);
	expect(selected?.video).toMatchObject({ id: "window:1" });
	expect(os.consent).toHaveBeenCalledOnce();
	expect(os.sources).toHaveBeenCalledWith({ types: ["window"] });
	expect(await capture()).toBeNull();
	expect(os.monitor.open).not.toHaveBeenCalled();
	expect(os.remember).not.toHaveBeenCalled();
});
