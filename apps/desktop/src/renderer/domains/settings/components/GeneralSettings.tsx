import { findWorkspaceView } from "@domains/plugins/runtime/workspace-view-registry";
import { Button } from "@shared/components/ui/button";
import { pluginWorkspaceViewsAtom } from "@shared/store/atoms";
import { replayWorkspaceTour } from "@shared/tour/constants";
import { ModelCallLimitSettingsView, SettingRow, SettingSection } from "@vetta-org/theme-ui/settings";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { BrowserConnectionSettings } from "./BrowserConnectionSettings";
import { GeneralSettingsView } from "./GeneralSettingsView";
import { SessionMigrationSettings } from "./SessionMigrationSettings";
import { useGeneralSettingsModel } from "./useGeneralSettingsModel";
import { useModelCallLimitSettingsModel } from "./useModelCallLimitSettingsModel";

export function GeneralSettings(): JSX.Element {
	const model = useGeneralSettingsModel();
	const toolRoundLimit = useModelCallLimitSettingsModel("toolRoundLimit");
	const { t } = useTranslation("common");
	const workspaceViews = useAtomValue(pluginWorkspaceViewsAtom);
	const hasBrowserPluginView = Boolean(findWorkspaceView(workspaceViews, "browser", "console"));
	return (
		<div className="mx-auto w-full min-w-0 max-w-[800px] px-5 pt-6 pb-4 sm:px-8">
			<GeneralSettingsView model={model} />
			<ModelCallLimitSettingsView sectionId="general-tool-round-limit" model={toolRoundLimit} presets={[8]} />
			{!hasBrowserPluginView && <BrowserConnectionSettings />}
			<section aria-labelledby="general-help">
				<SettingSection section={{ id: "general-help" }} title={t("featureGuide.helpTitle")}>
					<SettingRow title={t("tour.title")} description={t("tour.settingsDescription")}>
						<Button type="button" size="sm" variant="outline" onClick={replayWorkspaceTour}>
							{t("tour.replay")}
						</Button>
					</SettingRow>
					<SettingRow
						title={model.labels.startAppGuide}
						description={model.labels.startAppGuideDescription}
						border={false}
					>
						<Button size="sm" variant="outline" onClick={model.actions.startAppGuide}>
							{model.labels.startAppGuideAction}
						</Button>
					</SettingRow>
				</SettingSection>
			</section>
			<SessionMigrationSettings />
		</div>
	);
}
