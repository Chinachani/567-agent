import { Button } from "@shared/components/ui/button";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { isMac, isWindows } from "@shared/lib/platform";
import { showToast } from "@shared/store/toast-atoms";
import { SettingRow, SettingSection } from "@vetta-org/theme-ui/settings";
import { WorkspacePageHeader } from "@vetta-org/theme-ui/shared";
import { Switch } from "@vetta-org/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

interface Permissions {
	observeEnabled: boolean;
	inputEnabled: boolean;
}

function useScreenPermissions() {
	const [permissions, setPermissions] = useState<Permissions>();
	const [status, setStatus] = useState<"loading" | "ready" | "saving" | "loadFailed" | "saveFailed">("loading");
	const [attempt, setAttempt] = useState(0);
	const saving = useRef(false);

	useEffect(() => {
		let cancelled = false;
		async function load() {
			await waitForCommittedPaint();
			if (cancelled) return;
			try {
				const { screenControl } = await window.agent567.config.get();
				if (cancelled) return;
				const observeEnabled = screenControl?.observeEnabled === true;
				setPermissions({ observeEnabled, inputEnabled: observeEnabled && screenControl.inputEnabled === true });
				setStatus("ready");
			} catch {
				if (!cancelled) setStatus("loadFailed");
			}
		}
		void load();
		return () => {
			cancelled = true;
		};
	}, [attempt]);

	async function save(next: Permissions) {
		if (!permissions || saving.current) return;
		saving.current = true;
		setStatus("saving");
		try {
			await window.agent567.config.set({ screenControl: next });
			setPermissions(next);
			setStatus("ready");
		} catch {
			setStatus("saveFailed");
		} finally {
			saving.current = false;
		}
	}

	function retry() {
		setStatus("loading");
		setAttempt((value) => value + 1);
	}
	return { permissions, status, save, retry };
}

export function ScreenControlSettings(): JSX.Element {
	const { t } = useTranslation("settings", { keyPrefix: "screenControl" });
	const { permissions, status, save, retry } = useScreenPermissions();
	const observe = permissions?.observeEnabled === true;
	const input = !isMac && permissions?.inputEnabled === true;
	const example = input ? t("exampleInput") : t("exampleObserve");
	const busy = !permissions || status === "saving";
	const access = input ? t("controlAllowed") : observe ? t("viewOnly") : t("accessOff");

	async function copyExample() {
		try {
			await navigator.clipboard.writeText(example);
			showToast({ variant: "success", message: t("copied") });
		} catch {
			showToast({ variant: "error", message: t("copyFailed") });
		}
	}

	return (
		<div className="mx-auto w-full min-w-0 max-w-[800px] px-5 pt-6 pb-8 sm:px-8">
			<WorkspacePageHeader title={t("title")} description={t("description")} className="mb-6" />
			<SettingSection section={{ id: "screen-control-permissions" }} title={t("permissions")}>
				<SettingRow title={t("observe")} description={t("observeDesc")}>
					<Switch
						aria-label={t("observe")}
						checked={observe}
						disabled={busy}
						onCheckedChange={(checked) => void save({ observeEnabled: checked, inputEnabled: false })}
					/>
				</SettingRow>
				<SettingRow title={t("input")} description={isMac ? t("mac") : t("inputDesc")} border={false}>
					<Switch
						aria-label={t("input")}
						checked={input}
						disabled={busy || !observe || isMac}
						onCheckedChange={(checked) =>
							void save({ observeEnabled: observe, inputEnabled: observe && checked })
						}
					/>
				</SettingRow>
				{permissions && (
					<p role="status" className="px-4 pb-3 text-[13px] text-muted-foreground">
						{access}
					</p>
				)}
				{status !== "ready" && (
					<div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3 text-[12px]">
						{status === "loadFailed" || status === "saveFailed" ? (
							<span role="alert" className="text-destructive">
								{t(status)}
							</span>
						) : (
							<span role="status" className="text-muted-foreground">
								{t(status)}
							</span>
						)}
						{status === "loadFailed" && (
							<Button variant="outline" size="sm" onClick={retry}>
								{t("retry")}
							</Button>
						)}
					</div>
				)}
			</SettingSection>
			<SettingSection section={{ id: "screen-control-example" }} title={t("try")} description={t("requirements")}>
				<SettingRow title={example} border={false}>
					<Button variant="outline" size="sm" onClick={() => void copyExample()}>
						<span aria-hidden="true" className="icon-[solar--copy-linear] h-4 w-4" />
						{t("copy")}
					</Button>
				</SettingRow>
			</SettingSection>
			{!isMac && (
				<p className="text-[13px] leading-relaxed text-muted-foreground">{isWindows ? t("windows") : t("linux")}</p>
			)}
		</div>
	);
}
