import { join } from "node:path";
import { getAgent567HomePath } from "@567agent/action-rpc";
import { getExternalAgentProfile, type LocalAgentClientId } from "@567agent/agent-bridge";
import { app } from "electron";
import { onDesktopConfigChanged, readConfigSync } from "../config/desktop-config-store.js";
import { mainT } from "../i18n/messages.js";
import { listPlugins } from "../plugins/plugin-catalog.js";
import { getDesktopProjectService } from "../projects/project-service-instance.js";
import { getSshHostService } from "../ssh/ssh-host-service-instance.js";
import { getSshConnection } from "../ssh/ssh-runtime.js";
import { DesktopAgentApprovalBroker } from "./desktop-agent-approval-broker.js";
import { DesktopAgentBridge } from "./desktop-agent-bridge.js";
import { detectLocalClient } from "./local-client-detection.js";
import { openLocalAgentProcess } from "./local-line-process.js";
import { localSessionFiles, sshSessionFiles } from "./session-files.js";
import { openSshAgentProcess } from "./ssh-line-process.js";

let bridge: DesktopAgentBridge | undefined;

export const desktopAgentApprovals = new DesktopAgentApprovalBroker(() => {
	const config = readConfigSync();
	return config.agentBridgeSendEnabled === true && config.agentBridgeApprovalMode !== "deny";
});

onDesktopConfigChanged((previous, next) => {
	if (
		(previous.agentBridgeSendEnabled && !next.agentBridgeSendEnabled) ||
		(previous.agentBridgeApprovalMode !== next.agentBridgeApprovalMode && next.agentBridgeApprovalMode === "deny")
	) {
		desktopAgentApprovals.cancelAll();
	}
});

export function getDesktopAgentBridge(): DesktopAgentBridge {
	if (bridge) return bridge;
	bridge = new DesktopAgentBridge({
		root: join(getAgent567HomePath(), "external-agent-deliveries"),
		hosts: () => getSshHostService().list(),
		projects: async () => (await getDesktopProjectService().list()).projects,
		clients: () => {
			const configured = readConfigSync().externalAgentCliPaths ?? {};
			const localClientInfo = (client: LocalAgentClientId) => {
				const configuredExecutable = configured[client];
				const { executable, installation } = detectLocalClient(client, configuredExecutable);
				return { configuredExecutable, detectedExecutable: executable, installation };
			};
			const codex = getExternalAgentProfile("codex");
			const clients = listPlugins().flatMap((plugin) =>
				plugin.enabled && plugin.grantedPermissions.includes("agent.session.read")
					? (plugin.agentBridgeProviders ?? [])
							.filter((provider) => provider.id !== "codex")
							.map((provider) => {
								const profile = getExternalAgentProfile(provider.id);
								return {
									id: profile.id,
									label: plugin.id === `agent-${profile.id}` ? profile.label : provider.label,
									pluginId: plugin.id,
									defaultCommand: profile.defaultCommand,
									...localClientInfo(profile.id),
								};
							})
					: [],
			);
			return [
				{
					id: codex.id,
					label: codex.label,
					defaultCommand: codex.defaultCommand,
					...localClientInfo(codex.id),
				},
				...clients,
			];
		},
		canSend: () => readConfigSync().agentBridgeSendEnabled === true,
		approvalMode: () => readConfigSync().agentBridgeApprovalMode ?? "review",
		approvals: desktopAgentApprovals,
		executablePath: (client, host) => (host ? undefined : readConfigSync().externalAgentCliPaths?.[client]),
		execution(host, cwd) {
			if (!host) return { files: localSessionFiles, open: openLocalAgentProcess };
			const ssh = getSshConnection(host.id);
			if (
				ssh.host.target !== host.target ||
				ssh.host.port !== host.port ||
				ssh.host.identityFile !== host.identityFile ||
				ssh.host.authMethod !== host.authMethod
			) {
				throw new Error(mainT("agentBridge.hostChanged"));
			}
			return { files: sshSessionFiles(ssh, cwd), open: (spec) => openSshAgentProcess(ssh, spec) };
		},
	});
	app.once("before-quit", () => bridge?.stop());
	return bridge;
}
