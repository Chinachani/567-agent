import type { ModelsConfigData } from "@preload/api";
import { isDrawingProvider } from "@shared/lib/chat-model";
import { localModelsConfigAtom, remoteProvidersAtom } from "@shared/store/atoms";
import { modelCatalog } from "@shared/store/model-catalog";
import { selectableDefaultModelAtom } from "@shared/store/model-catalog-atoms";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo } from "react";
import { modelOutputKind } from "../../../../shared/model-output-kind";

export interface ModelOption {
	provider: string;
	modelId: string;
	displayName: string;
	/** "provider/modelId" */
	key: string;
	/** Whether this model comes from the remote server */
	remote?: boolean;
	/** Tags from server config */
	tags?: string[];
	output?: string[];
	imageOnly?: boolean;
	retrievalOnly?: boolean;
	/** Whether this model supports image input */
	supportsImage?: boolean;
	/** 输入模态（text / image / …），模型详情里展示 */
	inputModalities?: string[];
	/** 上下文窗口（tokens） */
	contextWindow?: number;
	/** 最大输出（tokens） */
	maxTokens?: number;
	/** API type ("openai-completions" / "openai-responses" / ...), for reasoning preset fallback */
	api?: string;
	/** Whether the model is reasoning-capable */
	reasoning?: boolean;
	/** Configured reasoning levels; empty/undefined falls back to the api-type preset */
	reasoningLevels?: string[];
	/** Default reasoning level when the user has not chosen one */
	defaultReasoningLevel?: string;
	/** Per-model billing multipliers relative to the credit base (undefined for local BYOK) */
	multiplier?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

function flattenModels(config: ModelsConfigData, remote?: boolean): ModelOption[] {
	const result: ModelOption[] = [];
	for (const [provider, providerConfig] of Object.entries(config.providers)) {
		// 用户停用的服务商：保留配置与密钥，但不再出现在任何模型选择里。
		if (providerConfig.disabled) continue;
		const drawingGroup = isDrawingProvider(provider, providerConfig);
		for (const model of providerConfig.models ?? []) {
			const kind = modelOutputKind(model.id, model);
			const raw = model as Record<string, unknown>;
			const tags = Array.isArray(raw.tags) ? (raw.tags as string[]) : undefined;
			const overrideApi = providerConfig.modelOverrides?.[model.id]?.api;

			result.push({
				provider,
				modelId: model.id,
				displayName: model.name || model.id,
				key: `${provider}/${model.id}`,
				remote,
				tags,
				output: model.output,
				imageOnly: kind !== "retrieval" && (drawingGroup || kind === "image-only"),
				retrievalOnly: kind === "retrieval",
				supportsImage: model.input?.includes("image") ?? false,
				inputModalities: model.input?.length ? [...model.input] : undefined,
				contextWindow: model.contextWindow,
				maxTokens: model.maxTokens,
				api:
					typeof overrideApi === "string" ? overrideApi : (model.api ?? model.automaticApi ?? providerConfig.api),
				reasoning: model.reasoning,
				reasoningLevels: model.reasoningLevels,
				defaultReasoningLevel: model.defaultReasoningLevel,
				multiplier: (raw.multiplier as ModelOption["multiplier"]) ?? undefined,
			});
		}
	}
	return result;
}

export interface UseModelOptionsResult {
	config: ModelsConfigData | null;
	/** Merged local + remote options (local wins on duplicate key) */
	options: ModelOption[];
	/** Non-chat keys kept for invalidating previously selected chat models. */
	nonChatKeys: ReadonlySet<string>;
	/** Options grouped by provider, in insertion order */
	grouped: Map<string, ModelOption[]>;
	/** Configured default model key, if any */
	defaultKey: string | undefined;
	/** Resolve a provider's icon symbol (local config / remote provider) */
	iconFor: (provider: string) => string | undefined;
	/** Resolve a provider's display label for group headers */
	labelFor: (provider: string) => string;
}

/**
 * Shared loader for the model picker: reads local models.json + remote provider
 * catalog, merges them (local overrides remote on duplicate key) and exposes
 * grouping + provider label/icon helpers. Used by every model selector so the
 * option list and provider metadata stay consistent across the app.
 *
 * 两份数据都来自 modelCatalog 的共享 atom：目录变化（服务端增删模型、设置页
 * 保存本地 provider）会立刻反映到所有已挂载的选择器上，无需重启应用。
 */
export function useModelOptions(): UseModelOptionsResult {
	const remoteProviders = useAtomValue(remoteProvidersAtom);
	const config = useAtomValue(localModelsConfigAtom);

	// 挂载即校验一次；TTL 内命中缓存不会真的打接口，所以多个选择器同时挂载也只有一次请求。
	useEffect(() => {
		void modelCatalog.revalidate();
	}, []);

	const localModels = useMemo(() => (config ? flattenModels(config) : []), [config]);
	const remoteModels = useMemo(
		() =>
			Object.keys(remoteProviders).length > 0
				? flattenModels({ providers: remoteProviders as ModelsConfigData["providers"] }, true).filter(
						(model) => !config?.providers[model.provider]?.disabled,
					)
				: [],
		[remoteProviders, config],
	);

	const merged = useMemo(() => {
		const localKeys = new Set(localModels.map((m) => m.key));
		return [...localModels, ...remoteModels.filter((m) => !localKeys.has(m.key))];
	}, [localModels, remoteModels]);
	const nonChatKeys = useMemo(
		() => new Set(merged.filter((model) => model.imageOnly || model.retrievalOnly).map((model) => model.key)),
		[merged],
	);
	const options = useMemo(() => merged.filter((model) => !nonChatKeys.has(model.key)), [merged, nonChatKeys]);

	const grouped = useMemo(() => {
		const groups = new Map<string, ModelOption[]>();
		for (const m of options) {
			const list = groups.get(m.provider) ?? [];
			list.push(m);
			groups.set(m.provider, list);
		}
		return groups;
	}, [options]);

	const iconFor = useCallback(
		(provider: string): string | undefined => {
			const local = config?.providers[provider] as { icon?: string } | undefined;
			const remote = (remoteProviders as Record<string, { icon?: string }>)[provider];
			return local?.icon ?? remote?.icon;
		},
		[config, remoteProviders],
	);

	const labelFor = useCallback(
		(provider: string): string => {
			const local = config?.providers[provider] as { displayName?: string } | undefined;
			const remote = (remoteProviders as Record<string, { displayName?: string }>)[provider];
			const label = local?.displayName || remote?.displayName;
			if (provider === "agent567-go" || provider === "vetta-go") {
				if (!label || /^vetta[ -]go$/i.test(label.trim())) return "567 Agent Go";
			}
			return label || provider;
		},
		[config, remoteProviders],
	);

	const defaultKey = useAtomValue(selectableDefaultModelAtom) ?? undefined;

	return { config, options, nonChatKeys, grouped, defaultKey, iconFor, labelFor };
}
