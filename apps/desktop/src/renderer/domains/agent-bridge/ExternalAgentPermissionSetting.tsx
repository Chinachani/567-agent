import { Button } from "@shared/components/ui/button";
import { SettingRow } from "@vetta-org/theme-ui/settings";
import { Switch } from "@vetta-org/ui";
import type { AgentApprovalMode } from "@567agent/agent-bridge";
import { useTranslation } from "react-i18next";
import type { ExternalAgentApprovalPermission, ExternalAgentPermission } from "./useExternalAgentPermission";

type Props =
	| { permission: ExternalAgentPermission; setting: "send" }
	| { permission: ExternalAgentApprovalPermission; setting: "approval" };

export function ExternalAgentPermissionSetting({
	permission,
	setting,
}: Props) {
	const { t } = useTranslation(["settings", "project"]);
	const isApproval = setting === "approval";
	const title = t(isApproval ? "extensions.agentBridge.approvalTitle" : "extensions.agentBridge.authorizationTitle");
	const description = t(
		isApproval ? "extensions.agentBridge.approvalDescription" : "extensions.agentBridge.authorizationDescription",
	);
	if (isApproval) {
		const approval = permission as ExternalAgentApprovalPermission;
		return (
			<>
				<SettingRow title={title} description={description} border={false}>
					<select
						aria-label={title}
						className="h-9 min-w-44 rounded-md border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
						value={approval.mode ?? ""}
						disabled={approval.mode === undefined || approval.saving}
						onChange={(event) => void approval.save(event.target.value as AgentApprovalMode)}
					>
						<option value="review">{t("extensions.agentBridge.approvalModes.review")}</option>
						<option value="ask">{t("extensions.agentBridge.approvalModes.ask")}</option>
						<option value="deny">{t("extensions.agentBridge.approvalModes.deny")}</option>
					</select>
				</SettingRow>
				{approval.error ? (
					<div className="flex flex-wrap items-center gap-2 px-4 pb-4">
						<p role="alert" className="text-xs text-destructive">
							{t(`extensions.agentBridge.approvalErrors.${approval.error}`)}
						</p>
						{approval.error === "load" ? (
							<Button variant="outline" size="sm" onClick={approval.retry}>
								{t("project:bridge.retry")}
							</Button>
						) : null}
					</div>
				) : null}
			</>
		);
	}
	const sending = permission as ExternalAgentPermission;
	return (
		<>
			<SettingRow title={title} description={description} border={false}>
				<Switch
					aria-label={title}
					checked={sending.enabled === true}
					disabled={sending.enabled === undefined || sending.saving}
					onCheckedChange={(enabled) => void sending.save(enabled)}
				/>
			</SettingRow>
			{sending.error ? (
				<div className="flex flex-wrap items-center gap-2 px-4 pb-4">
					<p role="alert" className="text-xs text-destructive">
							{t(
									sending.error === "load"
										? "extensions.agentBridge.loadFailed"
										: "extensions.agentBridge.saveFailed",
								)}
					</p>
					{sending.error === "load" ? (
						<Button variant="outline" size="sm" onClick={sending.retry}>
							{t("project:bridge.retry")}
						</Button>
					) : null}
				</div>
			) : null}
		</>
	);
}
