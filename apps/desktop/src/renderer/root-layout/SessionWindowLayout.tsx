import { useAppInit } from "@domains/conversation/hooks/useAppInit";
import { useSessionManager } from "@domains/conversation/hooks/useSessionManager";
import { FilePreviewDialog } from "@domains/file-preview/components/FilePreviewDialog";
import { Button } from "@shared/components/ui/button";
import { ConfirmDialog } from "@shared/components/ui/confirm-dialog";
import { Toaster } from "@shared/components/ui/Toaster";
import { TooltipProvider } from "@shared/components/ui/tooltip";
import { useModelCatalogSync } from "@shared/hooks/useModelCatalogSync";
import { useRunningSessionsSync } from "@shared/hooks/useRunningSessionsSync";
import { activityPanelOpenAtom, fileEditorHasUnsavedChangesAtom, pageHeaderTitleAtom } from "@shared/store/atoms";
import { Outlet, useMatches, useNavigate } from "@tanstack/react-router";
import { RouteContentLoadingView } from "@vetta-org/theme-ui/app";
import { useAtom, useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/** One renderer and session manager per window. Global approvals and plugin requests stay in the main window. */
export function SessionWindowLayout(): JSX.Element {
	const { t } = useTranslation("chat");

	useAppInit();
	useRunningSessionsSync();
	useModelCatalogSync();
	const { openSession } = useSessionManager();
	const [state, setState] = useState<"loading" | "ready" | "error">("loading");
	const [panel, setPanel] = useAtom(activityPanelOpenAtom);
	const title = useAtomValue(pageHeaderTitleAtom);
	const dirty = useAtomValue(fileEditorHasUnsavedChangesAtom);
	const started = useRef(false);
	useEffect(() => {
		if (started.current) return;
		started.current = true;
		void window.agent567.window
			.sessionTarget()
			.then(async ({ cwd, sessionPath, mode }) => {
				if (mode !== "interactive") throw new Error("Invalid session window");
				setState("ready");
				await openSession(cwd, sessionPath);
			})
			.catch(() => setState("error"));
	}, [openSession]);
	useEffect(() => {
		document.title = title ? `${title} · 567 Agent` : "567 Agent";
	}, [title]);
	useEffect(() => {
		if (!dirty) return;
		const preventClose = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", preventClose);
		return () => window.removeEventListener("beforeunload", preventClose);
	}, [dirty]);
	return (
		<TooltipProvider>
			<main className="flex h-screen min-w-0 flex-col overflow-hidden bg-background text-foreground">
				<header className="flex h-10 shrink-0 items-center gap-2 border-b border-border/50 px-3">
					<span className="min-w-0 flex-1 truncate text-[13px] font-medium">
						{title ?? t("workbenchLayout.chat")}
					</span>
					<Button size="sm" variant="ghost" aria-pressed={panel} onClick={() => setPanel(!panel)}>
						<span className="icon-[solar--sidebar-minimalistic-linear] size-4" />
						{t("workbenchLabel")}
					</Button>
				</header>
				{state === "error" && (
					<div role="alert" className="p-4 text-[13px] text-destructive">
						{t("workbenchLayout.openFailed")}
					</div>
				)}
				{state === "loading" && <RouteContentLoadingView />}
				{state === "ready" && (
					<div className="flex min-h-0 flex-1">
						<Outlet />
					</div>
				)}
			</main>
			<FilePreviewDialog />
			<ConfirmDialog />
			<Toaster />
		</TooltipProvider>
	);
}

/** No runtime, drafts, model sync, plugins, or workspace initialization in a history window. */
export function SessionViewerWindow(): JSX.Element {
	const { t } = useTranslation("chat");
	const navigate = useNavigate();
	const route = useMatches().at(-1);
	const [path, setPath] = useState<string>();
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		let disposed = false;
		let signedOut = false;
		const unsubscribe = window.agent567.api567.onStatusChanged(({ isLoggedIn }) => {
			if (isLoggedIn) return;
			signedOut = true;
			setPath(undefined);
			setFailed(true);
		});
		void Promise.all([window.agent567.api567.getStatus(), window.agent567.window.sessionTarget()])
			.then(async ([status, target]) => {
				if (disposed || signedOut) return;
				if (!status.isLoggedIn || target.mode !== "viewer") throw new Error("Session unavailable");
				const encoded = encodeURIComponent(target.sessionPath);
				await navigate({ to: "/viewer/$path", params: { path: encoded }, replace: true });
				if (!disposed && !signedOut) setPath(encoded);
			})
			.catch(() => {
				if (!disposed) setFailed(true);
			});
		return () => {
			disposed = true;
			unsubscribe();
		};
	}, [navigate]);
	const onTarget = route?.pathname.startsWith("/viewer/") && (route.params as { path?: string }).path === path;
	return (
		<TooltipProvider>
			<main className="flex h-screen min-w-0 flex-col overflow-hidden bg-background text-foreground">
				<header className="flex h-10 shrink-0 items-center border-b border-border/50 px-3 text-[13px] font-medium">
					{t("sessionViewer.badge.readOnly")}
				</header>
				{failed || (path && !onTarget) ? (
					<div role="alert" className="p-4 text-[13px] text-destructive">
						{t("workbenchLayout.openFailed")}
					</div>
				) : path ? (
					<div className="flex min-h-0 flex-1">
						<Outlet />
					</div>
				) : (
					<RouteContentLoadingView />
				)}
			</main>
			<Toaster />
		</TooltipProvider>
	);
}
