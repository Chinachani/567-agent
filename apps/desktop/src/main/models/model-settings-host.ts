import { getOrCreateSharedModelRuntime, syncSharedModelRuntimeCredentials } from "../agent-runtime/host-services.js";
import { agentTeamExternalConditionChanges } from "../agent-teams/team-external-condition-channel.js";
import { getAppLogger } from "../logger.js";
import { getDesktopModelCredentialStore } from "./model-credential-store.js";
import {
	MODELS_CONFIG_PATH,
	ModelSettingsService,
	readModelsConfig,
	readModelsConfigFileSync,
	writeModelsConfig,
} from "./model-settings-service.js";
import { ModelsConfigWatcher } from "./models-config-watcher.js";

let desktopModelSettingsService: ModelSettingsService | undefined;
let modelsConfigWatcher: ModelsConfigWatcher | undefined;
const modelSettingsLog = getAppLogger("model-settings");
const modelSettingsChangedListeners = new Set<(providerIds: readonly string[]) => void>();

export function onDesktopModelSettingsChanged(listener: (providerIds: readonly string[]) => void): () => void {
	modelSettingsChangedListeners.add(listener);
	return () => modelSettingsChangedListeners.delete(listener);
}

export function getDesktopModelSettingsService(): ModelSettingsService {
	const credentials = getDesktopModelCredentialStore();
	if (!desktopModelSettingsService) {
		desktopModelSettingsService = new ModelSettingsService({
			readConfig: readModelsConfig,
			writeConfig: async (config) => {
				const written = writeModelsConfig(config);
				modelsConfigWatcher?.noteWritten(written);
			},
			credentials,
			refreshRegistry: async () => {
				const config = readModelsConfigFileSync();
				if (config) syncSharedModelRuntimeCredentials(credentials, config.providers);
				getOrCreateSharedModelRuntime().refresh();
			},
			onProviderAccessChanged: (providerIds) => {
				for (const provider of providerIds) {
					agentTeamExternalConditionChanges.publish({ category: "authentication", provider });
				}
			},
			onConfigChanged: (providerIds) => {
				for (const listener of modelSettingsChangedListeners) listener(providerIds);
			},
		});
		void desktopModelSettingsService.getConfig().catch((error) => {
			modelSettingsLog.warn("迁移模型凭据失败:", error);
		});
	}
	return desktopModelSettingsService;
}

/** 监听应用外的 models.json 改动，让模型列表和运行时不重启就刷新。 */
export function startModelsConfigWatcher(): () => void {
	const service = getDesktopModelSettingsService();
	modelsConfigWatcher ??= new ModelsConfigWatcher(MODELS_CONFIG_PATH, readModelsConfigFileSync, (providerIds) => {
		modelSettingsLog.info("models.json changed externally; reloading model settings", {
			providers: providerIds.length,
		});
		void service.reloadAfterExternalChange(providerIds).catch((error) => {
			modelSettingsLog.warn("Failed to reload external model config:", error);
		});
	});
	modelsConfigWatcher.start();
	return () => modelsConfigWatcher?.stop();
}
