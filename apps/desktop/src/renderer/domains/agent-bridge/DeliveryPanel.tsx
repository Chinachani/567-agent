import { Button } from "@shared/components/ui/button";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import type { AgentSessionHistory } from "@567agent/agent-bridge";
import type { DesktopAgentDelivery, DesktopAgentScope, DesktopAgentSession } from "../../../shared/agent-bridge-ipc";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalAgentPermissionSetting } from "./ExternalAgentPermissionSetting";
import { SessionHistory } from "./SessionHistory";
import { UsageDetails } from "./UsageDetails";
import type { ExternalAgentPermission } from "./useExternalAgentPermission";

export function errorText(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.replace(/^Error invoking remote method 'agent567:agent-bridge:[^']+': (?:Error: )?/u, "");
}

function isActive(delivery: DesktopAgentDelivery | null | undefined) {
	return (
		delivery?.status === "starting" ||
		delivery?.status === "queued" ||
		delivery?.status === "running" ||
		delivery?.status === "waiting_user" ||
		delivery?.status === "waiting_external"
	);
}

function isWriterConflict(delivery: DesktopAgentDelivery | null | undefined) {
	return (
		delivery?.errorCode === "session_writer_conflict" ||
		/ already has an active writer|thread is already open in another client/iu.test(delivery?.errorMessage ?? "")
	);
}

export function DeliverySummary({
	delivery,
	showSession = false,
	showUnreportedUsage = false,
}: {
	delivery: DesktopAgentDelivery;
	showSession?: boolean;
	showUnreportedUsage?: boolean;
}) {
	const { t } = useTranslation("project");
	return (
		<div className="min-w-0 space-y-2 rounded-lg border border-border bg-background p-3">
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<p role="status" className="text-sm font-semibold">
					{t(`bridge.status.${delivery.status}`)}
				</p>
				<time dateTime={new Date(delivery.updatedAt).toISOString()} className="text-xs text-muted-foreground">
					{new Date(delivery.updatedAt).toLocaleString()}
				</time>
			</div>
			{showSession && delivery.sessionId ? (
				<p className="break-all text-xs text-muted-foreground">{delivery.sessionId}</p>
			) : null}
			<p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm text-muted-foreground">{delivery.prompt}</p>
			{delivery.codexTurnId && (isActive(delivery) || delivery.status === "unconfirmed") ? (
				<p className="text-xs text-muted-foreground">
					{t(delivery.codexTurnInProgress ? "bridge.codexTurnInProgress" : "bridge.codexAccepted")}
				</p>
			) : null}
			{isActive(delivery) && delivery.toolName ? (
				<p className="break-all text-xs text-muted-foreground">{t("bridge.tool", { tool: delivery.toolName })}</p>
			) : null}
			{delivery.text ? (
				<div
					role="region"
					aria-label={t("bridge.deliveryReply")}
					tabIndex={0}
					className="max-h-[min(50vh,36rem)] overflow-y-auto overscroll-contain whitespace-pre-wrap [overflow-wrap:anywhere] border-t border-border pt-2 text-sm leading-relaxed focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
				>
					{delivery.text}
				</div>
			) : null}
			{delivery.usage ? (
				<details className="border-t border-border pt-2">
					<summary className="cursor-pointer rounded-sm text-xs text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring">
						{t("bridge.usage.title")}
					</summary>
					<UsageDetails usage={delivery.usage} />
				</details>
			) : showUnreportedUsage && delivery.status === "completed" ? (
				<p className="text-xs text-muted-foreground">{t("bridge.usage.unavailable")}</p>
			) : null}
			{isWriterConflict(delivery) ? (
				<div role="alert" className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/15 p-3 text-sm">
					<p className="font-medium text-foreground">{t("bridge.writerConflict")}</p>
					<p className="break-words text-muted-foreground">{t("bridge.writerConflictHelp")}</p>
				</div>
			) : delivery.errorMessage ? (
				<p role="alert" className="[overflow-wrap:anywhere] text-xs text-destructive">
					{delivery.errorMessage}
				</p>
			) : null}
			{delivery.status === "unconfirmed" && !delivery.codexTurnInProgress ? (
				<p className="text-sm text-muted-foreground">
					{t(delivery.codexTurnId ? "bridge.codexCheckHelp" : "bridge.unconfirmedHelp")}
				</p>
			) : null}
			{delivery.acpDeliveryChecks?.length ? (
				<details open className="border-t border-border pt-2 text-xs text-muted-foreground">
					<summary className="cursor-pointer rounded-sm focus-visible:ring-1 focus-visible:ring-ring">
						{t("bridge.acpCheck.log")}
					</summary>
					<ul className="mt-2 space-y-1">
					{delivery.acpDeliveryChecks.slice().reverse().map((check, index) => (
							<li key={`${check.checkedAt}-${index}`} className="flex flex-wrap gap-x-2">
								<time dateTime={new Date(check.checkedAt).toISOString()}>
									{new Date(check.checkedAt).toLocaleString()}
								</time>
								<span>
									{check.outcome === "read"
										? t(check.truncated ? "bridge.acpCheck.readTruncated" : "bridge.acpCheck.read", {
										messageCount: check.messageCount,
											})
										: t(`bridge.acpCheck.${check.outcome}`)}
								</span>
							</li>
						))}
					</ul>
				</details>
			) : null}
		</div>
	);
}

export function DeliveryPanel({
	scope,
	selection,
	permission,
	savedSelectionId,
	forkedFrom,
	onSavedChange,
	onFork,
}: {
	scope: DesktopAgentScope;
	selection: DesktopAgentSession;
	permission: ExternalAgentPermission;
	savedSelectionId?: string | null;
	forkedFrom?: string;
	onSavedChange?: () => void;
	onFork?: (selection: DesktopAgentSession) => void;
}) {
	const { t } = useTranslation("project");
	const api = window.agent567.agentBridge;
	const [delivery, setDelivery] = useState<DesktopAgentDelivery | null>();
	const [generation, setGeneration] = useState(0);
	const [checked, setChecked] = useState(false);
	const [draft, setDraft] = useState("");
	const [sending, setSending] = useState(false);
	const [forking, setForking] = useState(false);
	const [saving, setSaving] = useState(false);
	const [checking, setChecking] = useState(false);
	const [checkingAcp, setCheckingAcp] = useState(false);
	const [history, setHistory] = useState<AgentSessionHistory>();
	const [historyLoading, setHistoryLoading] = useState(false);
	const [error, setError] = useState<string>();
	const pending = useRef<string | undefined>(undefined);
	const localCodex = scope.client === "codex" && scope.hostId === null;
	const busy = sending || isActive(delivery) || delivery?.codexTurnInProgress === true;
	const needsCheck = delivery?.status === "unconfirmed" && !delivery.codexTurnInProgress;
	const canCheckAcp = needsCheck && !selection.readOnly && (scope.client === "opencode" || scope.client === "antigravity");
	const writerConflict = isWriterConflict(delivery);
	const canFork = scope.client === "codex" && ((localCodex && !forkedFrom) || writerConflict);
	const accessLabel = selection.readOnly || permission.enabled === false ? "readOnly" : permission.enabled ? "sendEnabled" : permission.error ? "sendPermissionUnavailable" : "sendPermissionPending";
	const forkButton = canFork ? (
		<Button variant="outline" size="sm" disabled={forking} onClick={() => void forkSession()}>
			{forking ? t("bridge.forking") : t("bridge.fork")}
		</Button>
	) : null;
	function canSubmit() {
		return (
			!selection.readOnly &&
			permission.enabled === true &&
			!permission.saving &&
			!busy &&
			!checking &&
			!checkingAcp &&
			!pending.current &&
			delivery !== undefined &&
			Boolean(draft.trim()) &&
			(!needsCheck || checked)
		);
	}

	useEffect(() => {
		if (selection.readOnly) return;
		let current = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		async function read() {
			try {
				const requestId = pending.current;
				const value = await api.status(scope, selection.selectionId, requestId);
				const missing = Boolean(requestId && value?.requestId !== requestId);
				const latest = missing ? await api.status(scope, selection.selectionId) : value;
				if (!current) return;
				setDelivery(latest);
				setError(missing ? t("bridge.deliveryMissing") : undefined);
				if (requestId && (missing || !isActive(value))) {
					if (!missing && (value?.status === "completed" || value?.status === "unconfirmed")) {
						setDraft("");
						setChecked(false);
					}
					pending.current = undefined;
				}
				if (isActive(latest)) timer = setTimeout(() => void read(), 650);
			} catch (failure) {
				if (current) setError(errorText(failure));
			}
		}
		setChecking(true);
		void waitForCommittedPaint()
			.then(async () => {
				if (current) await read();
			})
			.finally(() => {
				if (current) setChecking(false);
			});
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [api, generation, scope, selection.readOnly, selection.selectionId, t]);

	async function send(event: FormEvent) {
		event.preventDefault();
		if (!canSubmit()) return;
		const requestId = globalThis.crypto.randomUUID();
		setSending(true);
		setError(undefined);
		try {
			const result = await api.send({
				scope,
				selectionId: selection.selectionId,
				requestId,
				prompt: draft.trim(),
				checkedUnconfirmedRequestId: delivery?.status === "unconfirmed" && checked ? delivery.requestId : undefined,
			});
			setDelivery(result);
			setChecked(false);
			pending.current = requestId;
			setGeneration((value) => value + 1);
		} catch (failure) {
			// If the invoke response was lost, recover the accepted request instead of sending again.
			try {
				const recovered = await api.status(scope, selection.selectionId, requestId);
				if (recovered?.requestId === requestId) {
					setDelivery(recovered);
					pending.current = requestId;
					if (recovered.status !== "failed" && recovered.status !== "cancelled") setChecked(false);
					setGeneration((value) => value + 1);
					return;
				}
			} catch {
				pending.current = requestId;
			}
			setError(errorText(failure));
		} finally {
			setSending(false);
		}
	}

	async function toggleSaved() {
		setSaving(true);
		setError(undefined);
		try {
			await waitForCommittedPaint();
			await api.setSaved(scope, savedSelectionId ?? selection.selectionId, !savedSelectionId);
			onSavedChange?.();
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setSaving(false);
		}
	}
	async function forkSession() {
		setForking(true);
		setError(undefined);
		try {
			await waitForCommittedPaint();
			const forked = await api.fork(scope, selection.selectionId);
			onFork?.(forked);
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setForking(false);
		}
	}
	async function loadHistory() {
		setHistoryLoading(true);
		setError(undefined);
		try {
			await waitForCommittedPaint();
			setHistory(await api.history(scope, selection.selectionId));
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setHistoryLoading(false);
		}
	}
	async function checkAcpDelivery() {
		if (!delivery || !canCheckAcp || checking || checkingAcp || historyLoading) return;
		setCheckingAcp(true);
		setError(undefined);
		try {
			await waitForCommittedPaint();
			const result = await api.checkAcpDelivery(scope, selection.selectionId, delivery.requestId);
			setDelivery(result.delivery);
			if (result.history) setHistory(result.history);
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setCheckingAcp(false);
		}
	}
	return (
		<section
			aria-label={t("bridge.delivery")}
			className="flex w-full min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-4 sm:p-6"
		>
			<header className="space-y-4 border-b border-border/60 pb-4">
				<div className="min-w-0">
					<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
						<h1 className="min-w-0 [overflow-wrap:anywhere] text-xl font-semibold tracking-tight text-foreground">
							{selection.title || selection.displayId}
						</h1>
						<span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">{t(`bridge.${accessLabel}`)}</span>
					</div>
					{selection.title && selection.title !== selection.displayId ? (
						<p className="mt-1 break-all text-xs text-muted-foreground">{selection.displayId}</p>
					) : null}
					{forkedFrom ? (
						<p className="mt-1 break-all text-xs text-muted-foreground">
							{t("bridge.forkedFrom", { id: forkedFrom })}
						</p>
					) : null}
					{selection.modelProvider || selection.model ? (
						<p className="mt-1 break-all text-xs text-muted-foreground">
							{[selection.modelProvider, selection.model].filter(Boolean).join("/")}
						</p>
					) : null}
				</div>
				<div className="flex flex-wrap gap-2">
					<Button variant="secondary" size="sm" disabled={historyLoading || checkingAcp} onClick={() => void loadHistory()}>
						{historyLoading ? t("bridge.loadingHistory") : t("bridge.readHistory")}
					</Button>
					{savedSelectionId !== undefined ? (
						<Button variant="ghost" size="sm" disabled={saving} onClick={() => void toggleSaved()}>
							{t(savedSelectionId ? "bridge.removeSaved" : "bridge.saveSession")}
						</Button>
					) : null}
					{writerConflict ? null : forkButton}
				</div>
			</header>
			{error ? (
				<p role="alert" className="break-words text-sm text-destructive">
					{error}
				</p>
			) : null}
			{history ? <SessionHistory key={history.externalSessionId} history={history} /> : null}
			{!selection.readOnly ? (
				<section className="space-y-2" aria-label={t("bridge.deliveryLatest")}>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 className="text-sm font-semibold">{t("bridge.deliveryLatest")}</h2>
						<Button variant="ghost" size="sm" disabled={checking || checkingAcp} onClick={() => setGeneration((value) => value + 1)}>
							{t(checking ? "bridge.checkingStatus" : "bridge.refreshStatus")}
						</Button>
					</div>
					{delivery ? (
						<DeliverySummary
							delivery={delivery}
							showUnreportedUsage={scope.client === "antigravity" || scope.client === "opencode" || scope.client === "codex"}
						/>
					) : delivery === null ? (
						<p className="text-xs text-muted-foreground">{t("bridge.noDeliveries")}</p>
					) : null}
					{writerConflict ? forkButton : null}
					{canCheckAcp ? (
						<Button variant="outline" size="sm" disabled={checking || checkingAcp || historyLoading} onClick={() => void checkAcpDelivery()}>
							{t(checkingAcp ? "bridge.acpCheck.checking" : "bridge.acpCheck.action")}
						</Button>
					) : null}
				</section>
			) : null}
			{selection.readOnly ? (
				<p className="text-sm text-muted-foreground">
					{t(selection.historyOnly ? "bridge.archiveHelp" : "bridge.desktopSessionReadOnly")}
				</p>
			) : (
				<>
					<form className="flex min-w-0 flex-col gap-3" onSubmit={(event) => void send(event)}>
						<label className="text-sm font-medium">
							{t("bridge.message")}
							<textarea
								rows={4}
								maxLength={64 * 1024}
								disabled={busy}
								value={draft}
								onChange={(event) => setDraft(event.target.value)}
								className="mt-1.5 block w-full min-w-0 resize-y rounded-lg border border-input bg-background p-3 text-sm focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
							/>
						</label>
						{needsCheck ? (
							<label className="flex items-start gap-2 text-sm text-muted-foreground">
								<input
									type="checkbox"
									className="mt-1"
									checked={checked}
									onChange={(event) => setChecked(event.target.checked)}
								/>
								{t("bridge.checked")}
							</label>
						) : null}
						<div className="flex flex-wrap items-center justify-between gap-3">
							<p className="text-xs text-muted-foreground">
								{t(permission.enabled ? `bridge.permissions.${scope.client}` : "bridge.sendDisabledHelp")}
							</p>
							<Button size="sm" type="submit" disabled={!canSubmit()}>
								{t("bridge.send")}
							</Button>
						</div>
					</form>
					<details className="rounded-lg border border-border bg-background/60">
						<summary className="cursor-pointer rounded-md px-3 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring">
							{t("bridge.deliveryPermissionTitle")}
						</summary>
						<ExternalAgentPermissionSetting permission={permission} setting="send" />
					</details>
				</>
			)}
		</section>
	);
}
