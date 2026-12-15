import { Button } from "@shared/components/ui/button";
import { Input } from "@shared/components/ui/input";
import { Switch } from "@shared/components/ui/switch";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RemotePairingState } from "../../../../preload/api-types/remote-pairing";
import type { RemotePairingErrorCode } from "../../../../shared/remote-pairing-ipc";
import { createQrCodeDataUrl } from "@shared/lib/qr-code-data-url";
import { RemoteRelaySetupGuide } from "./RemoteRelaySetupGuide";

const DEFAULT_RELAY = "https://567-agent-relay.907746241.workers.dev";

export function RemotePairingSettings(): JSX.Element {
	const { t } = useTranslation("settings");
	const [state, setState] = useState<RemotePairingState>({
		status: "idle",
		autoShareScreen: false,
		inputEnabled: false,
		inputSupported: false,
	});
	const [relayUrl, setRelayUrl] = useState(() => {
		return toHttpsRelayBaseUrl(localStorage.getItem("567.remote.relay_url") || DEFAULT_RELAY);
	});
	const relayUrlEdited = useRef(false);
	const relayDetails = useRef<HTMLDetailsElement>(null);
	const relayInput = useRef<HTMLInputElement>(null);
	const [qr, setQr] = useState<string>();
	const [qrError, setQrError] = useState(false);
	const [actionError, setActionError] = useState<RemotePairingErrorCode>();
	const [busy, setBusy] = useState(false);
	const [inputPermissionPending, setInputPermissionPending] = useState(false);
	const [inputPermissionError, setInputPermissionError] = useState(false);
	const [sharePending, setSharePending] = useState(false);
	const [shareError, setShareError] = useState(false);
	const updating = busy || inputPermissionPending || sharePending;
	const [installingInput, setInstallingInput] = useState(false);
	const [inputInstallResult, setInputInstallResult] = useState<"success" | "error" | undefined>();
	const [qrRenderAttempt, setQrRenderAttempt] = useState(0);

	useEffect(() => {
		if (updating) return;
		let cancelled = false;
		let reading = false;
		const sync = (): void => {
			if (reading) return;
			reading = true;
			void window.agent567.remotePairing
				.getState()
				.then((next) => {
					if (cancelled) return;
					setState(next);
					if (next.relayBaseUrl && !relayUrlEdited.current) {
						setRelayUrl(toHttpsRelayBaseUrl(next.relayBaseUrl));
					}
				})
				.catch(() => {
					if (cancelled) return;
					setState((current) => ({ ...current, status: "error", errorCode: "operation_failed" }));
				})
				.finally(() => {
					reading = false;
				});
		};
		sync();
		const timer = window.setInterval(sync, 1000);
		return () => {
			cancelled = true;
			window.clearInterval(timer);
		};
	}, [updating]);

	useEffect(() => {
		if (!state.inviteUri) {
			setQr(undefined);
			setQrError(false);
			return;
		}
		let cancelled = false;
		setQr(undefined);
		setQrError(false);
		void createQrCodeDataUrl(state.inviteUri, 280)
			.then((dataUrl) => {
				if (!cancelled) setQr(dataUrl);
			})
			.catch(() => {
				if (!cancelled) setQrError(true);
			});
		return () => {
			cancelled = true;
		};
	}, [state.inviteUri, qrRenderAttempt]);

	const statusLabel = useMemo(() => t(`remote.status.${state.status}`), [state.status, t]);
	const inputPermissionEnabled = state.inputPermissionEnabled ?? state.inputEnabled;
	const errorCode = actionError ?? state.errorCode;
	const canResetCertificate = Boolean(state.pairingId) || errorCode === "credentials_unreadable";
	const targetRelay = relayUrl.trim() || DEFAULT_RELAY;
	const pairedRelay = state.pairingId && state.relayBaseUrl ? toHttpsRelayBaseUrl(state.relayBaseUrl) : undefined;
	const changingRelay = pairedRelay !== undefined && toHttpsRelayBaseUrl(targetRelay) !== pairedRelay;
	const relayError = errorCode === "invalid_relay_url" || errorCode === "relay_change_requires_revoke";

	useEffect(() => {
		setInputPermissionError(false);
		setShareError(false);
	}, [state.pairingId]);

	const editRelay = (value: string): void => {
		relayUrlEdited.current = true;
		setRelayUrl(value);
		setActionError(undefined);
	};

	const create = async (resetCertificate = false): Promise<void> => {
		if (updating || (resetCertificate && !window.confirm(t("remote.resetCertificateConfirm")))) return;
		setBusy(true);
		setActionError(undefined);
		try {
			const api = window.agent567.remotePairing;
			const next = resetCertificate ? await api.resetCertificate(targetRelay) : await api.create(targetRelay);
			if (next.status === "error") {
				setActionError(next.errorCode ?? "operation_failed");
				if (next.errorCode === "invalid_relay_url" || next.errorCode === "relay_change_requires_revoke") {
					if (relayDetails.current) relayDetails.current.open = true;
					relayInput.current?.scrollIntoView?.({ block: "center" });
					return;
				}
			}
			setState(next);
			if (qrError && next.status !== "error") setQrRenderAttempt((attempt) => attempt + 1);
			if (next.status !== "error" && next.relayBaseUrl) {
				const canonicalRelay = toHttpsRelayBaseUrl(next.relayBaseUrl);
				relayUrlEdited.current = false;
				setRelayUrl(canonicalRelay);
				localStorage.setItem("567.remote.relay_url", canonicalRelay);
			}
		} catch {
			setActionError("operation_failed");
			setState((current) => ({ ...current, status: "error" }));
		} finally {
			setBusy(false);
		}
	};

	const setInputEnabled = async (enabled: boolean): Promise<void> => {
		setInputPermissionPending(true);
		setInputPermissionError(false);
		try {
			const next = await window.agent567.remotePairing.setInputEnabled(enabled);
			if (next.status === "error") setInputPermissionError(true);
			else setState(next);
		} catch {
			setInputPermissionError(true);
		} finally {
			setInputPermissionPending(false);
		}
	};

	const setAutoShareScreen = async (enabled: boolean): Promise<void> => {
		setSharePending(true);
		setShareError(false);
		try {
			const next = await window.agent567.remotePairing.setAutoShareScreen(enabled);
			if (next.status === "error") setShareError(true);
			else setState(next);
		} catch {
			setShareError(true);
		} finally {
			setSharePending(false);
		}
	};

	const installInputDependencies = async (): Promise<void> => {
		setInstallingInput(true);
		setInputInstallResult(undefined);
		try {
			await window.agent567.remotePairing.installInputDependencies();
			setInputInstallResult("success");
		} catch {
			setInputInstallResult("error");
		} finally {
			setInstallingInput(false);
		}
	};

	const revoke = async (): Promise<void> => {
		setBusy(true);
		try {
			const next = await window.agent567.remotePairing.revoke();
			setState(next);
			setActionError(next.errorCode);
		} catch {
			setActionError("operation_failed");
			setState((current) => ({ ...current, status: "error" }));
		} finally {
			setBusy(false);
		}
	};

	const revokeButton = state.pairingId && (
		<Button variant="outline" size="sm" disabled={updating} onClick={() => void revoke()}>
			<span aria-hidden="true" className="icon-[solar--link-broken-linear] size-4" />
			{t("remote.revoke")}
		</Button>
	);

	return (
		<div className="mx-auto w-full max-w-[800px] px-5 pt-6 sm:px-8 pb-8">
			<div className="mb-6">
				<h1 className="text-[24px] font-semibold tracking-tight text-foreground">{t("remote.title")}</h1>
				<p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">{t("remote.description")}</p>
			</div>

			<section id="remote-pairing" className="mb-4 rounded-xl border border-border/60 bg-card/50 p-4">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex min-w-0 flex-1 basis-52 flex-col gap-1.5">
						<div className="flex flex-wrap items-center gap-2">
							<h2 className="text-sm font-semibold text-foreground">{t("remote.pairingTitle")}</h2>
							<span aria-live="polite" className="flex items-center gap-1.5 text-xs text-muted-foreground">
								<span
									aria-hidden="true"
									className={`size-1.5 rounded-full ${state.status === "connected" ? "bg-emerald-500" : "bg-current"}`}
								/>
								{statusLabel}
							</span>
						</div>
						<p className="text-xs leading-relaxed text-muted-foreground">
							{t(state.pairingId ? "remote.refreshHint" : "remote.pairingDescription")}
						</p>
					</div>
					<Button onClick={() => void create()} disabled={updating} size="sm" className="h-9 gap-1.5">
						<span aria-hidden="true" className="icon-[solar--qr-code-linear] size-4" />
						{busy ? t("remote.updating") : t(state.pairingId ? "remote.refreshQr" : "remote.create")}
					</Button>
				</div>
				{state.pairingWarnings?.map((warning) => (
					<p
						key={warning}
						className="mt-3 rounded-md border border-border bg-muted/40 p-3 text-xs leading-relaxed text-foreground"
					>
						{t(`remote.warning.${warning}`)}
					</p>
				))}
				{errorCode && !relayError && (
					<p role="alert" className="mt-3 text-xs text-destructive">
						{t(`remote.error.${errorCode}`)}
					</p>
				)}
				{qrError && !changingRelay && (
					<p role="alert" className="mt-3 text-xs text-destructive">
						{t("remote.qrRenderError")}
					</p>
				)}
				{qr && state.inviteUri && !changingRelay && !relayError && !busy && (
					<div className="mt-4 flex flex-col items-center gap-3">
						<img
							src={qr}
							alt={t("remote.qrAlt")}
							className="aspect-square h-auto w-full max-w-[280px] rounded-lg bg-white p-2"
							onError={() => {
								setQr(undefined);
								setQrError(true);
							}}
						/>
						<p className="max-w-sm text-center text-xs leading-relaxed text-muted-foreground">
							{t(state.inviteResumeOnly ? "remote.resumeQrHint" : "remote.qrHint")}
						</p>
					</div>
				)}
				<details ref={relayDetails} className="mt-4 border-t border-border/50 pt-3">
					<summary className="cursor-pointer rounded-sm text-xs font-medium text-foreground focus-visible:outline focus-visible:outline-ring">
						{t("remote.relaySettings")}
						<span className="ml-2 font-normal text-muted-foreground">
							{t(!relayUrl.trim() || relayUrl === DEFAULT_RELAY ? "remote.publicRelay" : "remote.customRelay")}
						</span>
					</summary>
					<div className="mt-3 flex flex-wrap items-center justify-between gap-1">
						<label htmlFor="relay-url-input" className="text-xs text-foreground">
							{t("remote.relayUrlLabel")}
						</label>
						{relayUrl !== DEFAULT_RELAY && (
							<button
								type="button"
								disabled={updating}
								className="text-xs text-primary hover:underline"
								onClick={() => editRelay(DEFAULT_RELAY)}
							>
								{t("remote.resetDefaultRelay")}
							</button>
						)}
					</div>
					<Input
						ref={relayInput}
						id="relay-url-input"
						type="url"
						value={relayUrl}
						disabled={updating}
						aria-describedby="relay-url-hint"
						aria-invalid={errorCode === "invalid_relay_url"}
						onChange={(e) => editRelay(e.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && !event.nativeEvent.isComposing) {
								event.preventDefault();
								void create();
							}
						}}
						placeholder={DEFAULT_RELAY}
						className="mt-1.5 h-9 min-w-0 font-mono text-xs"
					/>
					<p
						id="relay-url-hint"
						role={relayError ? "alert" : undefined}
						className={`mt-2 break-words text-xs leading-relaxed ${relayError ? "text-destructive" : "text-muted-foreground"}`}
					>
						{relayError
							? t(`remote.error.${errorCode}`)
							: t(changingRelay ? "remote.error.relay_change_requires_revoke" : "remote.relayUrlHint")}
					</p>
					{changingRelay && (
						<div className="mt-3 flex flex-wrap items-center gap-2">
							<Button variant="ghost" size="sm" disabled={updating} onClick={() => editRelay(pairedRelay)}>
								{t("remote.keepRelay")}
							</Button>
							{revokeButton}
						</div>
					)}
				</details>
				<RemoteRelaySetupGuide />
			</section>

			<section id="remote-permissions">
				{state.pairingId ? (
					<div className="flex items-center justify-between gap-4 border-b border-border/50 py-3">
						<div>
							<h2 className="text-[14px] font-semibold text-foreground">{t("remote.autoShareTitle")}</h2>
							<p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
								{t("remote.autoShareDescription")}
							</p>
						</div>
						<Switch
							aria-label={t("remote.autoShareTitle")}
							checked={state.autoShareScreen}
							disabled={updating || state.status === "error"}
							onCheckedChange={(enabled) => void setAutoShareScreen(enabled)}
						/>
					</div>
				) : null}
				{shareError && (
					<p role="alert" className="mt-2 text-xs text-destructive">
						{t("remote.shareError")}
					</p>
				)}
				<div className="flex items-center justify-between gap-4 py-3">
					<div>
						<h2 className="text-[14px] font-semibold text-foreground">{t("remote.inputTitle")}</h2>
						<p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
							{inputPermissionPending
								? t("remote.inputPermissionPending")
								: state.inputSupported || !state.inputSupportReason
									? t(
											state.inputPointerMode === "relative"
												? "remote.inputWaylandDescription"
												: "remote.inputDescription",
										)
									: t(`remote.inputSupport.${state.inputSupportReason}`)}
						</p>
					</div>
					<Switch
						aria-label={t("remote.inputTitle")}
						checked={inputPermissionEnabled}
						disabled={
							updating ||
							(state.status !== "ready" && state.status !== "connected") ||
							(!state.inputSupported && !inputPermissionEnabled)
						}
						onCheckedChange={(enabled) => void setInputEnabled(enabled)}
					/>
				</div>
				{inputPermissionError ? (
					<p role="alert" className="mb-3 text-[12px] text-destructive">
						{t("remote.inputPermissionError")}
					</p>
				) : null}
				{state.inputSupportReason === "x11_libraries_unavailable" ? (
					<div className="mb-3 flex flex-wrap items-center gap-2">
						<Button
							variant="outline"
							size="sm"
							disabled={installingInput}
							onClick={() => void installInputDependencies()}
						>
							{installingInput ? t("remote.installingInputDependencies") : t("remote.installInputDependencies")}
						</Button>
						{inputInstallResult ? (
							<p
								role={inputInstallResult === "error" ? "alert" : "status"}
								className="text-[12px] text-muted-foreground"
							>
								{t(`remote.inputInstall.${inputInstallResult}`)}
							</p>
						) : null}
					</div>
				) : null}
				{canResetCertificate && (
					<div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/50 pt-4">
						{!changingRelay && revokeButton}
						<Button
							variant="ghost"
							size="sm"
							disabled={updating}
							onClick={() => void create(true)}
							className="h-auto min-h-8 whitespace-normal text-muted-foreground"
						>
							<span aria-hidden="true" className="icon-[solar--key-minimalistic-square-3-linear] size-4" />
							{t("remote.resetCertificate")}
						</Button>
					</div>
				)}
			</section>
		</div>
	);
}

function toHttpsRelayBaseUrl(value: string): string {
	try {
		const parsed = new URL(value.trim());
		if (parsed.protocol === "wss:") parsed.protocol = "https:";
		return `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/$/, "");
	} catch {
		return value.trim();
	}
}
