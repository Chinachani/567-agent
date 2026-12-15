import type { ModelsConfigData } from "@preload/api";
import { isDrawingModelKey } from "@shared/lib/chat-model";
import { atom } from "jotai";

/**
 * 模型目录的两份共享状态。
 *
 * 单独成模块（只依赖 jotai）是为了让不需要 IPC/浏览器环境的模块也能引用它们，
 * 不被 auth-atoms 那条带副作用的依赖链拖进来。写入方统一是 model-catalog。
 */

/** 本地 models.json 的共享快照，null 表示尚未加载。 */
export const localModelsConfigAtom = atom<ModelsConfigData | null>(null);

/** 服务端下发的远程 provider catalog（567 Agent Go 等）。 */
export const remoteProvidersAtom = atom<Record<string, unknown>>({});

/** Keep the stored default for re-enabling, but never initialize a new session with a paused provider. */
export const selectableDefaultModelAtom = atom((get) => {
	const config = get(localModelsConfigAtom);
	const key = config?.defaultModel;
	if (!key || config?.providers[key.split("/")[0]]?.disabled) return null;
	return isDrawingModelKey(key, config, get(remoteProvidersAtom)) ? null : key;
});

export interface ModelCatalogSyncErrorState {
	readonly local: boolean;
	readonly remote: boolean;
	readonly message?: string;
}

/** 目录拉取失败状态；失败时保留上次缓存目录，仅用于在选择器内提示重试。 */
export const modelCatalogSyncErrorAtom = atom<ModelCatalogSyncErrorState>({
	local: false,
	remote: false,
});

/** Increment to request opening the active conversation/team model selector dropdown. */
export const openModelSelectorRequestAtom = atom(0);
