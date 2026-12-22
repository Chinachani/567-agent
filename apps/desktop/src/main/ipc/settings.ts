import { ipcMain, type WebContents } from "electron";
import {
	BROWSER_TARGETS_CHANNEL,
	isBrowserPreparationAction,
	isBrowserTargetId,
	PREPARE_BROWSER_TARGET_CHANNEL,
} from "../../shared/current-browser-connection.js";
import { MODEL_CONTEXT_SET_CHANNEL } from "../../shared/model-context.js";
import { isModelInferenceApi, MODEL_INFERENCE_API_SET_CHANNEL } from "../../shared/model-inference-api.js";
import { MODEL_REASONING_SET_CHANNEL } from "../../shared/model-reasoning.js";
import { readAgentSettingsDocument, updateAgentSettingsDocument } from "../agent-settings/settings-document-store.js";
import { getBrowserTargets, prepareBrowserTarget } from "../browser/browser-targets.js";
import { DEFAULT_SERVER_URL } from "../constants.js";
import { getDesktopModelSettingsService, startModelsConfigWatcher } from "../models/model-settings-host.js";
import {
	listPresetProviders,
	refreshPresetCatalog,
	refreshPresetModels,
	startPresetModelsAutoSync,
	syncAdoptedPresets,
} from "../models/presets/sync.js";
import { assertTrustedMainRenderer } from "./trusted-renderer.js";

export function readSettings(): Record<string, unknown> {
	return readAgentSettingsDocument();
}

/**
 * 锁内读-改-写 settings.json。所有「读出整份 → 改几个键 → 整份写回」都必须走这里。
 *
 * settings.json 是**跨进程**共享的：runtime-node 的 NodeScopedTextStorage 用
 * proper-lockfile 锁同一个文件，同机再跑一个客户端实例（dev + 打包版）也会写它。
 * 无锁的读-改-写之间被别的进程插一次写，就会整份覆盖回旧内容——落到 token 上
 * 就是把已经轮换掉的 serverRefreshToken 写回去，下次 refresh 出示的即是已撤销值，
 * 服务端按重放处理，用户直接掉登录。
 *
 * 用与 coding-agent 相同的库和锁文件（`<path>.lock`）才能真正互斥。
 * 文件尚不存在时不加锁（与 coding-agent 的处理一致）：此时没有别的内容可覆盖。
 */
export function updateSettings(mutate: (settings: Record<string, unknown>) => void): void {
	updateAgentSettingsDocument(mutate);
}

export function registerSettingsIpc(owner: WebContents): () => void {
	ipcMain.handle(BROWSER_TARGETS_CHANNEL, (event) => {
		assertTrustedMainRenderer(event, owner);
		return getBrowserTargets();
	});
	ipcMain.handle(PREPARE_BROWSER_TARGET_CHANNEL, (event, browser: unknown, action: unknown) => {
		assertTrustedMainRenderer(event, owner);
		if (!isBrowserTargetId(browser) || !isBrowserPreparationAction(action)) throw new Error("Invalid browser target");
		return prepareBrowserTarget(browser, action);
	});
	ipcMain.handle(MODEL_INFERENCE_API_SET_CHANNEL, (event, providerId: unknown, modelId: unknown, api: unknown) => {
		assertTrustedMainRenderer(event, owner);
		if (typeof providerId !== "string" || typeof modelId !== "string" || (api !== null && !isModelInferenceApi(api)))
			throw new Error("Invalid model inference settings");
		return getDesktopModelSettingsService().setInferenceApi(providerId, modelId, api);
	});
	ipcMain.handle(MODEL_REASONING_SET_CHANNEL, (event, providerId: unknown, modelId: unknown, settings: unknown) => {
		assertTrustedMainRenderer(event, owner);
		if (typeof providerId !== "string" || typeof modelId !== "string") throw new Error("Invalid model identity");
		return getDesktopModelSettingsService().setReasoning(providerId, modelId, settings);
	});
	ipcMain.handle(MODEL_CONTEXT_SET_CHANNEL, (event, providerId: unknown, modelId: unknown, capacity: unknown) => {
		assertTrustedMainRenderer(event, owner);
		if (
			typeof providerId !== "string" ||
			typeof modelId !== "string" ||
			(capacity !== null && typeof capacity !== "number")
		)
			throw new Error("Invalid model context settings");
		return getDesktopModelSettingsService().setContextWindow(providerId, modelId, capacity);
	});
	// 清理 settings.json 中残留的 serverUrl，现在统一由环境变量管理
	if ("serverUrl" in readSettings()) {
		updateSettings((settings) => {
			delete settings.serverUrl;
		});
	}

	ipcMain.handle("vetta:settings:get-server-url", (event) => {
		assertTrustedMainRenderer(event, owner);
		return DEFAULT_SERVER_URL;
	});

	// 预设服务商目录内置在客户端(见 ADR-0050);模型清单取自 models.dev 公共目录,免 key 可见。
	ipcMain.handle("vetta:models:list-presets", async (event) => {
		assertTrustedMainRenderer(event, owner);
		return listPresetProviders();
	});

	// 手动刷新某预设服务商的模型列表:只拉不写,由渲染层连同 key 一起落盘。
	ipcMain.handle(
		"vetta:models:refresh-preset-models",
		async (event, providerId: unknown, apiKey: unknown, baseUrl: unknown) => {
			assertTrustedMainRenderer(event, owner);
			if (typeof providerId !== "string" || !providerId.trim()) {
				return { models: [], error: { code: "unknown-provider", params: { provider: String(providerId) } } };
			}
			return refreshPresetModels(
				providerId.trim(),
				typeof apiKey === "string" ? apiKey : undefined,
				typeof baseUrl === "string" ? baseUrl : undefined,
			);
		},
	);

	ipcMain.handle("vetta:models:sync-adopted", (event) => {
		assertTrustedMainRenderer(event, owner);
		return syncAdoptedPresets();
	});

	// 手动刷新公共目录:清掉失败冷却强制重拉,错误原样回给渲染层。
	ipcMain.handle("vetta:models:refresh-preset-catalog", async (event) => {
		assertTrustedMainRenderer(event, owner);
		return refreshPresetCatalog();
	});

	// 启动时同步一次已启用预设服务商的模型列表,之后每 12 小时一次。
	// 即便用户从不打开设置页,ModelSelector 也能拿到上游最新模型。失败静默(保留本地快照)。
	const stopPresetAutoSync = startPresetModelsAutoSync();
	const stopModelsConfigWatcher = startModelsConfigWatcher();

	return () => {
		ipcMain.removeHandler(BROWSER_TARGETS_CHANNEL);
		ipcMain.removeHandler(PREPARE_BROWSER_TARGET_CHANNEL);
		ipcMain.removeHandler(MODEL_INFERENCE_API_SET_CHANNEL);
		ipcMain.removeHandler(MODEL_CONTEXT_SET_CHANNEL);
		ipcMain.removeHandler(MODEL_REASONING_SET_CHANNEL);
		stopPresetAutoSync();
		stopModelsConfigWatcher();
		ipcMain.removeHandler("vetta:models:sync-adopted");
		ipcMain.removeHandler("vetta:settings:get-server-url");
		ipcMain.removeHandler("vetta:models:list-presets");
		ipcMain.removeHandler("vetta:models:refresh-preset-catalog");
		ipcMain.removeHandler("vetta:models:refresh-preset-models");
	};
}
