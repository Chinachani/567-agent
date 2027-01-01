import { api567StatusAtom } from "@domains/api567";
import type { ModelsConfigData } from "@preload/api.js";
import { isNonChatModelKey } from "@shared/lib/chat-model";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { confirmDialogAtom, remoteProvidersAtom } from "@shared/store/atoms";
import { localModelsConfigAtom, modelCatalog } from "@shared/store/model-catalog";
import { showToast } from "@shared/store/toast-atoms";
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api567RouteOrigin } from "../../../../shared/service-routes.js";
import { groupModelSettingsProviders, type ModelSettingsSource } from "./model-settings-source";
import { recordSettingsUsage } from "./recordSettingsUsage";

export type ProviderEntry = ModelsConfigData["providers"][string];
export type ModelEntry = NonNullable<ProviderEntry["models"]>[number];

export interface ProviderFormState {
	name: string;
	baseUrl: string;
	apiKey: string;
	api: string;
	headers: string;
	authHeader: boolean;
}

export interface ModelFormState {
	id: string;
	name: string;
	api: string;
	reasoning: boolean;
	reasoningLevels: string[];
	defaultReasoningLevel: string;
	input: string[];
	contextWindow: string;
	maxTokens: string;
}

export interface EditingModelState {
	provider: string;
	modelId: string;
}

/** 「从 /models 接口拉取」面板状态：某个 provider 拉到的模型 id 与勾选情况。 */
export interface FetchedModelsState {
	provider: string;
	models: string[];
	modelDefinitions?: ModelEntry[];
	selected: string[];
	error?: string;
}

type ModelsConfigUpdate = ModelsConfigData | ((current: ModelsConfigData) => ModelsConfigData | null);

export interface ModelsSettingsModel {
	config: ModelsConfigData | null;
	providerNames: string[];
	providerIdsBySource: Record<ModelSettingsSource, string[]>;
	expandedProvider: string | null;
	addingProvider: boolean;
	providerForm: ProviderFormState;
	editingProvider: string | null;
	addingModelFor: string | null;
	editingModel: EditingModelState | null;
	modelForm: ModelFormState;
	saving: boolean;
	modelSyncPending: boolean;
	onSyncLatestModels: () => Promise<void>;
	fetchingModelsFor: string | null;
	fetchedModels: FetchedModelsState | null;
	setProviderForm: React.Dispatch<React.SetStateAction<ProviderFormState>>;
	setModelForm: React.Dispatch<React.SetStateAction<ModelFormState>>;
	saveConfig: (newConfig: ModelsConfigUpdate) => Promise<boolean>;
	onStartAddProvider: () => void;
	onCancelAddProvider: () => void;
	onAddProvider: () => Promise<void>;
	onStartEditProvider: (name: string) => void;
	onCancelEditProvider: () => void;
	onUpdateProvider: (oldName: string) => Promise<void>;
	onDeleteProvider: (name: string) => Promise<void>;
	onDuplicateProvider: (name: string) => Promise<void>;
	onCopyProviderApiKey: (name: string) => Promise<void>;
	onToggleProvider: (name: string) => void;
	onStartAddModel: (providerName: string) => void;
	onCancelAddModel: () => void;
	onAddModel: (providerName: string) => Promise<void>;
	onStartEditModel: (providerName: string, modelId: string) => void;
	onCancelEditModel: () => void;
	onUpdateModel: (providerName: string, oldModelId: string) => Promise<void>;
	onDeleteModel: (providerName: string, modelId: string) => Promise<void>;
	onSetDefaultModel: (providerName: string, modelId: string) => Promise<void>;
	onChangeDefaultModel: (modelKey: string | null) => Promise<void>;
	onFetchProviderModels: (providerName: string) => Promise<void>;
	onToggleFetchedModel: (modelId: string) => void;
	onCancelFetchedModels: () => void;
	onApplyFetchedModels: (providerName: string) => Promise<void>;
}

export const API_OPTIONS = [
	"openai-responses",
	"openai-completions",
	"azure-openai-responses",
	"openai-codex-responses",
	"anthropic-messages",
	"bedrock-converse-stream",
	"google-generative-ai",
	"google-gemini-cli",
	"google-vertex",
	"nvidia-openai-responses",
	"qwen-openai-completions",
	"openai-completions-deepseek",
	"zai-openai-completions",
	"zhipu-openai-completions",
].map((api) => ({ value: api, label: api }));

/**
 * 模型级 API 类型下拉的选项：
 * - 空串表示「继承服务商」，是模型 api 未显式设置时的语义；
 * - `Api` 类型对自定义值开放，配置里可能出现内置列表之外的 api，
 *   保留当前值作为额外选项，避免打开表单就被下拉悄悄改写。
 */
export function buildModelApiOptions(currentApi: string, inheritLabel: string): { value: string; label: string }[] {
	const options = [{ value: "", label: inheritLabel }, ...API_OPTIONS];
	const current = currentApi.trim();
	if (current && !options.some((option) => option.value === current)) {
		options.push({ value: current, label: current });
	}
	return options;
}

export const INPUT_OPTIONS = [
	{ value: "text", label: "Text" },
	{ value: "image", label: "Image" },
];

export const CANDIDATE_REASONING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max", "none"];

export const emptyProvider: ProviderFormState = {
	name: "",
	baseUrl: "",
	apiKey: "",
	api: "openai-responses",
	headers: "",
	authHeader: false,
};

export const emptyModel: ModelFormState = {
	id: "",
	name: "",
	api: "",
	reasoning: false,
	reasoningLevels: [],
	defaultReasoningLevel: "",
	input: ["text"],
	contextWindow: "",
	maxTokens: "",
};

export function useModelsSettingsModel(): ModelsSettingsModel {
	const { t } = useTranslation("settings");
	const setConfirm = useSetAtom(confirmDialogAtom);
	const savingRef = useRef(false);
	const modelSyncPendingRef = useRef(false);
	// 与所有模型选择器共用同一份本地配置：这里保存后，已挂载的 popover 立刻同步。
	const config = useAtomValue(localModelsConfigAtom);
	const remoteProviders = useAtomValue(remoteProvidersAtom);
	const api567Status = useAtomValue(api567StatusAtom);
	const [expandedProvider, setExpandedProvider] = useState<string | null>(null);
	const [addingProvider, setAddingProvider] = useState(false);
	const [providerForm, setProviderForm] = useState<ProviderFormState>({ ...emptyProvider });
	const [editingProvider, setEditingProvider] = useState<string | null>(null);
	const [addingModelFor, setAddingModelFor] = useState<string | null>(null);
	const [editingModel, setEditingModel] = useState<EditingModelState | null>(null);
	const [modelForm, setModelForm] = useState<ModelFormState>({ ...emptyModel });
	const [saving, setSaving] = useState(false);
	const [modelSyncPending, setModelSyncPending] = useState(false);
	const [fetchingModelsFor, setFetchingModelsFor] = useState<string | null>(null);
	const [fetchedModels, setFetchedModels] = useState<FetchedModelsState | null>(null);

	useEffect(() => {
		void modelCatalog.revalidate({ sources: ["local"] });
		void window.agent567?.api567?.refreshGroupsInBackground?.().catch(() => undefined);
	}, []);

	const syncLatestModels = useCallback(async () => {
		if (modelSyncPendingRef.current) return;
		modelSyncPendingRef.current = true;
		setModelSyncPending(true);
		try {
			await waitForCommittedPaint();
			const { catalogSynced, groups } = await window.agent567.api567.syncLatestModels();
			if (groups !== "skipped") await modelCatalog.revalidate({ force: true, sources: ["local"] });
			const result = catalogSynced
				? ({ synced: "allSynced", failed: "groupsFailed", skipped: "catalogSynced" } as const)[groups]
				: groups === "synced"
					? "catalogFailed"
					: "failed";
			showToast({
				variant: catalogSynced && groups !== "failed" ? "success" : "error",
				message: t(`modelSettings.sync.${result}`),
			});
		} catch {
			showToast({ variant: "error", message: t("modelSettings.sync.failed") });
		} finally {
			modelSyncPendingRef.current = false;
			setModelSyncPending(false);
		}
	}, [t]);

	const saveConfig = useCallback(
		async (newConfig: ModelsConfigUpdate): Promise<boolean> => {
			if (savingRef.current) return false;
			savingRef.current = true;
			setSaving(true);
			try {
				const resolved =
					typeof newConfig === "function" ? newConfig(await window.agent567.models.get()) : newConfig;
				if (!resolved) return false;
				const invalidDefault =
					resolved.defaultModel && isNonChatModelKey(resolved.defaultModel, resolved, remoteProviders);
				await window.agent567.models.set(invalidDefault ? { ...resolved, defaultModel: undefined } : resolved);
				await modelCatalog.revalidate({ force: true, sources: ["local"] });
				return true;
			} catch {
				showToast({ variant: "error", message: t("modelSettingsFeedback.saveFailed") });
				return false;
			} finally {
				savingRef.current = false;
				setSaving(false);
			}
		},
		[remoteProviders, t],
	);

	const validModelForm = useCallback(
		(provider: ProviderEntry, previousId?: string) => {
			const duplicate = provider.models?.some(
				(model) => model.id === modelForm.id.trim() && model.id !== previousId,
			);
			const invalidLimit = [modelForm.contextWindow, modelForm.maxTokens].some(
				(value) => value.trim() !== "" && (!Number.isSafeInteger(Number(value)) || Number(value) <= 0),
			);
			if (duplicate || invalidLimit) {
				showToast({
					variant: "error",
					message: t(duplicate ? "modelSettingsFeedback.duplicateModel" : "modelSettingsFeedback.invalidLimit"),
				});
				return false;
			}
			return true;
		},
		[modelForm, t],
	);

	const providerFormToData = useCallback(() => {
		const headers = parseHeadersString(providerForm.headers);
		return {
			baseUrl: providerForm.baseUrl.trim() || undefined,
			apiKey: providerForm.apiKey.trim() || undefined,
			api: providerForm.api || undefined,
			headers,
			authHeader: providerForm.authHeader || undefined,
		};
	}, [providerForm]);

	const handleAddProvider = useCallback(async () => {
		if (!config || !providerForm.name.trim()) return;
		const name = providerForm.name.trim();
		if (Object.hasOwn(config.providers, name)) {
			showToast({ variant: "error", message: t("modelSettingsFeedback.duplicateProvider") });
			return;
		}
		if (
			!(await saveConfig({
				...config,
				providers: {
					...config.providers,
					[name]: {
						...providerFormToData(),
						models: [],
					},
				},
			}))
		)
			return;
		setAddingProvider(false);
		setProviderForm({ ...emptyProvider });
		setExpandedProvider(name);
		recordSettingsUsage({ tab: "models", action: "added", target: "provider", value: providerForm.api });
	}, [config, providerForm.api, providerForm.name, providerFormToData, saveConfig, t]);

	const handleUpdateProvider = useCallback(
		async (oldName: string) => {
			if (!config || !providerForm.name.trim()) return;
			const newProviders = { ...config.providers };
			const existing = newProviders[oldName];
			if (!existing) return;

			const nextName = providerForm.name.trim();
			if (oldName !== nextName && Object.hasOwn(config.providers, nextName)) {
				showToast({ variant: "error", message: t("modelSettingsFeedback.duplicateProvider") });
				return;
			}
			if (oldName !== nextName) {
				delete newProviders[oldName];
			}

			const providerData = providerFormToData();
			if (!providerData.apiKey && existing.apiKey) providerData.apiKey = existing.apiKey;
			newProviders[nextName] = {
				...existing,
				...providerData,
			};

			if (
				!(await saveConfig({
					...config,
					defaultModel: config.defaultModel?.startsWith(`${oldName}/`)
						? `${nextName}/${config.defaultModel.slice(oldName.length + 1)}`
						: config.defaultModel,
					providers: newProviders,
				}))
			)
				return;
			setEditingProvider(null);
			setProviderForm({ ...emptyProvider });
			if (oldName !== nextName) {
				setExpandedProvider(nextName);
			}
			recordSettingsUsage({ tab: "models", action: "updated", target: "provider", value: providerForm.api });
		},
		[config, providerForm.api, providerForm.name, providerFormToData, saveConfig, t],
	);

	const duplicateProvider = useCallback(
		async (name: string) => {
			if (savingRef.current) return;
			savingRef.current = true;
			setSaving(true);
			try {
				const copy = await window.agent567.models.duplicateProvider(name);
				await modelCatalog.revalidate({ force: true, sources: ["local"] });
				if (!editingProvider && !addingModelFor && !editingModel) setExpandedProvider(copy);
				showToast({ variant: "success", message: t("modelSettingsFeedback.copied", { name: copy }) });
			} catch {
				showToast({ variant: "error", message: t("modelSettingsFeedback.copyFailed") });
			} finally {
				savingRef.current = false;
				setSaving(false);
			}
		},
		[addingModelFor, editingModel, editingProvider, t],
	);

	const deleteProvider = useCallback(
		async (name: string) => {
			if (!config) return;
			const newProviders = { ...config.providers };
			delete newProviders[name];
			const defaultModel = config.defaultModel?.startsWith(`${name}/`) ? undefined : config.defaultModel;
			if (!(await saveConfig({ ...config, defaultModel, providers: newProviders }))) return;
			if (expandedProvider === name) setExpandedProvider(null);
			recordSettingsUsage({ tab: "models", action: "deleted", target: "provider" });
		},
		[config, expandedProvider, saveConfig],
	);

	const handleDeleteProvider = useCallback(
		async (name: string) => {
			setConfirm({
				title: t("modelSettingsFeedback.deleteProviderTitle"),
				message: t("modelSettingsFeedback.deleteProviderMessage", { name }),
				variant: "danger",
				onConfirm: () => {
					void deleteProvider(name);
				},
			});
		},
		[deleteProvider, setConfirm, t],
	);

	const startEditProvider = useCallback(
		(name: string) => {
			if (!config) return;
			const provider = config.providers[name];
			if (!provider) return;
			setProviderForm({
				name,
				baseUrl: provider.baseUrl || "",
				apiKey: "",
				api: provider.api || "openai-responses",
				headers: headersToString(provider.headers),
				authHeader: provider.authHeader ?? false,
			});
			setEditingProvider(name);
			setAddingProvider(false);
		},
		[config],
	);

	const handleCopyProviderApiKey = useCallback(
		async (name: string): Promise<void> => {
			try {
				const copied = await window.agent567.models.copyApiKey(name);
				showToast({
					variant: copied ? "success" : "error",
					message: t(copied ? "apiKeyCopied" : "apiKeyCopyFailed"),
				});
			} catch {
				showToast({ variant: "error", message: t("apiKeyCopyFailed") });
			}
		},
		[t],
	);

	const handleAddModel = useCallback(
		async (providerName: string) => {
			if (!config || !modelForm.id.trim()) return;
			const provider = config.providers[providerName];
			if (!provider || !validModelForm(provider)) return;
			const models = [...(provider.models || []), formToModelDef(modelForm)];
			if (
				!(await saveConfig({
					...config,
					providers: {
						...config.providers,
						[providerName]: { ...provider, models },
					},
				}))
			)
				return;
			setAddingModelFor(null);
			setModelForm({ ...emptyModel });
			recordSettingsUsage({
				tab: "models",
				action: "added",
				target: "model",
				value: modelForm.api || "provider-default",
			});
		},
		[config, modelForm, saveConfig, validModelForm],
	);

	const handleUpdateModel = useCallback(
		async (providerName: string, oldModelId: string) => {
			if (!config || !modelForm.id.trim()) return;
			const provider = config.providers[providerName];
			if (!provider || !validModelForm(provider, oldModelId)) return;
			const models = (provider.models || []).map((model) =>
				model.id === oldModelId ? formToModelDef(modelForm) : model,
			);
			const oldKey = `${providerName}/${oldModelId}`;
			const newKey = `${providerName}/${modelForm.id.trim()}`;
			if (
				!(await saveConfig({
					...config,
					defaultModel: config.defaultModel === oldKey ? newKey : config.defaultModel,
					providers: {
						...config.providers,
						[providerName]: { ...provider, models },
					},
				}))
			)
				return;
			setEditingModel(null);
			setModelForm({ ...emptyModel });
			recordSettingsUsage({
				tab: "models",
				action: "updated",
				target: "model",
				value: modelForm.api || "provider-default",
			});
		},
		[config, modelForm, saveConfig, validModelForm],
	);

	const deleteModel = useCallback(
		async (providerName: string, modelId: string) => {
			if (!config) return;
			const provider = config.providers[providerName];
			if (!provider) return;
			const models = (provider.models || []).filter((model) => model.id !== modelId);
			const modelKey = `${providerName}/${modelId}`;
			if (
				!(await saveConfig({
					...config,
					defaultModel: config.defaultModel === modelKey ? undefined : config.defaultModel,
					providers: {
						...config.providers,
						[providerName]: { ...provider, models },
					},
				}))
			)
				return;
			recordSettingsUsage({ tab: "models", action: "deleted", target: "model" });
		},
		[config, saveConfig],
	);

	const handleDeleteModel = useCallback(
		async (provider: string, model: string) => {
			setConfirm({
				title: t("modelSettingsFeedback.deleteModelTitle"),
				message: t("modelSettingsFeedback.deleteModelMessage", { model }),
				variant: "danger",
				onConfirm: () => {
					void deleteModel(provider, model);
				},
			});
		},
		[deleteModel, setConfirm, t],
	);

	const changeDefaultModel = useCallback(
		async (modelKey: string | null, toggle = false) => {
			let nextDefault: string | undefined;
			const saved = await saveConfig((current) => {
				nextDefault = toggle && current.defaultModel === modelKey ? undefined : (modelKey ?? undefined);
				if (nextDefault && isNonChatModelKey(nextDefault, current, remoteProviders)) return null;
				return { ...current, defaultModel: nextDefault };
			});
			if (!saved) return;
			recordSettingsUsage({ tab: "models", action: nextDefault ? "selected" : "reset", target: "default-model" });
		},
		[remoteProviders, saveConfig],
	);

	const startEditModel = useCallback(
		(providerName: string, modelId: string) => {
			if (!config) return;
			const provider = config.providers[providerName];
			if (!provider) return;
			const model = (provider.models || []).find((item) => item.id === modelId);
			if (!model) return;
			setModelForm(modelToForm(model));
			setEditingModel({ provider: providerName, modelId });
			setAddingModelFor(null);
		},
		[config],
	);

	const handleFetchProviderModels = useCallback(
		async (providerName: string) => {
			setFetchingModelsFor(providerName);
			try {
				const result = await window.agent567.models.fetchProviderModels(providerName);
				const existing = new Set((config?.providers[providerName]?.models || []).map((item) => item.id));
				setFetchedModels({
					provider: providerName,
					models: result.models,
					modelDefinitions: result.modelDefinitions,
					// 默认只勾选尚未添加的模型，避免重复项。
					selected: result.models.filter((id) => !existing.has(id)),
					error: result.error,
				});
			} catch {
				setFetchedModels({
					provider: providerName,
					models: [],
					selected: [],
					error: t("modelSettingsFeedback.fetchFailed"),
				});
			} finally {
				setFetchingModelsFor(null);
			}
		},
		[config, t],
	);

	const handleApplyFetchedModels = useCallback(
		async (providerName: string) => {
			if (!config || !fetchedModels || fetchedModels.provider !== providerName) return;
			const provider = config.providers[providerName];
			if (!provider) return;
			const existing = new Set((provider.models || []).map((item) => item.id));
			const added = fetchedModels.selected
				.filter((id) => !existing.has(id))
				.map((id) => fetchedModels.modelDefinitions?.find((model) => model.id === id) ?? { id });
			if (added.length === 0) {
				setFetchedModels(null);
				return;
			}
			if (
				!(await saveConfig({
					...config,
					providers: {
						...config.providers,
						[providerName]: { ...provider, models: [...(provider.models || []), ...added] },
					},
				}))
			)
				return;
			setFetchedModels(null);
			recordSettingsUsage({ tab: "models", action: "added", target: "model", value: "fetched" });
		},
		[config, fetchedModels, saveConfig],
	);

	const providerIdsBySource = useMemo(
		() =>
			groupModelSettingsProviders(config, [
				...(api567Status.serviceRoutes?.routes.map((route) => route.origin) ?? []),
				...(api567Status.serviceRoute ? [api567RouteOrigin(api567Status.serviceRoute)] : []),
			]),
		[config, api567Status.serviceRoutes, api567Status.serviceRoute],
	);

	return {
		config,
		providerNames: providerIdsBySource.local,
		providerIdsBySource,
		expandedProvider,
		addingProvider,
		providerForm,
		editingProvider,
		addingModelFor,
		editingModel,
		modelForm,
		saving,
		modelSyncPending,
		onSyncLatestModels: syncLatestModels,
		fetchingModelsFor,
		fetchedModels,
		setProviderForm,
		setModelForm,
		saveConfig,
		onStartAddProvider: () => {
			setAddingProvider(true);
			setEditingProvider(null);
			setProviderForm({ ...emptyProvider });
		},
		onCancelAddProvider: () => {
			setAddingProvider(false);
			setProviderForm({ ...emptyProvider });
		},
		onAddProvider: handleAddProvider,
		onStartEditProvider: startEditProvider,
		onCancelEditProvider: () => {
			setEditingProvider(null);
			setProviderForm({ ...emptyProvider });
		},
		onUpdateProvider: handleUpdateProvider,
		onDeleteProvider: handleDeleteProvider,
		onDuplicateProvider: duplicateProvider,
		onCopyProviderApiKey: handleCopyProviderApiKey,
		onToggleProvider: (name: string) => setExpandedProvider(expandedProvider === name ? null : name),
		onStartAddModel: (providerName: string) => {
			setAddingModelFor(providerName);
			setEditingModel(null);
			setModelForm({ ...emptyModel });
		},
		onCancelAddModel: () => {
			setAddingModelFor(null);
			setModelForm({ ...emptyModel });
		},
		onAddModel: handleAddModel,
		onStartEditModel: startEditModel,
		onCancelEditModel: () => {
			setEditingModel(null);
			setModelForm({ ...emptyModel });
		},
		onUpdateModel: handleUpdateModel,
		onDeleteModel: handleDeleteModel,
		onSetDefaultModel: (provider, modelId) => changeDefaultModel(`${provider}/${modelId}`, true),
		onChangeDefaultModel: changeDefaultModel,
		onFetchProviderModels: handleFetchProviderModels,
		onToggleFetchedModel: (modelId: string) =>
			setFetchedModels((prev) =>
				prev
					? {
							...prev,
							selected: prev.selected.includes(modelId)
								? prev.selected.filter((id) => id !== modelId)
								: [...prev.selected, modelId],
						}
					: prev,
			),
		onCancelFetchedModels: () => setFetchedModels(null),
		onApplyFetchedModels: handleApplyFetchedModels,
	};
}

function parseHeadersString(value: string): Record<string, string> | undefined {
	const lines = value
		.trim()
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length === 0) return undefined;
	return Object.fromEntries(
		lines.map((line) => {
			const idx = line.indexOf(":");
			return idx > 0 ? [line.slice(0, idx).trim(), line.slice(idx + 1).trim()] : [line, ""];
		}),
	);
}

function headersToString(headers?: Record<string, string>): string {
	if (!headers) return "";
	return Object.entries(headers)
		.map(([key, value]) => `${key}: ${value}`)
		.join("\n");
}

function modelToForm(model: ModelEntry): ModelFormState {
	return {
		id: model.id,
		name: model.name || "",
		api: model.api || "",
		reasoning: model.reasoning ?? false,
		reasoningLevels: model.reasoningLevels ?? [],
		defaultReasoningLevel: model.defaultReasoningLevel ?? "",
		input: model.input ?? ["text"],
		contextWindow: model.contextWindow != null ? String(model.contextWindow) : "",
		maxTokens: model.maxTokens != null ? String(model.maxTokens) : "",
	};
}

function formToModelDef(form: ModelFormState): ModelEntry {
	const model: ModelEntry = {
		id: form.id.trim(),
	};
	if (form.name.trim()) model.name = form.name.trim();
	if (form.api) model.api = form.api;
	if (form.reasoning) {
		model.reasoning = true;
		if (form.reasoningLevels.length > 0) {
			model.reasoningLevels = form.reasoningLevels;
			if (form.defaultReasoningLevel) model.defaultReasoningLevel = form.defaultReasoningLevel;
		}
	}
	if (form.input.length > 0) model.input = form.input;
	const contextWindow = Number(form.contextWindow.trim());
	if (contextWindow > 0) model.contextWindow = contextWindow;
	const maxTokens = Number(form.maxTokens.trim());
	if (maxTokens > 0) model.maxTokens = maxTokens;
	return model;
}
