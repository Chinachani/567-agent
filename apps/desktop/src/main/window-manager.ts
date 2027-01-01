import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, nativeTheme } from "electron";
import { isSpeechInputBuildEnabled } from "../shared/feature-flags.js";
import { getWindowIconOverride } from "./app-icon/app-icon-service.js";
import { setAppMonitorWindowVisible } from "./app-monitor/app-monitor-service.js";
import { type RendererConsoleLevel, shouldPersistRendererConsoleMessage } from "./logger/renderer-console-policy.js";
import { getAppLogger } from "./logger.js";
import { isMainWindowAppNavigation } from "./main-window-navigation.js";
import { createMainWindowRecovery } from "./main-window-recovery.js";
import { openExternalUrl } from "./open-external.js";
import { isQuitCleanupStarted } from "./quit-cleanup.js";
import { configureMainWindowMediaPermissions } from "./speech-input/media-permissions.js";
import { attachUiZoom, getInitialTrafficLightPosition } from "./ui-zoom/ui-zoom-service.js";

const isMac = process.platform === "darwin";
const appRoot = app.isPackaged ? app.getAppPath() : process.cwd();
const resDir = app.isPackaged ? appRoot : join(appRoot, "dist");
const buildDir = app.isPackaged ? join(process.resourcesPath, "build") : join(appRoot, "build");
const devServerUrl = process.env.AGENT567_DESKTOP_DEV_URL;
const RESIZE_OBSERVER_DELIVERY_WARNING = "ResizeObserver loop completed with undelivered notifications.";

function isChromiumResizeObserverDiagnostic(message: string, line: number, sourceId: string): boolean {
	return line === 0 && sourceId === "" && message === RESIZE_OBSERVER_DELIVERY_WARNING;
}

export const iconPath: Record<string, string> = {
	darwin: join(buildDir, "icon.icns"),
	win32: join(buildDir, "icon.ico"),
	linux: join(buildDir, "icon.png"),
};

export const appIconPngPath = join(buildDir, "icon.png");

export const trayIconPaths = {
	light: join(buildDir, "tray-light.png"),
	dark: join(buildDir, "tray-dark.png"),
	// macOS applies the menu bar's contrast to this monochrome template.
	template: join(buildDir, "trayTemplate.png"),
};

let mainWindow: BrowserWindow | null = null;
let onMainWindowRecreated: ((window: BrowserWindow) => void) | undefined;

export function getMainWindow(): BrowserWindow | null {
	return mainWindow;
}

export function setMainWindow(win: BrowserWindow | null): void {
	mainWindow = win;
}

export function setMainWindowRecreatedHandler(handler: (window: BrowserWindow) => void): void {
	onMainWindowRecreated = handler;
}

/** Native chrome keeps session controls independent of the main tray window. */
export function createSessionWindow(mode: "interactive" | "viewer"): {
	window: BrowserWindow;
	load: () => Promise<void>;
} {
	const window = new BrowserWindow({
		title: "567 Agent",
		width: 880,
		height: 760,
		minWidth: 380,
		minHeight: 540,
		autoHideMenuBar: true,
		show: false,
		icon: getWindowIconOverride() ?? iconPath[process.platform],
		backgroundColor: nativeTheme.shouldUseDarkColors ? "#161616" : "#f5f5f7",
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			preload: join(resDir, "preload/index.js"),
			sandbox: true,
			...(mode === "viewer" ? { partition: `session-viewer-${randomUUID()}` } : {}),
			additionalArguments:
				mode === "viewer"
					? ["--agent567-session-window", "--agent567-session-viewer"]
					: ["--agent567-session-window"],
		},
	});
	const denyNavigation = (event: Electron.Event) => event.preventDefault();
	window.webContents.on("will-navigate", denyNavigation);
	window.webContents.on("will-redirect", denyNavigation);
	window.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https?:/i.test(url)) void openExternalUrl(url).catch(() => {});
		return { action: "deny" };
	});
	window.once("ready-to-show", () => revealMainWindow(window));
	return {
		window,
		load: () => (devServerUrl ? window.loadURL(devServerUrl) : window.loadFile(join(resDir, "renderer/index.html"))),
	};
}

export function createWindow(): BrowserWindow {
	const windowLog = getAppLogger("window");
	const rendererLog = getAppLogger("renderer", "render");
	const preloadPath = join(resDir, "preload/index.js");
	const rendererPath = join(resDir, "renderer/index.html");
	windowLog.info("create", {
		devServerUrl,
		iconPath: iconPath[process.platform],
		preloadPath,
		rendererPath,
	});

	mainWindow = new BrowserWindow({
		title: "567 Agent",
		width: 1280,
		height: 800,
		show: false,
		// 最小尺寸：低于此值会过度收缩导致布局不可用。窄屏响应式在此宽度下仍生效。
		minWidth: 380,
		minHeight: 600,
		icon: getWindowIconOverride() ?? iconPath[process.platform],
		transparent: isMac,
		frame: isMac,
		titleBarStyle: isMac ? "hiddenInset" : undefined,
		trafficLightPosition: isMac ? getInitialTrafficLightPosition() : undefined,
		vibrancy: isMac ? "sidebar" : undefined,
		visualEffectState: isMac ? "active" : undefined,
		backgroundColor: isMac ? undefined : nativeTheme.shouldUseDarkColors ? "#161616" : "#f5f5f7",
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			preload: preloadPath,
			// 会话级内置浏览器用 <webview> 标签渲染预览页面。
			webviewTag: true,
		},
	});
	attachUiZoom(mainWindow.webContents);
	if (isSpeechInputBuildEnabled()) {
		configureMainWindowMediaPermissions(mainWindow.webContents.session, mainWindow.webContents);
	}

	// 内置浏览器（<webview>）单窗预览：页面内的 window.open/target=_blank 不另开窗口，
	// 重定向到同一 webview 加载，保持单窗体验。
	mainWindow.webContents.on("did-attach-webview", (_event, webviewContents) => {
		webviewContents.setWindowOpenHandler(({ url }) => {
			if (/^https?:\/\//i.test(url)) {
				void webviewContents.loadURL(url).catch((error: unknown) => {
					windowLog.error("webview open in-place failed", { url, error });
				});
			}
			return { action: "deny" };
		});
	});
	setAppMonitorWindowVisible(mainWindow.isVisible());
	const win = mainWindow;
	const recovery = createMainWindowRecovery({
		isActive: () =>
			win === mainWindow &&
			!win.isDestroyed() &&
			!win.webContents.isDestroyed() &&
			!isQuitCleanupStarted() &&
			!(app as typeof app & { isQuitting?: boolean }).isQuitting,
		isVisible: () => win.isVisible() && !win.isMinimized(),
		reload: () => void loadMainWindow(win),
		onLimit: () => windowLog.warn("main renderer recovery limit reached"),
	});
	win.webContents.on("render-process-gone", (_event, details) => recovery.gone(details.reason));
	win.on("restore", recovery.shown);

	mainWindow.on("ready-to-show", () => {
		windowLog.info("ready-to-show");
	});
	mainWindow.on("show", () => {
		recovery.shown();
		windowLog.info("show");
		setAppMonitorWindowVisible(true);
	});
	mainWindow.on("hide", () => {
		windowLog.info("hide");
		setAppMonitorWindowVisible(false);
	});
	mainWindow.on("close", () => {
		windowLog.info("close");
	});
	mainWindow.on("closed", () => {
		windowLog.info("closed");
		setAppMonitorWindowVisible(false);
	});
	mainWindow.webContents.on("did-finish-load", () => {
		recovery.loaded();
		windowLog.info("did-finish-load", mainWindow?.webContents.getURL());
	});
	mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
		windowLog.error("did-fail-load", {
			errorCode,
			errorDescription,
			validatedURL,
			isMainFrame,
		});
	});
	mainWindow.webContents.on("preload-error", (_event, preloadPathForError, error) => {
		windowLog.error("preload-error", { preloadPath: preloadPathForError, error });
	});
	mainWindow.webContents.on("console-message", (_event, level, message, line, sourceId) => {
		// Chromium defers remaining ResizeObserver callbacks to the next frame while a split pane is
		// continuously resized. It reports that normal delivery behavior as an internal console error.
		if (isChromiumResizeObserverDiagnostic(message, line, sourceId)) return;
		const levelLabel: RendererConsoleLevel = (["log", "info", "warn", "error"] as const)[level] ?? "log";
		if (!shouldPersistRendererConsoleMessage(levelLabel, message)) return;
		rendererLog[levelLabel](`[${sourceId}:${line}] ${message}`);
	});
	mainWindow.webContents.on("unresponsive", () => {
		windowLog.error("unresponsive");
	});
	mainWindow.webContents.on("responsive", () => {
		windowLog.info("responsive");
	});
	const appUrl = devServerUrl || pathToFileURL(rendererPath).href;
	mainWindow.webContents.on("will-navigate", (event, url) => {
		if (isMainWindowAppNavigation(url, appUrl)) return;
		event.preventDefault();
		if (/^(https?:|mailto:|tel:)/i.test(url)) {
			void openExternalUrl(url).catch(() => windowLog.warn("default application could not open the link"));
		}
	});
	mainWindow.webContents.setWindowOpenHandler(({ url }) => {
		void openExternalUrl(url).catch((error: unknown) => {
			windowLog.error("open external failed", { url, error });
		});
		return { action: "deny" };
	});

	return mainWindow;
}

export async function loadMainWindow(win: BrowserWindow): Promise<void> {
	if (win.isDestroyed()) return;
	const windowLog = getAppLogger("window");
	const rendererPath = join(resDir, "renderer/index.html");
	const startedAt = Date.now();
	try {
		if (devServerUrl) {
			await win.loadURL(devServerUrl);
		} else {
			await win.loadFile(rendererPath);
		}
		windowLog.info("main-renderer-ready", { durationMs: Date.now() - startedAt });
		// E2E (AGENT567_E2E=1): skip auto DevTools so extra windows do not steal WebdriverIO focus.
		if (app.isPackaged || process.env.AGENT567_E2E === "1" || win.isDestroyed()) return;
		win.webContents.openDevTools({ mode: "detach", activate: true });
		windowLog.info("open-devtools", { opened: win.webContents.isDevToolsOpened() });
	} catch (error) {
		windowLog.error(devServerUrl ? "loadURL failed" : "loadFile failed", error);
	}
}

/**
 * Show a BrowserWindow, with a Windows STARTUPINFO workaround.
 *
 * If the process was started with STARTF_USESHOWWINDOW + SW_HIDE (older
 * windows-launcher used HideWindow:true), Windows ignores the first
 * ShowWindow nCmdShow and forces hide. Electron still emits "show", but
 * the HWND has WS_VISIBLE cleared. A second show makes it actually visible.
 * Harmless when the launcher no longer sets HideWindow.
 */
export function revealMainWindow(win: BrowserWindow): void {
	if (win.isDestroyed()) return;
	win.show();
	if (process.platform === "win32" && !win.isDestroyed()) {
		win.show();
	}
}

export function showMainWindow(): BrowserWindow {
	if (!mainWindow || mainWindow.isDestroyed()) {
		const win = createWindow();
		onMainWindowRecreated?.(win);
		win.once("ready-to-show", () => {
			if (win.isDestroyed()) return;
			revealMainWindow(win);
			win.focus();
		});
		void loadMainWindow(win);
		return win;
	}

	// macOS 上仅靠 BrowserWindow.focus() 无法将后台应用带到前台，
	// 必须先通过 app.focus() 让应用成为活动应用。
	if (isMac) {
		app.focus({ steal: true });
	}

	if (mainWindow.isMinimized()) {
		mainWindow.restore();
	}
	revealMainWindow(mainWindow);
	mainWindow.focus();
	return mainWindow;
}
