import { Button } from "@shared/components/ui/button";
import { Input } from "@shared/components/ui/input";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DeviceGrantApi, DeviceGrantRequest, DeviceGrantState } from "../../../../shared/device-grant.js";

function useDeviceGrant(api: DeviceGrantApi) {
	const [state, setState] = useState<DeviceGrantState>();
	const [busy, setBusy] = useState(true);
	const running = useRef<symbol | undefined>(undefined);
	const run = useCallback(
		async (input: DeviceGrantRequest) => {
			if (running.current) return;
			const call = Symbol();
			running.current = call;
			setBusy(true);
			try {
				await waitForCommittedPaint();
				if (running.current !== call) return;
				const result = await api.deviceGrant(input);
				if (running.current === call) setState(result);
			} catch {
				if (running.current === call) setState({ status: "error", error: "failed" });
			} finally {
				if (running.current === call) {
					running.current = undefined;
					setBusy(false);
				}
			}
		},
		[api],
	);
	useEffect(() => {
		setState(undefined);
		void run({ action: "status" });
		return () => {
			running.current = undefined;
		};
	}, [run]);
	return { state, busy, run };
}

export function DeviceGrantPanel({ api }: { api: DeviceGrantApi }): JSX.Element {
	const { t, i18n } = useTranslation("settings");
	const { state, busy, run } = useDeviceGrant(api);
	const title = useId();
	const field = useId();
	const input = useRef<HTMLInputElement>(null);
	const challenge = state?.status === "verify" ? state : undefined;
	useEffect(() => {
		if (challenge) input.current?.focus();
	}, [challenge]);
	return (
		<section aria-labelledby={title} aria-busy={busy} className="space-y-2 border-t border-border pt-3">
			<h3 id={title} className="text-sm font-medium">
				{t("deviceGrant.title")}
			</h3>
			<p className="text-xs leading-relaxed text-muted-foreground">{t("deviceGrant.description")}</p>
			{state && "name" in state && state.name && (
				<p className="break-words text-xs">{t("deviceGrant.device", { name: state.name })}</p>
			)}
			{state && "expiresAt" in state && (
				<p className="text-xs text-muted-foreground">
					{t("deviceGrant.expires", { date: new Date(state.expiresAt * 1000).toLocaleString(i18n.language) })}
				</p>
			)}
			<div role="status" className="text-xs">
				{busy
					? t("deviceGrant.busy")
					: state?.status === "active"
						? t("deviceGrant.active")
						: state?.status === "inactive"
							? t("deviceGrant.inactive")
							: null}
			</div>
			{state?.status === "error" && (
				<p role="alert" className="text-xs text-destructive">
					{t(`deviceGrant.errors.${state.error}`)}
				</p>
			)}
			{challenge ? (
				<form
					className="space-y-2"
					onSubmit={(event) => {
						event.preventDefault();
						event.stopPropagation();
						if (busy || !input.current?.value) return;
						const secret = input.current.value;
						input.current.value = "";
						void run({ action: "confirm", challenge: challenge.challenge, secret });
					}}
				>
					<label className="text-xs font-medium" htmlFor={field}>
						{challenge.method === "2fa" ? t("deviceGrant.twoFactor") : t("deviceGrant.password")}
					</label>
					<Input
						id={field}
						ref={input}
						required
						disabled={busy}
						maxLength={4096}
						type="password"
						autoComplete={challenge.method === "2fa" ? "one-time-code" : "current-password"}
					/>
					<div className="flex flex-wrap justify-end gap-2">
						<Button
							size="sm"
							type="button"
							variant="ghost"
							disabled={busy}
							onClick={() => {
								if (input.current) input.current.value = "";
								void run({ action: "cancel", challenge: challenge.challenge });
							}}
						>
							{t("deviceGrant.cancel")}
						</Button>
						<Button
							size="sm"
							type="submit"
							disabled={busy}
							variant={challenge.operation === "grant" ? "default" : "destructive"}
						>
							{challenge.operation === "grant" ? t("deviceGrant.confirmGrant") : t("deviceGrant.confirmRevoke")}
						</Button>
					</div>
				</form>
			) : (
				state && (
					<div className="flex flex-wrap justify-end gap-2">
						{state.status !== "none" && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={busy}
								onClick={() => void run({ action: "refresh" })}
							>
								{t("deviceGrant.refresh")}
							</Button>
						)}
						{state.status !== "error" && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={() => void run({ action: "prepare", operation: state.status === "none" ? "grant" : "revoke" })}
							>
								{state.status === "none" ? t("deviceGrant.prepare") : t("deviceGrant.revoke")}
							</Button>
						)}
					</div>
				)
			)}
		</section>
	);
}
