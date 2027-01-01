import { AppBootLoadingView } from "@vetta-org/theme-ui/app-boot";
import { createRoot } from "react-dom/client";
import { useEffect, useState, type JSX } from "react";
import type { AppBootProgress } from "../shared/app-lifecycle-ipc";
import { installHairlineVariable } from "./shared/lib/hairline";
import { applyPlatformAttribute } from "./shared/lib/platform";
import { applyInitialTheme } from "./shared/theme/apply";
import { applyStoredCursorStyle } from "./shared/theme/cursor";
import { applyStoredSidebarStyle } from "./shared/theme/sidebar-style";
import { captureReactError, initializeRendererErrorMonitoring } from "./telemetry/error-monitoring";
import { initializeViteHmrDiagnostics } from "./telemetry/vite-hmr-diagnostics";
import "./shared/host-api";
import "./styles.css";

initializeViteHmrDiagnostics();
if (!window.agent567.window.isSessionViewer) initializeRendererErrorMonitoring("main");

// 在首个 React 节点挂载前同步恢复持久化主题与光标，保证窗口首次可见时已使用实际设计令牌。
applyPlatformAttribute();
applyInitialTheme();
applyStoredCursorStyle();
applyStoredSidebarStyle();
installHairlineVariable();

const rootElement = document.getElementById("root");
if (!rootElement) {
	throw new Error("Missing root element");
}

const root = createRoot(rootElement, {
	onCaughtError: captureReactError,
	onRecoverableError: captureReactError,
});
const appReadyPromise = window.agent567.appLifecycle.whenReady();

function BootLoadingScreen(): JSX.Element {
	const [progress, setProgress] = useState<AppBootProgress>({ phase: "idle", current: 0, total: 0 });

	useEffect(() => {
		const dispose = window.agent567.appLifecycle.onBootProgress(setProgress);
		void window.agent567.appLifecycle
			.getBootProgress()
			.then(setProgress)
			.catch(() => {});
		return dispose;
	}, []);

	return (
		<AppBootLoadingView
			progress={progress}
			onRetry={() => {
				if (window.agent567.window.isSessionViewer) window.location.reload();
				else void window.agent567.appLifecycle.retryBootMigrations();
			}}
		/>
	);
}

root.render(<BootLoadingScreen />);

// 两帧后再通知主进程显示窗口，确保主题变量与 theme-ui 启动骨架已经完成绘制。
const bootPaintedPromise = new Promise<void>((resolve) => {
	requestAnimationFrame(() => {
		requestAnimationFrame(() => {
			if (!window.agent567.window.isSessionViewer) window.agent567.appLifecycle.reportRendererBootPainted();
			resolve();
		});
	});
});
const renderAppPromise = import("./renderApp");

void Promise.all([appReadyPromise, bootPaintedPromise, renderAppPromise])
	.then(([, , { renderApp }]) => {
		renderApp(root);
	})
	.catch((error: unknown) => {
		console.error("Failed to initialize renderer", error);
	});
