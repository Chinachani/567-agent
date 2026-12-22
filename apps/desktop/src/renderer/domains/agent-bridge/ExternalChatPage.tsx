import { externalSessionRoute, rememberExternalSession, useExternalProject, type ExternalSession } from "@shared/agent-bridge/external-project";
import { Button } from "@shared/components/ui/button";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { pageHeaderTitleAtom } from "@shared/store/atoms";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useSetAtom, useStore } from "jotai";
import { ArrowUp, GitFork, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText, isWriterConflict } from "./delivery-state";
import { ExternalAgentPermissionSetting } from "./ExternalAgentPermissionSetting";
import { ExternalModelPicker, modelLabel } from "./ExternalModelPicker";
import { HistoryMessage } from "./SessionHistory";
import { UsageDetails } from "./UsageDetails";
import { ExternalReasoningPicker } from "./ExternalReasoningPicker";
import { groupHistoryMessages } from "./chat-messages";
import { useExternalChat } from "./useExternalChat";

export function ExternalChatPage() {
	const { cwd, targetId } = useParams({ from: "/external/$cwd/$targetId" });
	const project = decodeURIComponent(cwd);
	const catalog = useExternalProject(project, true);
	const target = catalog.sessions.find((row) => row.targetId === targetId);
	const { t } = useTranslation("project");
	if (target) return <ExternalChat key={targetId} target={target} refreshCatalog={catalog.refresh} />;
	const loading = catalog.loading || (!catalog.fetchedAt && !catalog.failed);
	return (
		<div className="m-auto flex flex-col items-center gap-3 p-6 text-sm text-muted-foreground">
			<p role="status">{t(loading ? "bridge.loading" : "bridge.missingChat")}</p>
			{!loading && (
				<Button variant="outline" onClick={() => void (catalog.next.length ? catalog.more() : catalog.refresh())}>
					{t(catalog.next.length ? "bridge.more" : "bridge.retry")}
				</Button>
			)}
		</div>
	);
}

export function ExternalChat({ target, refreshCatalog }: { target: ExternalSession; refreshCatalog: () => Promise<void> }) {
	const { scope, session, clientName } = target;
	const model = useExternalChat(target);
	const { history, delivery, messages, permission } = model;
	const { t } = useTranslation("project");
	const navigate = useNavigate();
	const store = useStore();
	const setTitle = useSetAtom(pageHeaderTitleAtom);
	const title = `${clientName} · ${session.title || session.displayId}`;
	const [forking, setForking] = useState(false);
	const [forkError, setForkError] = useState<string>();
	const mounted = useRef(false);
	const scroll = useRef<HTMLDivElement>(null);
	const follow = useRef(true);
	const conflict = isWriterConflict(delivery);
	const latestModel = history?.model ? history : session;
	const recordedModel = modelLabel(latestModel.model, latestModel.modelProvider);
	const currentModel = model.active || model.sentHere ? delivery?.model ?? recordedModel : recordedModel ?? delivery?.model;
	const canCheck = model.needsCheck && (scope.client === "opencode" || scope.client === "antigravity");
	const historyBlocks = groupHistoryMessages(messages);
	useEffect(() => {
		mounted.current = true;
		setTitle(title);
		return () => {
			mounted.current = false;
			setTitle(null);
		};
	}, [setTitle, title]);

	useLayoutEffect(() => {
		const viewport = scroll.current;
		if (!viewport) return;
		const stick = () => {
			if (follow.current) viewport.scrollTop = viewport.scrollHeight;
		};
		stick();
		if (typeof ResizeObserver === "undefined" || !viewport.firstElementChild) return;
		const observer = new ResizeObserver(stick);
		observer.observe(viewport.firstElementChild);
		return () => observer.disconnect();
	}, []);

	async function fork() {
		if (forking) return;
		setForking(true);
		setForkError(undefined);
		try {
			await waitForCommittedPaint();
			if (!mounted.current) return;
			const branch = await window.agent567.agentBridge.fork(scope, session.selectionId);
			if (!branch.targetId) throw new Error(t("bridge.missingChat"));
			if (!mounted.current) return;
			rememberExternalSession(store, { scope, clientName, session: branch, targetId: branch.targetId });
			await navigate(externalSessionRoute(scope.project, branch.targetId));
		} catch (failure) {
			setForkError(errorText(failure));
		} finally {
			setForking(false);
		}
	}

	return (
		<section aria-label={title} className="flex size-full min-h-0 min-w-0 flex-col bg-background">
			<div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-5 py-2 text-xs text-muted-foreground">
				<div className="min-w-0 flex-1">
					<ExternalModelPicker scope={scope} session={session} current={currentModel} value={model.selectedModel} onChange={model.selectModel} busy={model.busy || forking} />
				</div>
				{!model.readOnly && <ExternalReasoningPicker key={model.effectiveModel ?? ""} scope={scope} session={session}
					model={model.effectiveModel} value={model.reasoningEffort} onChange={model.selectReasoning} busy={model.busy || forking} />}
				{model.readOnly && <span>{t("bridge.readOnly")}</span>}
				{scope.client === "codex" && !model.readOnly && (
					<Button size="xs" variant="ghost" disabled={forking || model.busy} onClick={() => void fork()}>
						<GitFork aria-hidden="true" />
						{t(forking ? "bridge.forking" : "bridge.fork")}
					</Button>
				)}
				<Button size="icon-xs" variant="ghost" aria-label={t("bridge.refreshChat")}
					disabled={forking || model.loading || model.sending || model.checking}
					onClick={() => {
						if (model.error || forkError) {
							setForkError(undefined);
							void refreshCatalog().then(() => {
								if (mounted.current) model.reload();
							});
						} else model.reload();
					}}>
					<RefreshCw aria-hidden="true" />
				</Button>
			</div>
			<div role="region" aria-label={t("bridge.history")} tabIndex={0} ref={scroll}
				onScroll={(event) => {
					const node = event.currentTarget;
					follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
				}}
				className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
				<div className="mx-auto max-w-3xl space-y-4 px-5 py-4 text-sm">
					{(history?.truncated || model.turn?.truncated) && <p className="text-xs text-muted-foreground">{t("bridge.historyTruncated")}</p>}
					{history?.usageSummary?.own.usage && (
						<details className="text-xs text-muted-foreground">
							<summary className="cursor-pointer">{t("bridge.usage.sessionTitle")}</summary>
							<UsageDetails client={scope.client} usage={history.usageSummary.own.usage} />
							{!history.usageSummary.own.complete && t("bridge.usage.coveragePartial", { count: history.usageSummary.own.turnsWithUsage })}
						</details>
					)}
					{model.loading && <p role="status">{t("bridge.loadingHistory")}</p>}
					{!messages.length && !model.loading && !model.error && !delivery && <p className="text-muted-foreground">{t("bridge.historyEmpty")}</p>}
					{historyBlocks.map((block, index) =>
						block.kind === "work" ? (
							<details
								key={`work:${index}`}
								open={model.active && index === historyBlocks.length - 1 ? true : undefined}
								className="rounded-lg border border-border/70 bg-muted/10 px-3 py-2"
							>
								<summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring">
									<span aria-hidden="true" className="icon-[solar--alt-arrow-right-linear] size-3.5 shrink-0" />
									<span>{t("bridge.workProcessSummary", {
										tools: block.messages.filter((message) => message.role === "tool").length,
										thinking: block.messages.filter((message) => message.role === "thinking").length,
									})}</span>
									<span className={block.status === "failed" ? "text-destructive" : "text-muted-foreground"}>
										{t(`bridge.status.${block.status === "running" ? "running" : block.status}`)}
									</span>
								</summary>
								<div className="mt-2 space-y-3 border-t border-border/60 pt-2">
									{block.messages.map((message, position) => (
										<HistoryMessage
											key={`${message.callId ?? message.role}:${position}`}
											message={message}
											chat={scope}
											streaming={model.active && index === historyBlocks.length - 1 && position === block.messages.length - 1}
											inlineAuxiliary
										/>
										))}
								</div>
							</details>
						) : (
							<HistoryMessage
								key={`message:${index}`}
								message={block.message}
								chat={scope}
								streaming={model.active && index === historyBlocks.length - 1}
							/>
						),
					)}
					{delivery && delivery.status !== "completed" && (
						<p className="text-xs text-muted-foreground" role="status">
							{delivery.codexTurnInProgress ? t("bridge.codexTurnInProgress") : t(`bridge.status.${delivery.status}`)}
						</p>
					)}
					{delivery?.usage && !messages.some((message) => message.usage === delivery.usage) && (
						<details className="text-xs text-muted-foreground">
							<summary className="cursor-pointer">{t("bridge.usage.title")}</summary>
							<UsageDetails client={scope.client} usage={delivery.usage} />
						</details>
					)}
				</div>
			</div>
			<div className="mx-auto max-h-[50%] w-full max-w-3xl space-y-2 overflow-y-auto px-5 pb-4 pt-2 text-sm">
				{(model.error || forkError) && <p role="alert" className="break-words text-destructive">{model.error || forkError}</p>}
				{conflict ? <p role="alert">{t("bridge.writerConflict")} {t("bridge.writerConflictHelp")}</p> :
					delivery?.errorMessage && <p role="alert" className="break-words text-destructive">{delivery.errorMessage}</p>}
				{model.readOnly ? (
					<p className="text-muted-foreground">{t(session.historyOnly ? "bridge.archiveHelp" : "bridge.desktopSessionReadOnly")}</p>
				) : (
					<>
						{model.needsCheck && (
							<div className="space-y-2">
								<p>{t(delivery?.codexTurnId ? "bridge.codexCheckHelp" : "bridge.unconfirmedHelp")}</p>
								{canCheck && <Button size="sm" variant="outline" disabled={model.busy} onClick={() => void model.checkAcp()}>
									{t(model.checking ? "bridge.acpCheck.checking" : "bridge.acpCheck.action")}
								</Button>}
								<label className="flex items-center gap-2">
									<input type="checkbox" checked={model.checked} onChange={(event) => model.setChecked(event.target.checked)} />
									{t("bridge.checked")}
								</label>
							</div>
						)}
						{permission.enabled !== true && <ExternalAgentPermissionSetting permission={permission} setting="send" />}
						<form className="flex items-end gap-2 rounded-2xl border border-input bg-card p-2 shadow-sm focus-within:border-ring"
							onSubmit={(event) => {
								event.preventDefault();
								if (!model.canSend) return;
								follow.current = true;
								void model.send();
							}}>
							<textarea className="max-h-36 min-h-10 min-w-0 flex-1 resize-none bg-transparent p-2 outline-none"
								rows={2} aria-label={t("bridge.message")} placeholder={t("bridge.message")}
								value={model.draft} maxLength={64 * 1024} disabled={model.sending || model.active}
								onChange={(event) => model.edit(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !event.repeat) {
										event.preventDefault();
										event.currentTarget.form?.requestSubmit();
									}
								}} />
							<Button type="submit" size="icon" className="rounded-full" aria-label={t("bridge.sendChat")} disabled={!model.canSend}>
								<ArrowUp aria-hidden="true" />
							</Button>
						</form>
					</>
				)}
			</div>
		</section>
	);
}
