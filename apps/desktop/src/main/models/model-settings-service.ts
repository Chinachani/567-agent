import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getAgent567HomePath } from "@567agent/action-rpc";
import { atomicWriteJSON } from "@567agent/toolkit/atomic-write";
import type {
	ModelConfigSnapshot,
	ModelDefaultResult,
	ModelDefinitionDetail,
	ModelListResult,
	ModelProviderConfigSnapshot,
	ModelProviderDetail,
	ModelProviderUpsertData,
} from "@vetta-org/capability-sdk";
import { stripApi567DynamicHeaders } from "../../shared/api567/request-headers.js";
import { contextCapacity, type ModelContextSource, resolveModelContext } from "../../shared/model-context.js";
import {
	DEFAULT_CHAT_INFERENCE_API,
	isModelInferenceApi,
	legacyManagedInferenceApi,
	type ModelInferenceApi,
	managedInferenceApi,
} from "../../shared/model-inference-api.js";
import { parseModelReasoningOverride } from "../../shared/model-reasoning.js";
import { isMagpieBaseUrl } from "../../shared/preset-provider-url.js";
import { getBuiltinApi567Route } from "../../shared/service-routes.js";
import { isManaged567Provider } from "../567api/group-selection.js";
import { getApi567RouteStore } from "../567api/service-route-store.js";
import type { ModelCredentialStore } from "./model-credential-store.js";

export interface ModelsConfig {
	defaultModel?: string;
	providers: Record<string, ProviderConfig>;
}

export interface ProviderConfig {
	baseUrl?: string;
	apiKey?: string;
	/** Opaque reference to an API key held by the desktop credential vault. */
	credentialRef?: string;
	api?: string;
	managedChatProtocolVersion?: 1;
	headers?: Record<string, string>;
	authHeader?: boolean;
	displayName?: string;
	source?: "template";
	templateId?: string;
	icon?: string;
	/** 预设服务商模型列表最近一次从上游 /models 同步的时间(ISO)。 */
	modelsSyncedAt?: string;
	/** Keep credentials and settings when disabled; exclude from selectable models. */
	disabled?: boolean;
	models?: ModelDefinition[];
	modelOverrides?: Record<string, Record<string, unknown>>;
}

export interface ModelDefinition {
	id: string;
	modelId?: string;
	name?: string;
	api?: string;
	/** Single supported protocol reported by the group's current model listing. */
	gatewayApi?: ModelInferenceApi;
	/** Read-only projection for the settings UI. Never persisted as a user choice. */
	automaticApi?: ModelInferenceApi;
	reasoning?: boolean;
	reasoningLevels?: string[];
	defaultReasoningLevel?: string;
	input?: string[];
	officeInput?: boolean;
	output?: string[];
	contextWindow?: number;
	contextWindowSource?: ModelContextSource;
	maxTokens?: number;
	cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface ModelSettingsServiceOptions {
	readonly readConfig: () => Promise<ModelsConfig>;
	readonly refreshRegistry: () => Promise<void>;
	readonly writeConfig: (config: ModelsConfig) => Promise<void>;
	readonly credentials: ModelCredentialStore;
	/** Post-commit signal; observers must not receive credential values. */
	readonly onProviderAccessChanged?: (providerIds: readonly string[]) => void;
	/** Post-commit signal for model catalog consumers. */
	readonly onConfigChanged?: (providerIds: readonly string[]) => void;
}

export const MODELS_CONFIG_PATH = join(getAgent567HomePath(), "agent", "models.json");
const DEFAULT_MODELS_CONFIG: ModelsConfig = { providers: {} };
export const MASKED_MODEL_API_KEY = "***";

export function normalizeModelsConfig(
	config: ModelsConfig,
	selectedOrigin?: string,
	trustedOrigins?: readonly string[],
	view: "storage" | "runtime" | "renderer" = "storage",
): ModelsConfig {
	const next = { ...config } as ModelsConfig & {
		peripheralModel?: unknown;
		peripheralModelReasoningLevel?: unknown;
	};
	delete next.peripheralModel;
	delete next.peripheralModelReasoningLevel;
	const trusted =
		trustedOrigins ??
		(Object.keys(next.providers).some((id) => id === "567api" || id.startsWith("567api_"))
			? getApi567RouteStore().trustedOrigins
			: []);
	const origin =
		selectedOrigin ??
		(Object.entries(next.providers).some(
			([id, provider]) =>
				(id === "567api" || id.startsWith("567api_")) && getBuiltinApi567Route(provider.baseUrl, trusted),
		)
			? getApi567RouteStore().origin
			: undefined);
	// Older managed catalogs used family-name guesses. Keep their runtime budget
	// during upgrade, but do not present it as a verified model limit.
	next.providers = Object.fromEntries(
		Object.entries(next.providers).map(([id, provider]) => {
			const managed =
				(id === "567api" || id.startsWith("567api_")) && provider.headers?.["X-567-Group"] !== undefined;
			const routed =
				(id === "567api" || id.startsWith("567api_")) && getBuiltinApi567Route(provider.baseUrl, trusted);
			const preset567 =
				id === "567api" && provider.source === "template" && (provider.templateId ?? id) === "567api";
			const managedChat = routed && (preset567 || (managed && provider.source !== "template"));
			// The settings service can also receive an already-resolved plugin catalog.
			// Its custom fields and missing capacities must round-trip exactly.
			if (view === "renderer" && !managedChat) return [id, provider];
			const migrateProtocol = managedChat && provider.managedChatProtocolVersion !== 1;

			return [
				id,
				{
					...provider,
					...(managed ? { headers: stripApi567DynamicHeaders(provider.headers) } : {}),
					...(routed ? { baseUrl: `${origin}/v1` } : {}),
					...(managedChat
						? {
								managedChatProtocolVersion: 1 as const,
								...(preset567 && (!provider.icon || provider.icon === "openai") ? { icon: "agent567" } : {}),
								api:
									migrateProtocol && provider.api === "openai-completions"
										? DEFAULT_CHAT_INFERENCE_API
										: (provider.api ?? DEFAULT_CHAT_INFERENCE_API),
							}
						: {}),
					models: provider.models?.map((model) => {
						const normalized = managed
							? {
									...model,
									contextWindowSource: model.contextWindowSource ?? ("unknown" as const),
								}
							: { ...model };
						delete normalized.automaticApi;
						// User choices live in modelOverrides. Drop only the old computed model API;
						// leaving it here would mask subsequent changes to the provider's default.
						if (
							managed &&
							migrateProtocol &&
							normalized.api ===
								legacyManagedInferenceApi(model.id, provider.headers?.["X-567-Group"] ?? "", provider.api)
						)
							delete normalized.api;
						if (managedChat && !normalized.api && view !== "storage") {
							const automatic = managedInferenceApi(normalized);
							if (automatic) {
								if (view === "runtime") normalized.api = automatic;
								else normalized.automaticApi = automatic;
							}
						}
						const context = resolveModelContext(normalized);
						return context.capacity && context.source === "catalog"
							? { ...normalized, contextWindow: context.capacity, contextWindowSource: context.source }
							: normalized;
					}),
				},
			];
		}),
	);
	return next;
}

export function readModelsConfigSync(): ModelsConfig {
	return readModelsConfigFileSync() ?? { providers: {} };
}

export function parseModelsConfigDocument(raw: string): ModelsConfig {
	const parsed = JSON.parse(raw) as Partial<ModelsConfig>;
	if (!parsed?.providers || typeof parsed.providers !== "object" || Array.isArray(parsed.providers)) {
		throw new Error("Invalid model provider map");
	}
	if (parsed.defaultModel !== undefined && typeof parsed.defaultModel !== "string") {
		throw new Error("Invalid default model");
	}
	if (
		Object.values(parsed.providers).some(
			(provider) => !provider || typeof provider !== "object" || Array.isArray(provider),
		)
	) {
		throw new Error("Invalid model provider");
	}
	return { ...parsed, providers: parsed.providers };
}

/** An unreadable or incomplete external edit must not invalidate the loaded catalog. */
export function readModelsConfigFileSync(path = MODELS_CONFIG_PATH): ModelsConfig | null {
	try {
		return normalizeModelsConfig(parseModelsConfigDocument(readFileSync(path, "utf8")));
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? DEFAULT_MODELS_CONFIG : null;
	}
}

export async function readModelsConfig(): Promise<ModelsConfig> {
	return readModelsConfigSync();
}

export function writeModelsConfig(config: ModelsConfig): ModelsConfig {
	const normalized = normalizeModelsConfig(config);
	atomicWriteJSON(MODELS_CONFIG_PATH, normalized);
	return normalized;
}

function maskSecret(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	if (value.length === 0) return "";
	return MASKED_MODEL_API_KEY;
}

function redactRecordSecrets(
	record: Record<string, string> | undefined,
	secretKeys: readonly string[] = ["authorization", "api-key", "apikey", "x-api-key", "token", "secret", "password"],
): Record<string, string> | undefined {
	if (!record) return undefined;
	const next: Record<string, string> = {};
	for (const [key, value] of Object.entries(record)) {
		const lower = key.toLowerCase();
		next[key] = secretKeys.some((secretKey) => lower.includes(secretKey)) ? "***" : value;
	}
	return next;
}

function copyModel(model: ModelDefinition): ModelDefinitionDetail {
	return {
		id: model.id,
		...(model.modelId === undefined ? {} : { modelId: model.modelId }),
		...(model.name === undefined ? {} : { name: model.name }),
		...(model.api === undefined ? {} : { api: model.api }),
		...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
		...(model.reasoningLevels === undefined ? {} : { reasoningLevels: [...model.reasoningLevels] }),
		...(model.defaultReasoningLevel === undefined ? {} : { defaultReasoningLevel: model.defaultReasoningLevel }),
		...(model.input === undefined ? {} : { input: [...model.input] }),
		...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
		...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
		...(model.cost === undefined ? {} : { cost: { ...model.cost } }),
	};
}

function redactProvider(provider: ProviderConfig): ModelProviderConfigSnapshot {
	const apiKey = maskSecret(provider.apiKey);
	const headers = redactRecordSecrets(provider.headers);
	return {
		...(provider.baseUrl === undefined ? {} : { baseUrl: provider.baseUrl }),
		...(apiKey === undefined ? {} : { apiKey }),
		...(provider.api === undefined ? {} : { api: provider.api }),
		...(provider.displayName === undefined ? {} : { displayName: provider.displayName }),
		...(provider.authHeader === undefined ? {} : { authHeader: provider.authHeader }),
		...(headers === undefined ? {} : { headers }),
		...(provider.models === undefined ? {} : { models: provider.models.map(copyModel) }),
	};
}

/** 空模型列表表示该 provider 不枚举模型，任何 id 都算存在（与 assertModelKeyExists 一致）。 */
function modelKeyExists(providers: Record<string, ProviderConfig>, modelKey: string): boolean {
	const slash = modelKey.indexOf("/");
	if (slash <= 0) return false;
	const provider = providers[modelKey.slice(0, slash)];
	if (!provider) return false;
	const models = provider.models ?? [];
	return models.length === 0 || models.some((model) => model.id === modelKey.slice(slash + 1));
}

function assertModelKeyExists(config: ModelsConfig, modelKey: string, operation: string): void {
	const slash = modelKey.indexOf("/");
	if (slash <= 0) {
		throw new Error(
			`Refused operation "${operation}": invalid modelKey=${JSON.stringify(modelKey)}. Expected "provider/modelId".`,
		);
	}
	const providerId = modelKey.slice(0, slash);
	const modelId = modelKey.slice(slash + 1);
	const provider = config.providers[providerId];
	if (!provider) {
		throw new Error(
			`Refused operation "${operation}": model provider ${JSON.stringify(providerId)} not found. Call models.query list.`,
		);
	}
	const models = provider.models ?? [];
	if (models.length > 0 && !models.some((model) => model.id === modelId)) {
		throw new Error(
			`Refused operation "${operation}": model ${JSON.stringify(modelKey)} not found on provider ${JSON.stringify(providerId)}.`,
		);
	}
}

function assertSelectableModelKey(config: ModelsConfig, modelKey: string, operation: string): void {
	assertModelKeyExists(config, modelKey, operation);
	if (config.providers[modelKey.slice(0, modelKey.indexOf("/"))]?.disabled) {
		throw new Error(
			`Refused operation "${operation}": model provider is disabled. Enable it before selecting a model.`,
		);
	}
}

function cloneModelsConfig(config: ModelsConfig): ModelsConfig {
	return {
		...(config.defaultModel === undefined ? {} : { defaultModel: config.defaultModel }),
		providers: Object.fromEntries(
			Object.entries(config.providers).map(([id, provider]) => [
				id,
				{
					...provider,
					...(provider.headers === undefined ? {} : { headers: { ...provider.headers } }),
					...(provider.models === undefined ? {} : { models: provider.models.map((model) => ({ ...model })) }),
					...(provider.modelOverrides === undefined
						? {}
						: {
								modelOverrides: Object.fromEntries(
									Object.entries(provider.modelOverrides).map(([modelId, value]) => [modelId, { ...value }]),
								),
							}),
				},
			]),
		),
	};
}

function normalizeExternalApiKeySource(value: string): string | undefined {
	const trimmed = value.trim();
	if (/^![\s\S]+/.test(trimmed)) return trimmed;
	const envMatch = /^env:([A-Z_][A-Z0-9_]*)$/i.exec(trimmed);
	if (envMatch?.[1]) return envMatch[1];
	const commandMatch = /^cmd:([\s\S]+)$/i.exec(trimmed);
	if (commandMatch?.[1]) return `!${commandMatch[1]}`;
	if (/^[A-Z_][A-Z0-9_]*$/.test(trimmed)) return trimmed;
	return undefined;
}

function rendererConfig(config: ModelsConfig): ModelsConfig {
	const next = normalizeModelsConfig(cloneModelsConfig(config), undefined, undefined, "renderer");
	for (const provider of Object.values(next.providers)) {
		if (provider.credentialRef || (provider.apiKey && !normalizeExternalApiKeySource(provider.apiKey))) {
			provider.apiKey = MASKED_MODEL_API_KEY;
		}
	}
	return next;
}

function retainGatewayDeclarations(provider: ProviderConfig, current: ProviderConfig): void {
	if (!provider.models?.length) return;
	if (
		provider.source === "template" &&
		provider.modelsSyncedAt &&
		(!current.modelsSyncedAt || provider.modelsSyncedAt > current.modelsSyncedAt)
	)
		return;
	// Settings snapshots can predate a change in the route's accepted inputs or protocol.
	const latest = new Map(current.models?.map((model) => [model.id, model]));
	for (const model of provider.models) {
		const saved = latest.get(model.id);
		if (provider.baseUrl !== current.baseUrl || (saved && saved.modelId !== model.modelId)) {
			delete model.officeInput;
			delete model.gatewayApi;
		} else if (saved) {
			model.officeInput = saved.officeInput;
			model.gatewayApi = saved.gatewayApi;
		}
	}
}

type PersistInputMode = "renderer" | "resolved";

export class ModelSettingsService {
	private mutationQueue: Promise<void> = Promise.resolve();
	private legacyMigration: Promise<void> | undefined;

	constructor(private readonly options: ModelSettingsServiceOptions) {}

	async getConfig(): Promise<ModelsConfig> {
		await this.mutationQueue;
		await this.ensureLegacyCredentialsMigrated();
		return this.resolveCredentials(await this.options.readConfig());
	}

	async getRendererConfig(): Promise<ModelsConfig> {
		await this.mutationQueue;
		await this.ensureLegacyCredentialsMigrated();
		return rendererConfig(await this.options.readConfig());
	}

	/** Main-process only. IPC callers must not return this value to the renderer. */
	async getProviderApiKey(providerId: string): Promise<string | undefined> {
		return (await this.getConfig()).providers[providerId]?.apiKey;
	}

	/**
	 * Run a serialized read-modify-write against the latest on-disk models.json inside the mutation queue,
	 * so background refreshes cannot overwrite concurrent manual edits to other providers or overrides.
	 */
	async updateConfig(
		mutate: (current: ModelsConfig) => ModelsConfig | null | Promise<ModelsConfig | null>,
	): Promise<boolean> {
		return this.runMutation(async () => {
			await this.ensureLegacyCredentialsMigrated();
			const current = await this.options.readConfig();
			const resolved = this.resolveCredentials(current);
			const next = await mutate(resolved);
			if (!next) return false;
			await this.persist(next, current, "resolved");
			return true;
		});
	}

	/**
	 * models.json 被应用外程序改过（如 Magpie 在 Agents 页接入或断开 567 Agent）之后调用：
	 * 不写盘，只让运行时重读并通知目录和权限状态刷新。
	 */
	async reloadAfterExternalChange(providerIds: readonly string[]): Promise<void> {
		await this.runMutation(async () => {
			await this.ensureLegacyCredentialsMigrated();
			await this.options.refreshRegistry();
			this.notifyProviderAccessChanged(providerIds);
			this.options.onConfigChanged?.(providerIds);
		});
	}

	/** Duplicate inside the queue so two windows cannot claim the same provider or vault slot. */
	async duplicateProvider(providerId: string): Promise<string> {
		return this.runMutation(async () => {
			await this.ensureLegacyCredentialsMigrated();
			const current = await this.options.readConfig();
			if (!Object.hasOwn(current.providers, providerId)) throw new Error("Unknown model provider");
			const source = current.providers[providerId];
			const managed =
				(providerId === "567api" || providerId.startsWith("567api_")) &&
				isManaged567Provider(providerId, source, getApi567RouteStore().trustedOrigins);
			if (source.source === "template" || managed) {
				throw new Error("Only local model providers can be duplicated");
			}
			const copy = structuredClone(this.resolveProvider(source));
			if (copy.credentialRef && !copy.apiKey) throw new Error("Model credential unavailable");
			delete copy.credentialRef;
			const ids = new Set(Object.keys(current.providers).map((id) => id.toLowerCase()));
			const base = `${providerId}-copy`;
			let id = base;
			for (let suffix = 2; ids.has(id.toLowerCase()); suffix++) id = `${base}-${suffix}`;
			if (copy.displayName) copy.displayName = id;
			await this.persist({ ...current, providers: { ...current.providers, [id]: copy } }, current, "resolved");
			return id;
		});
	}

	async replaceConfig(config: ModelsConfig): Promise<void> {
		await this.runMutation(async () => {
			await this.ensureLegacyCredentialsMigrated();
			await this.persist(config, await this.options.readConfig(), "renderer");
		});
	}

	/** Only publish a fetched preset list if it still belongs to the same enabled account. */
	async applyPresetModelLists(
		snapshot: ModelsConfig,
		lists: Array<{ id: string; models: ModelDefinition[] }>,
	): Promise<void> {
		if (!lists.length) return;
		await this.runMutation(async () => {
			const current = await this.options.readConfig();
			const next = cloneModelsConfig(current);
			const syncedAt = new Date().toISOString();
			let changed = false;
			for (const { id, models } of lists) {
				const before = snapshot.providers[id];
				const provider = next.providers[id];
				if (!before || !provider || provider.source !== "template" || provider.disabled || !models.length) continue;
				if (
					before.templateId !== provider.templateId ||
					before.baseUrl !== provider.baseUrl ||
					before.apiKey !== this.resolveProvider(provider).apiKey ||
					before.modelsSyncedAt !== provider.modelsSyncedAt ||
					!isDeepStrictEqual(before.models, provider.models) ||
					isDeepStrictEqual(models, provider.models)
				)
					continue;
				provider.models = models;
				provider.modelsSyncedAt = syncedAt;
				changed = true;
			}
			if (changed) await this.persist(next, current, "resolved");
		});
	}

	async setReasoning(providerId: string, modelId: string, value: unknown): Promise<void> {
		const settings = parseModelReasoningOverride(value);
		await this.updateModelOverride(providerId, modelId, (override) => {
			delete override.reasoning;
			delete override.reasoningLevels;
			delete override.defaultReasoningLevel;
			if (settings) Object.assign(override, settings);
		});
	}

	async setContextWindow(providerId: string, modelId: string, capacity: number | null): Promise<void> {
		if (capacity !== null && contextCapacity(capacity) === undefined) throw new Error("Invalid context window");
		await this.updateModelOverride(providerId, modelId, (override) => {
			if (capacity === null) delete override.contextWindow;
			else override.contextWindow = capacity;
		});
	}

	async setInferenceApi(providerId: string, modelId: string, api: ModelInferenceApi | null): Promise<void> {
		if (api !== null && !isModelInferenceApi(api)) throw new Error("Invalid inference protocol");
		await this.updateModelOverride(providerId, modelId, (override) => {
			if (api === null) delete override.api;
			else override.api = api;
		});
	}

	private async updateModelOverride(
		providerId: string,
		modelId: string,
		mutate: (override: Record<string, unknown>) => void,
	): Promise<void> {
		await this.runMutation(async () => {
			const current = await this.options.readConfig();
			if (!Object.hasOwn(current.providers, providerId)) throw new Error("Model provider not found");
			assertModelKeyExists(current, `${providerId}/${modelId}`, "set-model-override");
			const next = cloneModelsConfig(current);
			const provider = next.providers[providerId];
			const overrides = new Map(Object.entries(provider.modelOverrides ?? {}));
			const override = { ...overrides.get(modelId) };
			mutate(override);
			if (Object.keys(override).length === 0) overrides.delete(modelId);
			else overrides.set(modelId, override);
			provider.modelOverrides = Object.fromEntries(overrides);
			await this.persist(next, current, "resolved");
		});
	}

	async list(): Promise<ModelListResult> {
		const config = normalizeModelsConfig(await this.getConfig(), undefined, undefined, "runtime");
		return {
			defaultModel:
				config.defaultModel && !config.providers[config.defaultModel.split("/")[0]]?.disabled
					? config.defaultModel
					: null,
			providers: Object.entries(config.providers)
				.filter(([, provider]) => !provider.disabled)
				.map(([id, provider]) => ({
					id,
					displayName: provider.displayName ?? id,
					...(provider.baseUrl === undefined ? {} : { baseUrl: provider.baseUrl }),
					...(provider.api === undefined ? {} : { api: provider.api }),
					hasApiKey: Boolean(provider.apiKey),
					...(provider.icon === undefined ? {} : { icon: provider.icon }),
					modelCount: provider.models?.length ?? 0,
					models: (provider.models ?? []).map((model) => {
						const override = provider.modelOverrides?.[model.id]?.api;
						const api = typeof override === "string" ? override : model.api;
						return {
							id: model.id,
							...(model.name === undefined ? {} : { name: model.name }),
							...(api === undefined ? {} : { api }),
							...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
						};
					}),
				})),
		};
	}

	async getSanitizedConfig(): Promise<ModelConfigSnapshot> {
		const config = await this.getConfig();
		const providers: Record<string, ModelProviderConfigSnapshot> = {};
		for (const [id, provider] of Object.entries(config.providers)) providers[id] = redactProvider(provider);
		return {
			...(config.defaultModel === undefined ? {} : { defaultModel: config.defaultModel }),
			providers,
		};
	}

	async getSanitizedProvider(providerId: string): Promise<ModelProviderDetail> {
		const config = await this.getConfig();
		const provider = config.providers[providerId];
		if (!provider) throw new Error(`Provider not found: ${providerId}`);
		return { provider: providerId, ...redactProvider(provider) };
	}

	async validateModelKey(modelKey: string, operation = "set-default"): Promise<void> {
		assertSelectableModelKey(await this.getConfig(), modelKey, operation);
	}

	async setDefault(modelKey: string): Promise<ModelDefaultResult> {
		return this.runMutation(async () => {
			await this.ensureLegacyCredentialsMigrated();
			const config = await this.options.readConfig();
			assertSelectableModelKey(config, modelKey, "set-default");
			await this.persist({ ...config, defaultModel: modelKey }, config, "resolved");
			return { defaultModel: modelKey };
		});
	}

	async upsertProvider(providerId: string, data: ModelProviderUpsertData): Promise<ModelProviderConfigSnapshot> {
		return this.runMutation(async () => {
			await this.ensureLegacyCredentialsMigrated();
			const config = await this.options.readConfig();
			const existing = config.providers[providerId] ?? {};
			const next: ProviderConfig = { ...existing };
			if (data.baseUrl !== undefined) next.baseUrl = data.baseUrl;
			if (data.apiKey !== undefined) next.apiKey = data.apiKey;
			if (data.api !== undefined) next.api = data.api;
			if (data.displayName !== undefined) next.displayName = data.displayName;
			if (data.authHeader !== undefined) next.authHeader = data.authHeader;
			if (data.headers !== undefined) next.headers = { ...data.headers };
			if (data.models !== undefined) next.models = data.models.map((model) => ({ ...model }));
			const persisted = await this.persist(
				{ ...config, providers: { ...config.providers, [providerId]: next } },
				config,
				"resolved",
			);
			return redactProvider(this.resolveProvider(persisted.providers[providerId] ?? {}));
		});
	}

	async removeProvider(providerId: string): Promise<void> {
		await this.runMutation(async () => {
			await this.ensureLegacyCredentialsMigrated();
			const config = await this.options.readConfig();
			if (!config.providers[providerId]) return;
			const providers = { ...config.providers };
			delete providers[providerId];
			const next = { ...config, providers };
			if (next.defaultModel?.startsWith(`${providerId}/`)) delete next.defaultModel;
			await this.persist(next, config, "resolved");
		});
	}

	async replaceOwnedProviders(owner: string, providers: Record<string, ModelProviderUpsertData>): Promise<void> {
		const prefix = `${owner}.`;
		await this.runMutation(async () => {
			await this.ensureLegacyCredentialsMigrated();
			const config = await this.options.readConfig();
			const nextProviders: Record<string, ProviderConfig> = {};
			for (const [providerId, provider] of Object.entries(config.providers)) {
				if (!providerId.startsWith(prefix)) nextProviders[providerId] = provider;
			}
			for (const [localProviderId, data] of Object.entries(providers)) {
				const providerId = `${owner}.${localProviderId}`;
				if (!providerId.startsWith(prefix)) throw new Error("Owned provider escaped its plugin namespace");
				nextProviders[providerId] = {
					...(data.baseUrl === undefined ? {} : { baseUrl: data.baseUrl }),
					...(data.apiKey === undefined ? {} : { apiKey: data.apiKey }),
					...(data.api === undefined ? {} : { api: data.api }),
					...(data.displayName === undefined ? {} : { displayName: data.displayName }),
					...(data.authHeader === undefined ? {} : { authHeader: data.authHeader }),
					...(data.headers === undefined ? {} : { headers: { ...data.headers } }),
					...(data.models === undefined ? {} : { models: data.models.map((model) => ({ ...model })) }),
				};
			}
			const next = { ...config, providers: nextProviders };
			// 只在默认模型确实随本次替换消失时才清除。插件几乎每次刷新都会重发同一批
			// 模型，无条件清除会让用户选中的默认模型在每次重启后被悄悄重置。
			if (next.defaultModel?.startsWith(prefix) && !modelKeyExists(nextProviders, next.defaultModel)) {
				delete next.defaultModel;
			}
			await this.persist(next, config, "resolved");
		});
	}

	/**
	 * 插件读回自己已发布的 providers，键为去掉 `<owner>.` 前缀的局部 id。
	 *
	 * 没有读回能力，插件每次写入都只能从零重建「全部真相」；而它的上游数据源往往
	 * 是最终一致的，于是「这一次还没读到」会被写成「用户没有这个模型了」。能读回，
	 * 插件才能做增量对账——让删除必须有正向证据，而不是靠时序运气。
	 */
	async listOwnedProviders(owner: string): Promise<Record<string, ModelProviderConfigSnapshot>> {
		await this.mutationQueue;
		await this.ensureLegacyCredentialsMigrated();
		const prefix = `${owner}.`;
		const config = await this.options.readConfig();
		return Object.fromEntries(
			Object.entries(config.providers)
				.filter(([providerId]) => providerId.startsWith(prefix))
				.map(([providerId, provider]) => [providerId.slice(prefix.length), redactProvider(provider)]),
		);
	}

	private async persist(config: ModelsConfig, current: ModelsConfig, mode: PersistInputMode): Promise<ModelsConfig> {
		for (const [id, provider] of Object.entries(config.providers)) {
			if (
				provider.source === "template" &&
				(provider.templateId ?? id) === "magpie" &&
				(!provider.baseUrl || !isMagpieBaseUrl(provider.baseUrl))
			) {
				throw new Error("Invalid Magpie preset address");
			}
		}
		const persisted = cloneModelsConfig(config);
		const writes = new Map<string, string>();
		const nextRefs = new Map<string, string>();
		const credentialWriteProviders = new Set<string>();

		for (const [providerId, provider] of Object.entries(persisted.providers)) {
			const currentProvider = current.providers[providerId];
			for (const model of provider.models ?? []) delete model.automaticApi;
			if (mode === "renderer" && currentProvider) {
				retainGatewayDeclarations(provider, currentProvider);
				// Parameter overrides have narrow serialized mutations of their own.
				// A slower catalog refresh must not overwrite a newer save or revive a
				// manual value after the user has restored automatic detection.
				const overrides = new Map(
					Object.entries(provider.modelOverrides ?? {}).map(([id, value]) => {
						const next = { ...value };
						delete next.contextWindow;
						delete next.api;
						delete next.reasoning;
						delete next.reasoningLevels;
						delete next.defaultReasoningLevel;
						return [id, next] as const;
					}),
				);
				for (const [id, value] of Object.entries(currentProvider.modelOverrides ?? {})) {
					for (const field of ["reasoning", "reasoningLevels", "defaultReasoningLevel"]) {
						if (value[field] !== undefined) overrides.set(id, { ...overrides.get(id), [field]: value[field] });
					}
					if (typeof value.api === "string" && value.api.trim())
						overrides.set(id, { ...overrides.get(id), api: value.api });
					if (contextCapacity(value.contextWindow) !== undefined)
						overrides.set(id, { ...overrides.get(id), contextWindow: value.contextWindow });
				}
				provider.modelOverrides = Object.fromEntries(
					[...overrides].filter(([, value]) => Object.keys(value).length > 0),
				);
			}
			const value = provider.apiKey;
			const currentRef = provider.credentialRef ?? currentProvider?.credentialRef;

			if (mode === "renderer" && value === MASKED_MODEL_API_KEY) {
				if (currentRef) {
					provider.credentialRef = currentRef;
					delete provider.apiKey;
					this.registerCredentialRef(nextRefs, currentRef, providerId);
				} else if (currentProvider?.apiKey) {
					provider.apiKey = currentProvider.apiKey;
				} else {
					delete provider.apiKey;
				}
				continue;
			}

			if (value === undefined) {
				if (mode === "resolved" && currentRef) {
					provider.credentialRef = currentRef;
					this.registerCredentialRef(nextRefs, currentRef, providerId);
				} else {
					delete provider.credentialRef;
				}
				continue;
			}

			const externalSource = normalizeExternalApiKeySource(value);
			if (externalSource) {
				provider.apiKey = externalSource;
				delete provider.credentialRef;
				continue;
			}

			if (!this.options.credentials.isAvailable() && !currentRef && currentProvider?.apiKey === value) {
				provider.apiKey = value;
				continue;
			}

			const credentialRef = currentRef ?? randomUUID();
			provider.credentialRef = credentialRef;
			delete provider.apiKey;
			if (!currentRef || this.options.credentials.get(currentRef) !== value) {
				writes.set(credentialRef, value);
				credentialWriteProviders.add(providerId);
			}
			this.registerCredentialRef(nextRefs, credentialRef, providerId);
		}

		const currentRefs = new Set(
			Object.values(current.providers)
				.map((provider) => provider.credentialRef)
				.filter((value): value is string => Boolean(value)),
		);
		const removals = [...currentRefs].filter((credentialRef) => !nextRefs.has(credentialRef));
		const affectedRefs = new Set([...writes.keys(), ...removals]);
		const snapshots = new Map<string, string | undefined>();
		for (const credentialRef of affectedRefs) {
			snapshots.set(credentialRef, this.options.credentials.get(credentialRef));
		}

		try {
			for (const [credentialRef, value] of writes) this.options.credentials.set(credentialRef, value);
			for (const credentialRef of removals) this.options.credentials.remove(credentialRef);
			await this.options.writeConfig(persisted);
		} catch (error) {
			this.restoreCredentials(snapshots);
			throw error;
		}
		await this.options.refreshRegistry();
		const accessChangedProviders = Object.keys(persisted.providers).filter(
			(providerId) =>
				credentialWriteProviders.has(providerId) ||
				!sameProviderAccess(current.providers[providerId], persisted.providers[providerId]),
		);
		if (accessChangedProviders.length > 0) this.notifyProviderAccessChanged(accessChangedProviders);
		this.options.onConfigChanged?.(Object.keys(persisted.providers));
		return persisted;
	}

	private resolveCredentials(config: ModelsConfig): ModelsConfig {
		const resolved = cloneModelsConfig(config);
		for (const provider of Object.values(resolved.providers)) {
			if (!provider.credentialRef) continue;
			const apiKey = this.options.credentials.get(provider.credentialRef);
			if (apiKey !== undefined) provider.apiKey = apiKey;
		}
		return resolved;
	}

	private resolveProvider(provider: ProviderConfig): ProviderConfig {
		if (!provider.credentialRef) return { ...provider };
		const apiKey = this.options.credentials.get(provider.credentialRef);
		return { ...provider, ...(apiKey === undefined ? {} : { apiKey }) };
	}

	private ensureLegacyCredentialsMigrated(): Promise<void> {
		if (!this.options.credentials.isAvailable()) return Promise.resolve();
		this.legacyMigration ??= this.migrateLegacyCredentials().catch((error) => {
			this.legacyMigration = undefined;
			throw error;
		});
		return this.legacyMigration;
	}

	private async migrateLegacyCredentials(): Promise<void> {
		const config = await this.options.readConfig();
		const migrated = cloneModelsConfig(config);
		const snapshots = new Map<string, string | undefined>();
		let changed = false;
		const changedProviderIds: string[] = [];
		try {
			for (const [providerId, provider] of Object.entries(migrated.providers)) {
				if (!provider.apiKey) continue;
				const externalSource = normalizeExternalApiKeySource(provider.apiKey);
				if (externalSource) {
					if (provider.apiKey !== externalSource || provider.credentialRef !== undefined) changed = true;
					provider.apiKey = externalSource;
					delete provider.credentialRef;
					continue;
				}
				const credentialRef = provider.credentialRef ?? randomUUID();
				snapshots.set(credentialRef, this.options.credentials.get(credentialRef));
				this.options.credentials.set(credentialRef, provider.apiKey);
				provider.credentialRef = credentialRef;
				delete provider.apiKey;
				changed = true;
				changedProviderIds.push(providerId);
			}
			if (!changed) return;
			await this.options.writeConfig(migrated);
		} catch (error) {
			this.restoreCredentials(snapshots);
			throw error;
		}
		await this.options.refreshRegistry();
		this.notifyProviderAccessChanged(changedProviderIds);
	}

	private notifyProviderAccessChanged(providerIds: readonly string[]): void {
		try {
			this.options.onProviderAccessChanged?.(providerIds);
		} catch {
			// Configuration is already committed; an optional wake-up observer cannot roll it back.
		}
	}

	private registerCredentialRef(refs: Map<string, string>, credentialRef: string, providerId: string): void {
		const duplicateOwner = refs.get(credentialRef);
		if (duplicateOwner && duplicateOwner !== providerId) {
			throw new Error("A model credential cannot be shared by multiple providers");
		}
		refs.set(credentialRef, providerId);
	}

	private restoreCredentials(snapshots: ReadonlyMap<string, string | undefined>): void {
		for (const [credentialRef, value] of snapshots) {
			try {
				if (value === undefined) this.options.credentials.remove(credentialRef);
				else this.options.credentials.set(credentialRef, value);
			} catch {
				// Preserve the original persistence error. A later migration can reconcile orphaned encrypted records.
			}
		}
	}

	private runMutation<Result>(mutation: () => Promise<Result>): Promise<Result> {
		const result = this.mutationQueue.then(mutation, mutation);
		this.mutationQueue = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}
}

function sameProviderAccess(left: ProviderConfig | undefined, right: ProviderConfig | undefined): boolean {
	if (!left || !right) return left === right;
	return (
		left.baseUrl === right.baseUrl &&
		left.apiKey === right.apiKey &&
		left.credentialRef === right.credentialRef &&
		left.api === right.api &&
		left.authHeader === right.authHeader &&
		sameStringRecord(left.headers, right.headers)
	);
}

function sameStringRecord(
	left: Readonly<Record<string, string>> | undefined,
	right: Readonly<Record<string, string>> | undefined,
): boolean {
	const leftEntries = Object.entries(left ?? {}).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey));
	const rightEntries = Object.entries(right ?? {}).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey));
	return (
		leftEntries.length === rightEntries.length &&
		leftEntries.every(([key, value], index) => key === rightEntries[index]?.[0] && value === rightEntries[index]?.[1])
	);
}
