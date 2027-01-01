import { applyAppIcon } from "./app-icon/app-icon-service.js";
import { disposeAskpassChannel } from "./ssh/askpass-runtime.js";
import { disposeSshPortForwards } from "./ssh/port-forward-service.js";
import { disposeAllTerminals } from "./terminal/terminal-owner.js";
import "./windows-data-bootstrap.js";
import "./telemetry/bootstrap.js";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT567_HOME_ENV, getAgent567HomePath } from "@567agent/action-rpc";
import { app, type BrowserWindow, dialog, ipcMain, nativeTheme, protocol, session, shell } from "electron";
import { APP_RUNTIME_NAME } from "../shared/app-identity.js";
import {
	APP_LIFECYCLE_DESIGN_SHARE_OPEN_CHANNEL,
	APP_LIFECYCLE_RETRY_BOOT_MIGRATIONS_CHANNEL,
	findDesignSharePath,
	isDesignSharePath,
} from "../shared/app-lifecycle-ipc.js";
import { isCloudBuildEnabled } from "../shared/feature-flags.js";
import { NewApiService } from "./567api/newapi-service.js";
import { getApi567RouteStore } from "./567api/service-route-store.js";
import { stopAllOpenMarketplaceMcpRuntimes } from "./abilities/open-marketplace/open-marketplace-mcp-runtime-host.js";
import { ActionApprovalBroker } from "./app-actions/approval-broker.js";
import { createAppActionSystem } from "./app-actions/index.js";
import { createActionRpcRuntime } from "./app-actions/rpc.js";
import { APP_ASSET_PROTOCOL_PRIVILEGE, registerAppAssetProtocol } from "./app-asset-protocol.js";
import { createAppDebugRuntime } from "./app-debug/index.js";
import { createDebugRpcRuntime } from "./app-debug/rpc.js";
import { configureRendererCdp } from "./app-debug/ui/renderer-cdp.js";
import { registerAppLifecycleIpc } from "./app-lifecycle.js";
import { installApplicationMenu } from "./app-menu.js";
import { initializeAppMonitor, shutdownAppMonitor } from "./app-monitor/app-monitor-service.js";
import { shutdownBatchTaskExecutor } from "./batch-tasks/batch-task-executor.js";
import { initializeDesktopBatchTaskService } from "./batch-tasks/batch-task-service.js";
import { shutdownBrowserAutomationService } from "./browser-automation/index.js";
import { parseActionCliCommand, runActionCliCommand } from "./cli/action-command.js";
import { parseAgentRpcCommand, runAgentRpcCommand } from "./cli/agent-rpc-command.js";
import { parseHelpCliCommand, runHelpCliCommand } from "./cli/help-command.js";
import { parseOcrCliCommand, runOcrCliCommand } from "./cli/ocr-command.js";
import { parsePackagedAgentCliCommand } from "./cli/packaged-agent-cli-command.js";
import { parsePdfCliCommand, runPdfCliCommand } from "./cli/pdf-command.js";
import { readConfigSync } from "./config/desktop-config-store.js";
import { migrateWebviewPartitions } from "./config/webview-partitions.js";
import { ensureAgent567CommandShim, ensureDevAgent567CliShim, ensureDevCliShim } from "./dev-cli-shim.js";
import {
	getDiagnosticsLogPath,
	installChromiumFetchForMain,
	installMainDiagnostics,
	registerLocalNetworkAccess,
} from "./diagnostics.js";
import { fixPath } from "./fix-path.js";
import { initAppLanguage, mainT } from "./i18n/index.js";
import { getImHost } from "./im-host/index.js";
import { syncAppshotGesture } from "./ipc/appshot.js";
import { persistAgent567CliPaths } from "./ipc/fs.js";
import { registerI18nIpc } from "./ipc/i18n.js";
import {
	type IpcTeardown,
	registerAllIpc,
	registerBatchTasksIpc,
	registerSchedulerIpc,
	teardownAllIpc,
} from "./ipc/index.js";
import { syncQuickPanelTrigger } from "./ipc/quickpanel.js";
import { installSessionViewerGuard } from "./ipc/session-viewer-guard.js";
import { registerKnowledgeIpc } from "./knowledge/ipc.js";
import { reloadKnowledgePoller, shutdownKnowledgePoller } from "./knowledge/poller.js";
import { shouldDisableLinuxGpu } from "./linux-gpu-recovery.js";
import { getLocalRpcServerEndpointFilePath } from "./local-rpc/endpoint-file.js";
import { type DesktopLocalRpcServerHandle, startDesktopLocalRpcServer } from "./local-rpc/server.js";
import { getAppLogger } from "./logger.js";
import { openExternalUrl } from "./open-external.js";
import { stopAllPluginSpawns } from "./plugins/command-spawner.js";
import { PluginActionService } from "./plugins/plugin-action-service.js";
import { discoverSystemPlugins } from "./plugins/plugin-catalog.js";
import { startConfiguredPluginDevWatches } from "./plugins/plugin-dev-bootstrap.js";
import { stopAllPluginDevWatches } from "./plugins/plugin-dev-watch.js";
import { createDesktopPluginPackageOpenService } from "./plugins/plugin-package-open.js";
import { stopAllUiohookConsumers } from "./quickpanel-trigger.js";
import { createQuickPanelWindow } from "./quickpanel-window.js";
import { isQuitCleanupStarted, runQuitCleanup, setQuitCleanup } from "./quit-cleanup.js";
import { startDesktopRemoteAccess, stopDesktopRemoteAccess } from "./remote-control/desktop-remote-access-service.js";
import {
	startDesktopRemoteDesktopHost,
	stopDesktopRemoteDesktopHost,
} from "./remote-control/desktop-remote-desktop-service.js";
import { DesktopRemotePairingService } from "./remote-control/desktop-remote-pairing-service.js";
import { startRendererAfterSessionPreparation } from "./renderer-startup.js";
import { RESOURCE_PROTOCOL_PRIVILEGES, registerResourceProtocols } from "./resource-protocols.js";
import { beginSharedRuntimeShutdown, disposeSharedRuntime, getSharedRuntime } from "./runtime.js";
import { getRuntimeManager } from "./runtimes/manager.js";
import { initializeSandboxCapability } from "./sandbox/capability.js";
import { createDesktopSchedulerDependencies } from "./scheduler/desktop-scheduler-wiring.js";
import { initScheduler, shutdownScheduler } from "./scheduler/scheduler.js";
import { initializeDesktopSchedulerService } from "./scheduler/scheduler-service.js";
import { runStartupMigrations } from "./startup-migrations.js";
import { initializeMainTelemetry, shutdownMainTelemetry } from "./telemetry/index.js";
import {
	createTray,
	getHideToTrayOnClose,
	getTray,
	rebuildTrayContextMenu,
	setHideToTrayOnClose,
} from "./tray-manager.js";
import { consumePendingUpdateRelaunch } from "./update-relaunch-marker.js";
import { getAppVersion, recordUpdaterVersion, runUpgradeE2e, updaterService } from "./updater.js";
import {
	createWindow,
	getMainWindow,
	loadMainWindow,
	revealMainWindow,
	setMainWindow,
	setMainWindowRecreatedHandler,
	showMainWindow,
} from "./window-manager.js";
import { resolveWindowsDataLayoutForProcess } from "./windows-data-layout.js";

// 启动早期修复 GUI 进程的 PATH(补回 homebrew 等登录 shell 路径),必须先于
// RuntimeManager.applyEnv() 与 coding-agent 的 bash 执行。详见 fix-path.ts。
fixPath();

app.setName("567 Agent");
app.setAppUserModelId("com.api567.agent");

// registerSchemesAsPrivileged 整个进程只能调用一次且须在 ready 前：
// 所有自定义 scheme（插件、主题、应用资源、媒体流）的特权声明在此合并注册。
protocol.registerSchemesAsPrivileged([...RESOURCE_PROTOCOL_PRIVILEGES, APP_ASSET_PROTOCOL_PRIVILEGE]);
const isMac = process.platform === "darwin";
const appRoot = app.isPackaged ? app.getAppPath() : process.cwd();
const devMainEntryPath = join(appRoot, "dist/main/index.js");
const packagedCliBinaryName = process.platform === "win32" ? "567-agent.exe" : "567-agent";
const packagedCliPlatformTag = `${process.platform}-${process.arch}`;
const packagedCliAppPath = join(process.resourcesPath, "cli-app", "bin", packagedCliPlatformTag, packagedCliBinaryName);
const packagedAgentCliArgs = parsePackagedAgentCliCommand(process.argv, app.isPackaged);

function runPackagedAgentCli(args: readonly string[]): Promise<number> {
	return new Promise((resolve) => {
		const child = spawn(packagedCliAppPath, [...args], {
			cwd: process.cwd(),
			env: process.env,
			stdio: "inherit",
			windowsHide: true,
		});
		child.once("error", (error) => {
			process.stderr.write(
				`567 Agent bridge CLI could not start: ${error instanceof Error ? error.message : String(error)}\n`,
			);
			resolve(1);
		});
		child.once("exit", (code, signal) => {
			resolve(code ?? (signal ? 1 : 0));
		});
	});
}
// Command-specific parsers run before the top-level help parser so commands
// like `action -h` and `ocr -h` can render their own help text.
const ocrCliCommand = parseOcrCliCommand(process.argv);
const actionCliCommand = ocrCliCommand === null ? parseActionCliCommand(process.argv) : null;
const pdfCliCommand = ocrCliCommand === null && actionCliCommand === null ? parsePdfCliCommand(process.argv) : null;
const helpCliCommand =
	ocrCliCommand === null && actionCliCommand === null && pdfCliCommand === null
		? parseHelpCliCommand(process.argv)
		: null;
// `--agent-rpc` is the IM sidecar's discriminator: when present we
// short-circuit into @567agent/coding-agent's main and skip every UI/IPC
// bring-up below. See cli/agent-rpc-command.ts for the full rationale.
const agentRpcArgs =
	pdfCliCommand === null && ocrCliCommand === null && actionCliCommand === null && helpCliCommand === null
		? parseAgentRpcCommand(process.argv)
		: null;
const isCliMode =
	pdfCliCommand !== null ||
	ocrCliCommand !== null ||
	actionCliCommand !== null ||
	helpCliCommand !== null ||
	agentRpcArgs !== null ||
	packagedAgentCliArgs !== null;

if (!isCliMode) installSessionViewerGuard(ipcMain, () => NewApiService.getInstance().canViewSessionHistory());
initializeMainTelemetry({ enabled: !isCliMode });

// 给 V8 老生代一个明确上限：超过会抛 `RangeError: Invalid string length` /
// JS heap out of memory，能被 uncaughtException 接到并落盘栈；否则任 RSS 自然
// 膨胀，最终被 Linux OOM Killer SIGKILL，进程静默消失、连一行日志都来不及写。
// 4096MB 是当前桌面端图片/PDF/批量任务工作集的经验上限，未来如果常驻数据更大
// 再上调；CLI 模式跑短任务，沿用默认值即可。
if (!isCliMode) {
	app.commandLine.appendSwitch("js-flags", "--max-old-space-size=4096");
}

if (process.platform === "linux") {
	// 强制使用 X11 / XWayland 模式，彻底解决 Ubuntu GNOME 下 Mutter 屏蔽 Fcitx5 导致无法输入中文的问题
	app.commandLine.appendSwitch("ozone-platform", "x11");
}

// agent-rpc mode talks to its parent over stdout via the coding-agent
// RPC protocol (NDJSON). Two console-related hazards we have to defuse:
//
//   1) installMainDiagnostics() monkey-patches console.log into a file
//      logger. coding-agent's RPC output goes through `console.log` so
//      the patch would swallow every response and the sidecar hangs on
//      handshake. Skip it.
//   2) Other main-process modules (installChromiumFetchForMain,
//      registerLocalNetworkAccess, sandbox probes…) call `console.log`
//      for status. With (1) skipped, those land on raw stdout and
//      interleave with RPC NDJSON, corrupting the protocol. Redirect
//      every console method to stderr in agent-rpc mode so the only
//      thing on stdout is coding-agent's own JSON.
if (agentRpcArgs) {
	const writeStderr = (level: string, args: unknown[]) => {
		const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a, null, 0))).join(" ");
		process.stderr.write(`[${level}] ${line}\n`);
	};
	console.log = (...args: unknown[]) => writeStderr("log", args);
	console.info = (...args: unknown[]) => writeStderr("info", args);
	console.warn = (...args: unknown[]) => writeStderr("warn", args);
	console.error = (...args: unknown[]) => writeStderr("error", args);
	console.debug = (...args: unknown[]) => writeStderr("debug", args);
	// Quietly swallow stdin errors so a parent-side EPIPE / ECONNRESET
	// doesn't surface as a Node unhandledException before readline has
	// a chance to attach its own listeners. Deliberately do NOT call
	// resume() here — that would drain bytes the downstream readline
	// expects to read as the handshake line.
	if (process.stdin) {
		process.stdin.on("error", () => {});
	}
} else {
	installMainDiagnostics();
}
const mainLog = getAppLogger("main");
const rendererCdp = configureRendererCdp({
	isCliMode,
	isPackaged: app.isPackaged,
	devServerUrl: process.env.AGENT567_DESKTOP_DEV_URL,
	portValue: process.env.AGENT567_DEBUG_CDP_PORT,
});
process.env[AGENT567_HOME_ENV] = getAgent567HomePath();

if (isCliMode) {
	const cliUserDataDir =
		ocrCliCommand !== null
			? "agent567-ocr-cli"
			: pdfCliCommand !== null
				? "agent567-pdf-cli"
				: actionCliCommand !== null
					? `agent567-action-cli-${process.pid}`
					: helpCliCommand !== null
						? `agent567-help-cli-${process.pid}`
						: packagedAgentCliArgs !== null
							? `agent567-agent-bridge-cli-${process.pid}`
							: `agent567-agent-rpc-${process.pid}`;
	app.setPath("userData", join(tmpdir(), cliUserDataDir));
	app.commandLine.appendSwitch("disable-gpu");
	app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
	app.commandLine.appendSwitch("disk-cache-size", "0");
	// Linux: the CLI/agent-rpc child is a headless Electron spawned from
	// within the parent Electron (im-gateway → coding-agent-spec bin =
	// process.execPath + --agent-rpc). Chromium's setuid/namespace sandbox
	// frequently fails to initialize for such a nested spawn (no suid
	// chrome-sandbox, restricted unprivileged user namespaces), and
	// `app.whenReady()` then never resolves — the IM host sees a 10s
	// "handshake timed out" with no child stderr because runAgentRpcCommand
	// runs inside whenReady(). The child renders no untrusted web content,
	// so disabling the sandbox here is safe. `disable-dev-shm-usage` avoids
	// the related /dev/shm-too-small hang on minimal Linux setups.
	if (process.platform === "linux") {
		app.commandLine.appendSwitch("no-sandbox");
		app.commandLine.appendSwitch("disable-dev-shm-usage");
	}
	// CLI mode is agent-driven: keep stderr clean of Electron's dev-time
	// security advisories so callers can rely on stderr being structured
	// NDJSON progress + errors only.
	process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = "true";
}

// app 名字必须在任何 safeStorage 调用之前固定，且开发态与打包版取同一个值：
// safeStorage 按 app 名字定位主密钥，名字分叉会让两侧各持一把密钥，
// 共享 ~/.567agent 时表现为凭据"丢失"并互相覆盖（见 shared/app-identity.ts）。
app.name = APP_RUNTIME_NAME;

if (!isCliMode && process.platform === "win32") {
	const windowsDataLayout = resolveWindowsDataLayoutForProcess();
	app.setPath("userData", windowsDataLayout.userData);
	app.setPath("sessionData", windowsDataLayout.sessionData);
	app.setPath("logs", windowsDataLayout.logs);
}

if (!isCliMode && process.platform === "linux" && shouldDisableLinuxGpu(app.getPath("userData"))) {
	app.commandLine.appendSwitch("disable-gpu");
	app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
	mainLog.warn(
		process.env.AGENT567_ENABLE_GPU === "1"
			? "repeated Linux GPU crashes detected; using software rendering for this launch"
			: "Linux GPU acceleration is disabled for this launch; set AGENT567_ENABLE_GPU=1 to opt in",
	);
}

let ipcTeardown: IpcTeardown | undefined;
let teardownSchedulerIpc: (() => void) | undefined;
let teardownBatchTasksIpc: (() => void) | undefined;
let localRpcServer: DesktopLocalRpcServerHandle | undefined;
let appMonitorInitializationPromise: Promise<void> | undefined;

function ensureAppMonitorInitialized(): Promise<void> {
	appMonitorInitializationPromise ??= initializeAppMonitor();
	return appMonitorInitializationPromise;
}

function attachMainWindowLifecycle(mainWindow: BrowserWindow): void {
	const sendWindowMaximizedChanged = () => {
		mainWindow.webContents.send("vetta:window:maximized-changed", mainWindow.isMaximized());
	};
	mainWindow.on("maximize", sendWindowMaximizedChanged);
	mainWindow.on("unmaximize", sendWindowMaximizedChanged);

	// On macOS: close button hides window (follows macOS platform convention)
	// On Windows/Linux: close button hides to tray
	mainWindow.on("close", (event) => {
		if (isMac) {
			const appAny = app as typeof app & { isQuitting?: boolean };
			if (!appAny.isQuitting) {
				event.preventDefault();
				getMainWindow()?.hide();
				return;
			}
		} else if (getHideToTrayOnClose() && getTray()) {
			const appAny = app as typeof app & { isQuitting?: boolean };
			if (!appAny.isQuitting) {
				event.preventDefault();
				getMainWindow()?.hide();
				rebuildTrayContextMenu();
			}
		}
	});

	mainWindow.on("closed", () => {
		setMainWindow(null);
		if (ipcTeardown) {
			teardownAllIpc(ipcTeardown);
			ipcTeardown = undefined;
		}
		if (teardownSchedulerIpc) {
			teardownSchedulerIpc();
			teardownSchedulerIpc = undefined;
		}
		if (teardownBatchTasksIpc) {
			teardownBatchTasksIpc();
			teardownBatchTasksIpc = undefined;
		}
	});
}

const gotSingleLock = isCliMode ? true : app.requestSingleInstanceLock();
const pluginPackageOpenService = isCliMode ? undefined : createDesktopPluginPackageOpenService();
pluginPackageOpenService?.enqueueFromArgv(process.argv);
const pendingDesignSharePaths: string[] = [];
let designShareOpenReady = false;

function enqueueDesignShareOpen(filePath: string): boolean {
	if (isCliMode || !isDesignSharePath(filePath)) return false;
	if (!pendingDesignSharePaths.includes(filePath)) pendingDesignSharePaths.push(filePath);
	if (designShareOpenReady) {
		showMainWindow();
		flushPendingDesignSharePaths();
	}
	return true;
}

function flushPendingDesignSharePaths(): void {
	if (!designShareOpenReady || pendingDesignSharePaths.length === 0) return;
	const window = getMainWindow();
	if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
	if (window.webContents.isLoading()) {
		window.webContents.once("did-finish-load", flushPendingDesignSharePaths);
		return;
	}
	for (const filePath of pendingDesignSharePaths.splice(0)) {
		window.webContents.send(APP_LIFECYCLE_DESIGN_SHARE_OPEN_CHANNEL, { filePath });
	}
}

function enqueueDesignShareFromArgv(argv: readonly string[]): void {
	const filePath = findDesignSharePath(argv);
	if (filePath) enqueueDesignShareOpen(filePath);
}

enqueueDesignShareFromArgv(process.argv);

// macOS Finder sends associated files through open-file. The service queues
// startup events until language, window, and plugin infrastructure are ready.
app.on("open-file", (event, filePath) => {
	if (pluginPackageOpenService?.enqueue(filePath) || enqueueDesignShareOpen(filePath)) event.preventDefault();
});

if (!gotSingleLock) {
	app.exit(0);
} else {
	app.on("second-instance", (_event, argv) => {
		pluginPackageOpenService?.enqueueFromArgv(argv);
		enqueueDesignShareFromArgv(argv);
		showMainWindow();
	});
	app.whenReady().then(async () => {
		if (pdfCliCommand) {
			const exitCode = await runPdfCliCommand(pdfCliCommand);
			// `app.quit()` does not honour `process.exitCode` reliably on macOS —
			// the graceful-quit flow can race with stdio flush and end up reporting
			// 0. Use `app.exit()` for headless one-shot CLI invocations.
			app.exit(exitCode);
			return;
		}

		if (ocrCliCommand) {
			const exitCode = await runOcrCliCommand(ocrCliCommand);
			app.exit(exitCode);
			return;
		}

		if (actionCliCommand) {
			const exitCode = await runActionCliCommand(actionCliCommand);
			app.exit(exitCode);
			return;
		}

		if (helpCliCommand) {
			const exitCode = runHelpCliCommand();
			app.exit(exitCode);
			return;
		}

		if (agentRpcArgs) {
			// agent-rpc 子进程会发出 LLM 网络请求；macOS 15 Local Network
			// Privacy 在 socket 层拦截 Node 默认 fetch 对 192.168.x / 10.x
			// 等私网地址的访问，OpenAI/Anthropic SDK 在这种情况下只能抛
			// "Connection error."。必须复用主进程对话页同款的两步规避：
			// 先触发 TCC 探针让当前 app bundle 拿到 LAN 授权，再把
			// globalThis.fetch 换成 electron.net.fetch（Chromium 网络栈，
			// 不被 LNP 拦截）。PDF / OCR CLI 不需要这条，因为它们不发
			// 跨进程网络请求。
			registerLocalNetworkAccess();
			installChromiumFetchForMain();
			const exitCode = await runAgentRpcCommand(agentRpcArgs);
			app.exit(exitCode);
			return;
		}

		if (packagedAgentCliArgs) {
			const exitCode = await runPackagedAgentCli(packagedAgentCliArgs);
			app.exit(exitCode);
			return;
		}

		await migrateWebviewPartitions(app.getPath("sessionData"), (message) => mainLog.warn(message));
		mainLog.info("diagnostics log", getDiagnosticsLogPath());
		mainLog.info("ready", {
			isPackaged: app.isPackaged,
			appPath: app.getAppPath(),
			resourcesPath: process.resourcesPath,
			execPath: process.execPath,
			argv: process.argv,
		});

		// 在创建任何窗口/托盘菜单之前同步定语言：读 desktop-config.language
		//（system | zh | en；缺省 = system）。托盘菜单与系统通知据此取文案（ADR-0031）。
		initAppLanguage();
		if (isCloudBuildEnabled()) {
			try {
				await getApi567RouteStore().initialize();
			} catch {
				console.warn("Service route configuration needs repair; account requests remain blocked");
			}
		}
		// 必须在 initAppLanguage 之后：菜单文案在构建期解析。不装配则 mac 会沿用
		// Electron 默认菜单，打包版把 Reload / DevTools 直接暴露给终端用户。
		installApplicationMenu();
		// 必须在 createWindow 之前注册：renderer preload 一加载就 sendSync 取初值，
		// 若晚于 createWindow 注册会与异步 page-load 抢跑、读到 undefined 回落错语言（首帧闪）。
		// i18n IPC 与具体窗口无关（广播给全部窗口），故脱离 registerAllIpc 独立早注册、app 级常驻。
		registerI18nIpc();
		const appLifecycle = registerAppLifecycleIpc();

		// 必须放在 whenReady 之后：早于 ready 调用时主进程 bundle identity
		// 尚未在 launchd/TCC 子系统注册，syscall 关联不到当前 app bundle，
		// 探针白发。
		registerLocalNetworkAccess();

		// 走 Chromium 网络栈替代 Node undici，绕过 macOS 15 LNP 对裸 socket 的拦截。
		// 必须在 ready 之后调用（net.fetch 依赖 session）。
		installChromiumFetchForMain();
		registerResourceProtocols();
		registerAppAssetProtocol();

		// 开发模式每次启动先清空 HTTP 缓存。插件资源的 remoteEntry.js 文件名固定，
		// Chromium 可能跨重启复用旧 chunk；但 clearCache() 会中断已经开始的网络请求，
		// 因此必须在创建窗口、加载 Vite renderer 之前完成。打包版使用版本化资源，不清缓存。
		// 协议响应的 no-store 继续作为插件开发资源的第二层保证。
		const rendererBootStartedAt = Date.now();
		let mainWindow = await startRendererAfterSessionPreparation({
			resetDevelopmentCache: app.isPackaged ? undefined : () => session.defaultSession.clearCache(),
			startRenderer: () => {
				// 直接加载真实 renderer，但先保持窗口隐藏。renderer 恢复持久化主题并绘制
				// theme-ui 启动骨架后通知主进程，再显示窗口，避免独立启动页与最终主题脱节。
				const win = createWindow();
				attachMainWindowLifecycle(win);
				void loadMainWindow(win);
				return win;
			},
		});
		const remoteControlUrl = process.env.AGENT567_REMOTE_CONTROL_URL;
		const remotePairingToken = process.env.AGENT567_REMOTE_PAIRING_TOKEN;
		const remoteDesktopTarget =
			process.env.AGENT567_REMOTE_DESKTOP_SIGNALING_URL ?? desktopSignalingTarget(remoteControlUrl);
		const remoteDesktopToken = process.env.AGENT567_REMOTE_DESKTOP_PAIRING_TOKEN ?? remotePairingToken;
		if (remoteDesktopTarget && remoteDesktopToken) {
			void startDesktopRemoteDesktopHost({
				signalingUrl: remoteDesktopTarget,
				pairingToken: remoteDesktopToken,
				inputEnabled: process.env.AGENT567_REMOTE_DESKTOP_INPUT_ENABLED === "true",
				appRoot,
				isPackaged: app.isPackaged,
				devServerUrl: process.env.AGENT567_DESKTOP_DEV_URL,
			}).catch((error: unknown) => {
				mainLog.error("remote desktop host failed to start", error);
			});
		}
		const rendererBootPaintPromise = appLifecycle.waitForRendererBootPaint();
		const rendererContentPaintPromise = appLifecycle.waitForRendererContentPaint();
		void rendererBootPaintPromise.then((result) => {
			if (mainWindow.isDestroyed()) return;
			// 被安装器重启时应用不是活动应用（ShipIt 以守护进程身份拉起），
			// 窗口 show() 出不来，用户以为没重启。仅这一种情况主动抢焦点。
			if (consumePendingUpdateRelaunch(getAgent567HomePath()) && isMac) {
				app.focus({ steal: true });
			}
			// Windows: first ShowWindow may be swallowed by STARTUPINFO SW_HIDE
			// from an older version launcher; revealMainWindow double-shows on win32.
			revealMainWindow(mainWindow);
			mainLog.info("renderer boot frame visible", {
				durationMs: Date.now() - rendererBootStartedAt,
				result,
			});
		});

		// 提前发现系统插件（ADR-0024）：填充 id 集合供协议解析，staging 不完整时早告警。
		discoverSystemPlugins();

		const initializeSandbox = async (): Promise<void> => {
			const sandboxProbeStartedAt = Date.now();
			const capability = await initializeSandboxCapability();
			mainLog.info("sandbox startup probe", capability, { durationMs: Date.now() - sandboxProbeStartedAt });
		};
		// sandbox 会在首次请求 sandbox mode 时按需探测；主动预热放到真实内容绘制后，
		// 避免与 renderer 首屏和会话恢复竞争。

		// 开发模式下覆盖 About 面板信息，避免显示 Electron 框架版本
		if (!app.isPackaged) {
			const appVersion = getAppVersion();
			app.setAboutPanelOptions({
				applicationName: mainT("menu.app.title"),
				applicationVersion: appVersion,
				version: "",
			});
		}

		// Theme IPC
		ipcMain.handle("vetta:theme:set", (_event, mode: string) => {
			nativeTheme.themeSource = mode as "system" | "light" | "dark";
			const mainWindow = getMainWindow();
			if (mainWindow) {
				const isDark = mode === "dark" || (mode === "system" && nativeTheme.shouldUseDarkColors);
				mainWindow.setVibrancy(isDark ? "sidebar" : "sidebar");
			}
		});

		ipcMain.handle("vetta:theme:get-native", () => {
			return {
				source: nativeTheme.themeSource,
				shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
			};
		});

		nativeTheme.on("updated", () => {
			const mainWindow = getMainWindow();
			if (mainWindow) {
				if (!isMac) {
					mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#161616" : "#f5f5f7");
				}
				mainWindow.webContents.send("vetta:theme:native-changed", {
					shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
				});
			}
		});

		ipcMain.handle("vetta:shell:show-in-folder", async (_event, fullPath: string) => {
			await shell.openPath(fullPath);
		});

		ipcMain.handle("vetta:shell:show-item-in-folder", (_event, fullPath: string) => {
			shell.showItemInFolder(fullPath);
		});

		ipcMain.handle("vetta:shell:open-external", async (_event, url: string) => {
			await openExternalUrl(url);
		});

		ipcMain.handle("vetta:window:minimize", () => {
			getMainWindow()?.minimize();
		});

		ipcMain.handle("vetta:window:maximize", () => {
			const mainWindow = getMainWindow();
			if (mainWindow?.isMaximized()) {
				mainWindow.unmaximize();
			} else {
				mainWindow?.maximize();
			}
		});

		ipcMain.handle("vetta:window:close", () => {
			getMainWindow()?.close();
		});

		ipcMain.handle("vetta:window:is-maximized", () => {
			return getMainWindow()?.isMaximized() ?? false;
		});

		ipcMain.handle("vetta:window:toggle-always-on-top", () => {
			const mainWindow = getMainWindow();
			if (!mainWindow) return false;
			const next = !mainWindow.isAlwaysOnTop();
			mainWindow.setAlwaysOnTop(next);
			return next;
		});

		ipcMain.handle("vetta:window:is-always-on-top", () => {
			return getMainWindow()?.isAlwaysOnTop() ?? false;
		});

		// 截取窗口内指定区域（DIP 坐标）为 PNG 并经保存对话框落盘。
		// 供「移动UI预览」插件导出渲染图：iframe 内容跨源，渲染端画不出来，
		// 只能由 Chromium 合成器整体截屏。返回保存路径，取消返回 null。
		ipcMain.handle(
			"vetta:window:capture-region",
			async (
				event,
				rect: { x: number; y: number; width: number; height: number },
				defaultFileName: string,
			): Promise<string | null> => {
				const win = getMainWindow();
				if (!win) return null;
				const image = await event.sender.capturePage({
					x: Math.max(0, Math.round(rect.x)),
					y: Math.max(0, Math.round(rect.y)),
					width: Math.max(1, Math.round(rect.width)),
					height: Math.max(1, Math.round(rect.height)),
				});
				const { canceled, filePath } = await dialog.showSaveDialog(win, {
					defaultPath: join(app.getPath("downloads"), defaultFileName),
					filters: [{ name: "PNG", extensions: ["png"] }],
				});
				if (canceled || !filePath) return null;
				await writeFile(filePath, image.toPNG());
				return filePath;
			},
		);

		ipcMain.handle("vetta:tray:set-quit-behavior", async (_event, hideToTray: boolean) => {
			await setHideToTrayOnClose(hideToTray);
		});

		ipcMain.handle("vetta:tray:get-quit-behavior", () => {
			return getHideToTrayOnClose();
		});

		ipcMain.handle("vetta:tray:set-tooltip", (_event, tooltip: string) => {
			getTray()?.setToolTip(tooltip);
		});

		// 注意：channel 名叫 auth 只是历史沿革，实际是通用的「用系统浏览器打开 URL」，
		// 浏览器面板等非云功能也在用，因此留在宿主、不随 cloud 模块裁剪。
		ipcMain.handle("vetta:auth:open-external", async (_event, url: string) => {
			await openExternalUrl(url);
		});

		// 567 Agent API 云端能力（订阅 / 远程模型）：构建期开关。lite 构建下该分支
		// 被常量折叠，整个 cloud chunk 不进产物。
		if (isCloudBuildEnabled()) {
			const { startCloudMain } = await import("./cloud/index.js");
			startCloudMain();
		} else {
			ipcMain.handle("vetta:models:fetch-remote", async () => ({ providers: {} }));
			ipcMain.handle("vetta:subscription:status", async () => ({ isPro: false }));
			ipcMain.handle("vetta:auth:refresh-token", async () => false);
			ipcMain.handle("vetta:settings:get-server-token", () => undefined);
			ipcMain.handle("vetta:settings:set-server-token", () => {});
			ipcMain.handle("vetta:settings:get-server-refresh-token", () => undefined);
			ipcMain.handle("vetta:settings:set-server-refresh-token", () => {});
		}

		applyAppIcon();

		// 默认「对话」项目目录：保证一直存在。
		// 顺带把 in-tree session 目录（<cwd>/.567agent/sessions）也建好，
		// 让默认项目走与批量项目一致的会话布局，避免设备相关的编码路径。
		try {
			await mkdir(join(getAgent567HomePath(), "conversation", ".567agent", "sessions"), { recursive: true });
		} catch (err) {
			mainLog.error("failed to ensure default conversation dir", err);
		}
		// im-gateway 独立 cwd（ADR-0005）：跟桌面「对话」物理分家。先把空目录建好，
		// 这样 sidecar 启动前 desktop 的 Claw tab 也能正常 listSessions（拿到空列表）。
		try {
			await mkdir(join(getAgent567HomePath(), "im-gateway", "conversation", ".567agent", "sessions"), {
				recursive: true,
			});
		} catch (err) {
			mainLog.error("failed to ensure im-gateway conversation dir", err);
		}

		// 托管运行时(ADR-0011):首启从内置 vendor 拷贝 node/python 到 ~/.567agent/runtimes,
		// 再把它们 + 国内镜像源注入全局 process.env。必须早于 getImHost().bootstrap()——
		// 快速应用已经存在的托管运行时路径；vendor seed、系统探测和 shim 修复放到
		// 首帧之后执行，避免这些维护工作阻塞窗口出现。
		const runtimeManager = getRuntimeManager();
		runtimeManager.applyEnv("available");
		if (remoteControlUrl && remotePairingToken) {
			void startDesktopRemoteAccess({
				controlUrl: remoteControlUrl,
				pairingToken: remotePairingToken,
				conversationCwd: join(getAgent567HomePath(), "conversation"),
			}).catch((error: unknown) => {
				mainLog.error("remote access connector failed to start", error);
			});
		}
		const initializeManagedRuntimeAndCli = async (): Promise<void> => {
			try {
				const runtimeStartedAt = Date.now();
				await runtimeManager.initialize();
				runtimeManager.applyEnv();
				mainLog.info("runtime startup initialization complete", { durationMs: Date.now() - runtimeStartedAt });
			} catch (err) {
				mainLog.error("runtime manager init failed", err);
			}

			try {
				let agent567AppPath: string;
				let agent567CliPath: string;
				if (app.isPackaged) {
					agent567AppPath = process.execPath;
					agent567CliPath = packagedCliAppPath;
				} else {
					agent567AppPath = await ensureDevCliShim({
						appRoot,
						electronPath: process.execPath,
						mainEntryPath: devMainEntryPath,
					});
					agent567CliPath = await ensureDevAgent567CliShim({
						appRoot,
						cliAppRoot: join(appRoot, "..", "cli-host"),
					});
				}
				process.env.AGENT567_DESKTOP_EXE = agent567AppPath;
				process.env.AGENT567_CLI_APP_PATH = agent567CliPath;
				await ensureAgent567CommandShim(agent567CliPath);
				await persistAgent567CliPaths({ agent567AppPath, agent567CliAppPath: agent567CliPath });
			} catch (err) {
				mainLog.error("failed to install 567 Agent CLI paths", err);
			}
		};

		if (mainWindow.isDestroyed()) return;
		const actionApprovalBroker = new ActionApprovalBroker(mainWindow.webContents);
		const batchTaskService = initializeDesktopBatchTaskService(getSharedRuntime);
		// 批量项目元数据参与恢复会话的 scenario 判定，需要尽早加载；初始化 Promise
		// 本身不作为 appLifecycle ready 的门闩。
		const batchTaskReadyPromise = batchTaskService.initialize();
		const schedulerService = initializeDesktopSchedulerService(createDesktopSchedulerDependencies(getSharedRuntime));
		const actionSystem = createAppActionSystem(actionApprovalBroker, {
			shouldAutoApprove: (actionId, context) =>
				context.source === "local-server" &&
				actionId === "cross-agent.message.send" &&
				readConfigSync().agentBridgeSendEnabled === true,
		});
		const pluginActionService = new PluginActionService(mainWindow.webContents, actionSystem.catalog);
		const remotePairingService = new DesktopRemotePairingService({
			appRoot,
			isPackaged: app.isPackaged,
			devServerUrl: process.env.AGENT567_DESKTOP_DEV_URL,
			conversationCwd: join(getAgent567HomePath(), "conversation"),
			defaultRelayBaseUrl:
				process.env.AGENT567_REMOTE_RELAY_BASE_URL || "https://567-agent-relay.907746241.workers.dev",
		});

		let schedulerIpcReady = false;
		const bindMainWindowIpc = (window: BrowserWindow): void => {
			if (ipcTeardown) teardownAllIpc(ipcTeardown);
			if (teardownBatchTasksIpc) {
				teardownBatchTasksIpc();
				teardownBatchTasksIpc = undefined;
			}
			if (teardownSchedulerIpc) {
				teardownSchedulerIpc();
				teardownSchedulerIpc = undefined;
			}
			actionApprovalBroker.setWebContents(window.webContents);
			pluginActionService.setWebContents(window.webContents);
			ipcTeardown = registerAllIpc(window.webContents, {
				actionApprovalBroker,
				pluginActionService,
				actionSystem,
				remotePairingService,
			});
			teardownBatchTasksIpc = registerBatchTasksIpc(window.webContents, batchTaskService, batchTaskReadyPromise);
			if (schedulerIpcReady) teardownSchedulerIpc = registerSchedulerIpc(window.webContents, schedulerService);
		};
		setMainWindowRecreatedHandler((window) => {
			mainWindow = window;
			attachMainWindowLifecycle(window);
			bindMainWindowIpc(window);
		});
		bindMainWindowIpc(mainWindow);
		// 知识库手动操作 IPC 只做桥接，先注册以保证 renderer 不会遇到缺失 handler；
		// 后台 poller 等真实内容绘制后再启动。
		registerKnowledgeIpc();
		let startupMigrationAttempt: Promise<boolean> | undefined;
		const attemptStartupMigrations = (): Promise<boolean> => {
			startupMigrationAttempt ??= runStartupMigrations({
				appVersion: getAppVersion(),
				logger: mainLog,
				onProgress: (progress) => appLifecycle.updateBootProgress(progress, mainWindow.webContents),
			})
				.then(() => {
					appLifecycle.markReady();
					return true;
				})
				.catch(() => false)
				.finally(() => {
					startupMigrationAttempt = undefined;
				});
			return startupMigrationAttempt;
		};
		ipcMain.handle(APP_LIFECYCLE_RETRY_BOOT_MIGRATIONS_CHANNEL, () => attemptStartupMigrations());
		await attemptStartupMigrations();
		pluginPackageOpenService?.markReady();
		designShareOpenReady = true;
		flushPendingDesignSharePaths();
		void remotePairingService.restore();
		if (!app.isPackaged) {
			void startConfiguredPluginDevWatches(appRoot)
				.then(({ ready, failures }) => {
					if (ready.length > 0) {
						mainLog.info("plugin development sessions ready", {
							plugins: ready.map((project) => project.id),
						});
					}
					if (failures.length > 0) {
						mainLog.error("some configured plugin development sessions failed", {
							failures: failures.map(({ project, error }) => ({
								pluginId: project.id,
								projectDir: project.projectDir,
								error: error.message,
							})),
						});
					}
				})
				.catch((error: unknown) => {
					mainLog.error("failed to start configured plugin development sessions", error);
				});
		}

		app.on("activate", () => {
			showMainWindow();
		});

		// 本地 RPC 与 scheduler 可能在窗口内容完成前收到外部请求，保持尽早启动；
		// 它们位于 markReady 之后，不再构成 renderer 的全局门闩。
		void startDesktopLocalRpcServer(
			{
				actions: createActionRpcRuntime(actionSystem.runtime),
				debug: app.isPackaged
					? undefined
					: createDebugRpcRuntime(createAppDebugRuntime({ rendererCdp, requestQuit: () => app.quit() })),
			},
			{
				endpointFilePath: getLocalRpcServerEndpointFilePath(),
			},
		)
			.then((server) => {
				localRpcServer = server;
				mainLog.info("local RPC server ready", {
					transport: server.endpoint.transport,
					url: server.endpoint.url,
					debugEnabled: !app.isPackaged,
				});
			})
			.catch((err: unknown) => {
				mainLog.error("failed to start local RPC server", err);
			});

		if (teardownSchedulerIpc) {
			teardownSchedulerIpc();
			teardownSchedulerIpc = undefined;
		}
		void initScheduler().then(() => {
			schedulerIpcReady = true;
			const win = getMainWindow();
			if (win) {
				teardownSchedulerIpc = registerSchedulerIpc(win.webContents, schedulerService);
			}
		});

		// 托盘属于桌面应用生命周期入口，需要及时可用，但创建不再位于 ready 之前。
		createTray();

		void rendererContentPaintPromise
			.then((contentPaintResult) => {
				if (mainWindow.isDestroyed()) return;
				mainLog.info("renderer content frame visible", {
					durationMs: Date.now() - rendererBootStartedAt,
					result: contentPaintResult,
				});

				// App Monitor 是纯旁路能力：迁移和历史统计读取不得阻塞 renderer 或业务 IPC。
				void ensureAppMonitorInitialized().catch((error: unknown) => {
					mainLog.warn("app monitor background initialization failed", error);
				});

				const deferredStartupTimer = setTimeout(() => {
					void Promise.all([initializeManagedRuntimeAndCli(), initializeSandbox()]).catch((error: unknown) => {
						mainLog.error("deferred startup initialization failed", error);
					});
				}, 500);
				deferredStartupTimer.unref?.();

				// 快捷面板：预创建隐藏窗口（按需 show/hide，不每次重建），随后据配置启停双击功能键监听。
				// registerAllIpc 已注册快捷面板 IPC（含 RELOAD_HOTKEY），这里仅补窗口与初次触发器同步。
				createQuickPanelWindow();
				void syncQuickPanelTrigger().catch((err) => {
					mainLog.error("failed to sync quick panel trigger", err);
				});
				// Appshot：据配置启停「双键同按」手势监听（与快捷面板共享 uiohook 单例）。
				void syncAppshotGesture().catch((err) => {
					mainLog.error("failed to sync appshot gesture", err);
				});

				// 启动 Updater：绑定主窗口并在打包环境后台检查一次
				updaterService.setMainWindow(mainWindow);
				void recordUpdaterVersion().catch((error) =>
					console.warn("[updater] version history was not saved", error),
				);
				void updaterService.onAppReady();
				void runUpgradeE2e();

				void reloadKnowledgePoller().catch((err) => {
					mainLog.error("failed to start knowledge poller:", err);
				});

				// Bootstrap IM bridge subsystem (im-gateway sidecar). Errors during
				// bootstrap are non-fatal — IM is an opt-in feature and the rest of
				// the desktop-app must keep working.
				void getImHost()
					.bootstrap()
					.catch((err: unknown) => {
						mainLog.error("im-host bootstrap failed", err);
					});
			})
			.catch((error: unknown) => {
				mainLog.error("post-renderer startup failed", error);
			});
	});
}

app.on("window-all-closed", () => {
	if (isCliMode) return;
	if (process.platform !== "darwin") {
		app.quit();
	}
});

function desktopSignalingTarget(controlUrl: string | undefined): string | undefined {
	if (!controlUrl) return undefined;
	return controlUrl.replace(/\/v1\/relay\/([A-Za-z0-9_-]{24,128})\/desktop$/, "/v1/desktop/$1/host");
}

// Critical: ensure IM sidecar is killed before the main process exits.
// 先发起 Knowledge 中止，再等待本地 RPC 关闭。进行中的 `knowledge.manage`
// Action 会因 Session abort 自然结束，避免 server.close() 等待活动请求而与
// Knowledge shutdown 形成环形等待。
// 清理实现注册到 quit-cleanup 模块，更新安装路径会在把控制权交给 Squirrel.Mac
// 之前先调用它——原因见该模块的注释。
setQuitCleanup(async () => {
	mainLog.info("quit cleanup started");
	// Release managed Node processes before awaiting remote shutdown; a slow
	// connection must not leave them holding the runtime through a repair restart.
	stopAllPluginDevWatches();
	stopAllPluginSpawns();
	disposeAllTerminals();
	disposeAskpassChannel();
	disposeSshPortForwards();
	await stopDesktopRemoteAccess();
	await stopDesktopRemoteDesktopHost();
	beginSharedRuntimeShutdown();
	const knowledgeShutdown = shutdownKnowledgePoller();
	if (teardownSchedulerIpc) {
		teardownSchedulerIpc();
		teardownSchedulerIpc = undefined;
	}
	if (teardownBatchTasksIpc) {
		teardownBatchTasksIpc();
		teardownBatchTasksIpc = undefined;
	}

	// 退出前注销全部全局键盘监听消费者（快捷面板双击 + appshot 双键同按）。
	// 必须等它完成：uiohook worker 要自己跑完 uIOhook.stop()，否则进程退出时
	// uiohook-napi 的 env cleanup hook 会 SIGTRAP（macOS「意外退出」弹窗）。
	const uiohookShutdown = stopAllUiohookConsumers();

	const consumerShutdownResults = await Promise.allSettled([
		shutdownScheduler(),
		shutdownBatchTaskExecutor(),
		shutdownBrowserAutomationService(),
		stopAllOpenMarketplaceMcpRuntimes(),
		knowledgeShutdown,
		uiohookShutdown,
	]);
	for (const result of consumerShutdownResults) {
		if (result.status === "rejected") {
			mainLog.error("agent consumer shutdown failed", result.reason);
		}
	}

	const host = getImHost();
	if (host.getStatus().sidecarPid) {
		try {
			await host.shutdownForQuit();
		} catch (err) {
			mainLog.error("im-host shutdown failed", err);
		}
	}
	// 退出前统一释放共享 RuntimeHost 持有的所有 session 文件锁，
	// 避免 .lock 残留，下次启动还要靠 stale-detection 才能回收。
	if (localRpcServer) {
		try {
			await localRpcServer.close();
		} catch (err) {
			mainLog.error("local RPC server shutdown failed", err);
		}
		localRpcServer = undefined;
	}
	try {
		await disposeSharedRuntime();
	} catch (err) {
		mainLog.error("disposeSharedRuntime failed", err);
	}
	try {
		await ensureAppMonitorInitialized();
		await shutdownAppMonitor();
	} catch (err) {
		mainLog.warn("app monitor shutdown failed", err);
	}
	await shutdownMainTelemetry();
	mainLog.info("quit cleanup finished");
});

app.once("will-quit", () => updaterService.dispose());

// `before-quit` runs before window destruction, giving us a hook to wait on
// graceful child shutdown.
//
// 清理已由更新安装路径跑过时必须直通：那条路径需要标准的 Electron 退出流程，
// 硬 exit 会抢在 Squirrel.Mac 拉起 ShipIt 之前打死进程（见 quit-cleanup.ts）。
app.on("before-quit", async (event) => {
	if (isCliMode) return;
	if (isQuitCleanupStarted()) return;
	(app as typeof app & { isQuitting?: boolean }).isQuitting = true;
	event.preventDefault();
	try {
		await runQuitCleanup();
	} catch (err) {
		mainLog.error("quit cleanup failed", err);
	} finally {
		app.exit(0);
	}
});
