import { Button } from "@shared/components/ui/button";
import { SettingRow } from "@vetta-org/theme-ui/settings";
import { Switch } from "@vetta-org/ui";
import { useTranslation } from "react-i18next";
import type { ExternalAgentPermission } from "./useExternalAgentPermission";

export function ExternalAgentPermissionSetting({
	permission,
	setting,
}: {
	permission: ExternalAgentPermission;
	setting: "send" | "approval";
}) {
	const { t } = useTranslation(["settings", "project"]);
	const isApproval = setting === "approval";
	const title = t(isApproval ? "extensions.agentBridge.approvalTitle" : "extensions.agentBridge.authorizationTitle");
	const description = t(
		isApproval ? "extensions.agentBridge.approvalDescription" : "extensions.agentBridge.authorizationDescription",
	);
	return (
		<>
			<SettingRow title={title} description={description} border={false}>
				<Switch
					aria-label={title}
					checked={permission.enabled === true}
					disabled={permission.enabled === undefined || permission.saving}
					onCheckedChange={(enabled) => void permission.save(enabled)}
				/>
			</SettingRow>
			{permission.error ? (
				<div className="flex flex-wrap items-center gap-2 px-4 pb-4">
					<p role="alert" className="text-xs text-destructive">
						{isApproval
							? t(`extensions.agentBridge.approvalErrors.${permission.error}`)
							: t(
									permission.error === "load"
										? "extensions.agentBridge.loadFailed"
										: "extensions.agentBridge.saveFailed",
								)}
					</p>
					{permission.error === "load" ? (
						<Button variant="outline" size="sm" onClick={permission.retry}>
							{t("project:bridge.retry")}
						</Button>
					) : null}
				</div>
			) : null}
		</>
	);
}
