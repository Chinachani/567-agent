import type { WebContents } from "electron";
import { register567ApiIpc } from "../567api/ipc.js";
import type { ActionApprovalBroker } from "../app-actions/approval-broker.js";
import type { AppActionSystem } from "../app-actions/index.js";
import type { PluginActionService } from "../plugins/plugin-action-service.js";
import { registerAbilitiesIpc } from "./abilities.js";
import { registerActionApprovalIpc } from "./action-approval.js";
import { registerAgentBridgeIpc } from "./agent-bridge.js";
import { registerAgentTeamsIpc } from "./agent-teams.js";
import { registerAppIconIpc } from "./app-icon.js";
import { registerAppMonitorIpc } from "./app-monitor.js";
import { registerAppshotIpc } from "./appshot.js";
import { registerClipboardIpc } from "./clipboard.js";
import { registerConversationTagsIpc } from "./conversation-tags.js";
import { registerDebugIpc } from "./debug.js";
import { registerDiagnosticsIpc } from "./diagnostics.js";
import { registerDialogIpc } from "./dialog.js";
import { registerDownloadsIpc } from "./downloads.js";
import { registerFileTransferIpc } from "./file-transfer.js";
import { registerFsIpc } from "./fs.js";
import { registerImIpc } from "./im.js";
import { registerMarkdownIpc } from "./markdown.js";
import { registerMediaIpc } from "./media.js";
import { registerNotificationIpc } from "./notifications.js";
import { registerOnboardingIpc } from "./onboarding.js";
import { registerPermissionsIpc } from "./permissions.js";
import { registerPluginCapabilitiesIpc } from "./plugin-capabilities.js";
import { registerPluginMediaProvidersIpc } from "./plugin-media-providers.js";
import { registerPluginOcrProvidersIpc } from "./plugin-ocr-providers.js";
import { registerPluginsIpc } from "./plugins.js";
import { registerProjectCloneIpc } from "./project-clone.js";
import { registerProjectCollaborationHandlers } from "./project-collaboration.js";
import { registerProjectExportIpc } from "./project-export.js";
import { registerProjectsIpc } from "./projects.js";
import { registerQuickPanelIpc } from "./quickpanel.js";
import { registerRemotePairingIpc } from "./remote-pairing.js";
import { registerRuntimeConfigurationIpc } from "./runtime-configuration.js";
import { registerRuntimesIpc } from "./runtimes.js";
import { registerSessionIpc } from "./session.js";
import { registerSessionDraftsIpc } from "./session-drafts.js";
import { registerSessionWindowIpc } from "./session-window.js";
import { registerSettingsIpc } from "./settings.js";
import { registerSkillsIpc } from "./skills.js";
import { registerSpeechInputIpc } from "./speech-input.js";
import { registerSshIpc } from "./ssh.js";
import { registerTerminalIpc } from "./terminal.js";
import { registerThemesIpc } from "./themes.js";
import { registerUiZoomIpc } from "./ui-zoom.js";
import { registerUpdaterIpc } from "./updater.js";
import { registerVisibleConversationIpc } from "./visible-conversation.js";
import { registerWebhookIpc } from "./webhook.js";

interface IpcTeardown {
	teardownTerminal: () => void;
	teardownAgentBridge: () => void;
	teardownProjectClone: () => void;
	teardownSsh: () => void;
	teardownProjects: () => void;
	teardownUiZoom: () => void;
	teardownAppIcon: () => void;
	teardownAbilities: () => void;
	teardownAgentTeams: () => void;
	teardownActionApproval: () => void;
	teardownAppMonitor: () => void;
	teardownSessionWindow: () => void;
	teardownSession: () => void;
	teardownSessionDrafts: () => void;
	teardownSettings: () => void;
	teardownUpdater: () => void;
	teardownSkills: () => void;
	teardownSpeechInput: () => void;
	teardownThemes: () => void;
	teardownDialog: () => void;
	teardownClipboard: () => void;
	teardownFs: () => void;
	teardownFileTransfer: () => void;
	teardownDownloads: () => void;
	teardownIm: () => void;
	teardownMedia: () => void;
	teardownMarkdown: () => void;
	teardownDebug: () => void;
	teardownProjectExport: () => void;
	teardownProjectCollaboration: () => void;
	teardownWebhook: () => void;
	teardownRuntimes: () => void;
	teardownRuntimeConfiguration: () => void;
	teardownPermissions: () => void;
	teardownPlugins: () => void;
	teardownPluginCapabilities: () => void;
	teardownPluginMediaProviders: () => void;
	teardownPluginOcrProviders: () => void;
	teardownNotifications: () => void;
	teardownConversationTags: () => void;
	teardownVisibleConversation: () => void;
	teardownQuickPanel: () => void;
	teardownAppshot: () => void;
	teardownDiagnostics: () => void;
	teardownOnboarding: () => void;
	teardownRemotePairing: () => void;
	teardown567Api: () => void;
}

export function registerAllIpc(
	webContents: WebContents,
	options: {
		actionApprovalBroker: ActionApprovalBroker;
		pluginActionService: PluginActionService;
		actionSystem: AppActionSystem;
		remotePairingService: import("../remote-control/desktop-remote-pairing-service.js").DesktopRemotePairingService;
	},
): IpcTeardown {
	return {
		teardownTerminal: registerTerminalIpc(webContents),
		teardownAgentBridge: registerAgentBridgeIpc(webContents),
		teardownProjects: registerProjectsIpc(webContents),
		teardownSsh: registerSshIpc(webContents),
		teardownProjectClone: registerProjectCloneIpc(webContents),
		teardownAbilities: registerAbilitiesIpc(webContents),
		teardownAgentTeams: registerAgentTeamsIpc(webContents),
		teardownActionApproval: registerActionApprovalIpc(options.actionApprovalBroker),
		teardownAppMonitor: registerAppMonitorIpc(),
		teardownSessionWindow: registerSessionWindowIpc(webContents),
		teardownSession: registerSessionIpc(webContents),
		teardownSessionDrafts: registerSessionDraftsIpc(webContents),
		teardownSettings: registerSettingsIpc(webContents),
		teardownUiZoom: registerUiZoomIpc(webContents),
		teardownAppIcon: registerAppIconIpc(webContents),
		teardownUpdater: registerUpdaterIpc(webContents),
		teardownSkills: registerSkillsIpc(),
		teardownSpeechInput: registerSpeechInputIpc(webContents),
		teardownThemes: registerThemesIpc(),
		teardownDialog: registerDialogIpc(),
		teardownClipboard: registerClipboardIpc(),
		teardownFs: registerFsIpc(webContents),
		teardownFileTransfer: registerFileTransferIpc(),
		teardownDownloads: registerDownloadsIpc(webContents),
		teardownIm: registerImIpc(webContents),
		teardownMedia: registerMediaIpc(webContents, options.actionSystem.runtime),
		teardownMarkdown: registerMarkdownIpc(webContents),
		teardownDebug: registerDebugIpc(),
		teardownProjectExport: registerProjectExportIpc(),
		teardownProjectCollaboration: registerProjectCollaborationHandlers(webContents),
		teardownWebhook: registerWebhookIpc(),
		teardownRuntimes: registerRuntimesIpc(webContents),
		teardownRuntimeConfiguration: registerRuntimeConfigurationIpc(webContents),
		teardownPermissions: registerPermissionsIpc(),
		teardownPlugins: registerPluginsIpc(options.pluginActionService),
		teardownPluginCapabilities: registerPluginCapabilitiesIpc(),
		teardownPluginMediaProviders: registerPluginMediaProvidersIpc(),
		teardownPluginOcrProviders: registerPluginOcrProvidersIpc(),
		teardownNotifications: registerNotificationIpc(webContents),
		teardownConversationTags: registerConversationTagsIpc(webContents),
		teardownVisibleConversation: registerVisibleConversationIpc(webContents),
		teardownQuickPanel: registerQuickPanelIpc(),
		teardownAppshot: registerAppshotIpc(),
		teardownDiagnostics: registerDiagnosticsIpc(() => options.remotePairingService.getState()),
		teardownOnboarding: registerOnboardingIpc(),
		teardownRemotePairing: registerRemotePairingIpc(options.remotePairingService),
		teardown567Api: register567ApiIpc(webContents),
	};
}

export function teardownAllIpc(teardown: IpcTeardown): void {
	teardown.teardownTerminal();
	teardown.teardownAgentBridge();
	teardown.teardownProjectClone();
	teardown.teardownSsh();
	teardown.teardownProjects();
	teardown.teardownAbilities();
	teardown.teardownAgentTeams();
	teardown.teardownActionApproval();
	teardown.teardownAppMonitor();
	teardown.teardownSessionWindow();
	teardown.teardownSession();
	teardown.teardownSessionDrafts();
	teardown.teardownSettings();
	teardown.teardownUiZoom();
	teardown.teardownAppIcon();
	teardown.teardownUpdater();
	teardown.teardownSkills();
	teardown.teardownSpeechInput();
	teardown.teardownThemes();
	teardown.teardownDialog();
	teardown.teardownClipboard();
	teardown.teardownFs();
	teardown.teardownFileTransfer();
	teardown.teardownDownloads();
	teardown.teardownIm();
	teardown.teardownMedia();
	teardown.teardownMarkdown();
	teardown.teardownDebug();
	teardown.teardownProjectExport();
	teardown.teardownProjectCollaboration();
	teardown.teardownWebhook();
	teardown.teardownRuntimes();
	teardown.teardownRuntimeConfiguration();
	teardown.teardownPermissions();
	teardown.teardownPlugins();
	teardown.teardownPluginCapabilities();
	teardown.teardownPluginMediaProviders();
	teardown.teardownPluginOcrProviders();
	teardown.teardownNotifications();
	teardown.teardownConversationTags();
	teardown.teardownVisibleConversation();
	teardown.teardownQuickPanel();
	teardown.teardownAppshot();
	teardown.teardownDiagnostics();
	teardown.teardownOnboarding();
	teardown.teardownRemotePairing();
	teardown.teardown567Api();
}

export { registerBatchTasksIpc } from "./batch-tasks.js";
export { registerSchedulerIpc } from "./scheduler.js";

export type { IpcTeardown };
