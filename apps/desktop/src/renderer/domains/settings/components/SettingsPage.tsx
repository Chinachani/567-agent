import { useThemeSurface } from "@vetta-org/theme-sdk/appearance";
import { WorkspacePageHeader } from "@vetta-org/theme-ui/shared";
import type { SettingsTab } from "@shared/store/atoms";
import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from "react";
import { useTranslation } from "react-i18next";
import { SettingsPageView } from "./SettingsPageView";
import { loadSettingsTab } from "./settings-tab-loaders";
import { AGENT_BRIDGE_SETTINGS_VIEW, SCREEN_CONTROL_SETTINGS_VIEW } from "./useExtensionsSettingsModel";
import { useSettingsPageModel } from "./useSettingsPageModel";
import "./settings-highlight.css";

/** MCP 已迁至扩展 → 连接器；`mcp` 保留在 SettingsTab 供 analytics / 旧链接重定向，此处不渲染。 */
const SETTINGS_CONTENT: Record<Exclude<SettingsTab, "mcp">, LazyExoticComponent<ComponentType>> = {
	sshHosts: lazy(() => loadSettingsTab("sshHosts")),
	general: lazy(() => loadSettingsTab("general")),
	appearance: lazy(() => loadSettingsTab("appearance")),
	account: lazy(() => loadSettingsTab("account")),
	models: lazy(() => loadSettingsTab("models")),
	environment: lazy(() => loadSettingsTab("environment")),
	extensions: lazy(() => loadSettingsTab("extensions")),
	permissions: lazy(() => loadSettingsTab("permissions")),
	im: lazy(() => loadSettingsTab("im")),
	webhook: lazy(() => loadSettingsTab("webhook")),
	shortcuts: lazy(() => loadSettingsTab("shortcuts")),
	appshot: lazy(() => loadSettingsTab("appshot")),
	archive: lazy(() => loadSettingsTab("archive")),
	team: lazy(() => loadSettingsTab("team")),
	context: lazy(() => loadSettingsTab("context")),
	knowledge: lazy(() => loadSettingsTab("knowledge")),
	remote: lazy(() => loadSettingsTab("remote")),
};

const PluginWorkspaceViewSurface = lazy(async () => ({
	default: (await import("@domains/plugins/components/PluginWorkspaceViewRoute")).PluginWorkspaceViewSurface,
}));
const BrowserConnectionSettings = lazy(async () => ({
	default: (await import("./BrowserConnectionSettings")).BrowserConnectionSettings,
}));
const ScreenControlSettings = lazy(async () => ({
	default: (await import("./ScreenControlSettings")).ScreenControlSettings,
}));

const AgentBridgePage = lazy(async () => ({
	default: (await import("@domains/agent-bridge/AgentBridgePage")).AgentBridgePage,
}));

export function SettingsPage(): JSX.Element {
	const model = useSettingsPageModel();
	const { t } = useTranslation("settings");
	const contentSurface = useThemeSurface("settings.pageContent");
	const Content = model.activeTab === "mcp" ? SETTINGS_CONTENT.general : SETTINGS_CONTENT[model.activeTab];

	const activeTab = model.activeTab === "mcp" ? "general" : model.activeTab;
	const embedded = model.embeddedView;
	const embeddedAgentBridge = model.activeNavigationKey === AGENT_BRIDGE_SETTINGS_VIEW;
	const isBrowserConsole = embedded?.pluginId === "browser" && embedded?.viewId === "console";

	// 内嵌的插件视图是整页 surface：给它完整宽高，不套设置页的居中窄栏。
	// 找不到该视图时退回通用设置，避免留下不可用的插件入口。
	const content = model.activeNavigationKey === SCREEN_CONTROL_SETTINGS_VIEW ? (
		<ScreenControlSettings />
	) : embeddedAgentBridge ? (
		<AgentBridgePage onFindConnectors={model.onFindAgentConnectors} />
	) : embedded ? (
		isBrowserConsole ? (
			<div className="mx-auto w-full min-w-0 max-w-[800px] px-5 pt-6 pb-8 sm:px-8">
				<WorkspacePageHeader
					title={t("browserPage.title")}
					description={t("browserPage.description")}
					className="mb-6"
				/>
				<BrowserConnectionSettings />
				<div
					data-browser-settings-embedded=""
					className="[&_.browser-page]:h-auto [&_.browser-page]:overflow-visible [&_.browser-page]:bg-transparent [&_.browser-page-inner]:max-w-none [&_.browser-page-inner]:gap-6 [&_.browser-page-inner]:p-0 [&_[data-browser-extension]]:hidden [&_[data-browser-hero]]:hidden"
				>
					<PluginWorkspaceViewSurface
						key={`${embedded.pluginId}:${embedded.viewId}`}
						pluginId={embedded.pluginId}
						viewId={embedded.viewId}
						onMissing={model.onCloseEmbeddedView}
					/>
				</div>
			</div>
		) : (
			<PluginWorkspaceViewSurface
				key={`${embedded.pluginId}:${embedded.viewId}`}
				pluginId={embedded.pluginId}
				viewId={embedded.viewId}
				onMissing={model.onCloseEmbeddedView}
			/>
		)
	) : (
		<div key={activeTab} className="w-full min-h-0">
			<Content />
		</div>
	);

	return (
		<SettingsPageView
			content={
				<Suspense fallback={<p role="status" className="py-4 text-[13px] text-muted-foreground">{t("loading")}</p>}>
					{content}
				</Suspense>
			}
			contentSurfaceRootClassName={contentSurface?.rootClassName}
			fillContent={embeddedAgentBridge || (Boolean(embedded) && !isBrowserConsole)}
			model={model}
		/>
	);
}
