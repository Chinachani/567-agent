import { createHash } from "node:crypto";
import {
	isImageOnlyGroup,
	isRetrievalModel,
	modelOutputKind,
	supportsConversation,
} from "../../shared/model-output-kind.js";
import { getBuiltinApi567Route } from "../../shared/service-routes.js";
import { combineModelMetadata } from "../models/model-context-metadata.js";
import type { ModelDefinition, ModelsConfig } from "../models/model-settings-service.js";

export const DEFAULT_IMAGE_MODEL = "gemini-3.1-flash-image";

const GROUP_PROVIDER_MAP: Record<string, string> = {
	"chat GPT 满血": "567api_gpt_full",
	"chat GPT pro": "567api_gpt_pro",
	"chat GPT 特价": "567api_gpt_sale",
	"chat GPT 备用": "567api_gpt_backup",
	"chat GPT 备用2": "567api_gpt_backup2",
	"Anthropic Claude_max": "567api_claude_max",
	"Anthropic Claude_kiro": "567api_claude_kiro",
	"Google Gemini": "567api_gemini",
	反重力Gemini: "567api_gemini_sale",
	deepseek官: "567api_deepseek",
	"xAI grok": "567api_grok",
	国模特价组1: "567api_domestic_1",
	国模特价组2: "567api_domestic_2",
	"国🥚": "567api_guodan",
	福利特价: "567api_welfare_sale",
	画图: "567api_image",
	画图模型: "567api_image_model",
};

export function getProviderIdForGroup(groupName: string): string {
	// Persisted provider IDs use the server's exact group name. Normalize only when choosing a default.
	if (Object.hasOwn(GROUP_PROVIDER_MAP, groupName)) return GROUP_PROVIDER_MAP[groupName];
	const asciiSlug = groupName
		.toLowerCase()
		.replace(/[^a-z0-9_-]/g, "")
		.slice(0, 16);
	if (asciiSlug.length >= 3) return `567api_${asciiSlug}`;
	const hash = createHash("md5").update(groupName).digest("hex").slice(0, 8);
	return `567api_${hash}`;
}

export function providerIdForGroupName(groupName: string): string {
	return !groupName || groupName === "默认分组" ? "567api" : getProviderIdForGroup(groupName);
}

const NON_CHAT =
	/whisper|tts|audio|realtime|-live-|moderation|transcribe|veo-|lyria|deep-research|computer-use|-character|livetranslate/i;

export function partitionGroupModels(groupName: string, models: ModelDefinition[], images: string[] = []) {
	const dedicated = isImageOnlyGroup(groupName);
	const imageIds = new Set(images.filter((id) => !isRetrievalModel(id)));
	const modelDefs = models.filter((model) => {
		const kind = modelOutputKind(model.id, model);
		if (kind === "retrieval") {
			imageIds.delete(model.id);
			return false;
		}
		const drawing = dedicated || kind === "image-only";
		if (drawing || kind === "text-and-image") imageIds.add(model.id);
		return !drawing && (kind === "text-and-image" || !NON_CHAT.test(model.id));
	});
	return { modelDefs, imageModelIds: [...imageIds] };
}

export function isGroupAvailable(
	available: Record<string, { desc: string; ratio: number }>,
	groupName: string,
): boolean {
	if (groupName === "默认分组") {
		return Object.hasOwn(available, "") || Object.hasOwn(available, "default") || Object.hasOwn(available, groupName);
	}
	return Object.hasOwn(available, groupName);
}

export function isManaged567Provider(
	providerId: string,
	provider: { baseUrl?: string; source?: string } | undefined,
	trustedOrigins: readonly string[],
): boolean {
	if (providerId !== "567api" && !providerId.startsWith("567api_")) return false;
	if (!provider || provider.source === "template") return false;
	if (provider.baseUrl !== undefined) {
		return getBuiltinApi567Route(provider.baseUrl, trustedOrigins) !== undefined;
	}
	return true;
}

export function mergeGroupModelsPreservingManualEdits(
	remoteModels: ModelDefinition[],
	existingModels: ModelDefinition[] | undefined,
): ModelDefinition[] {
	const existingById = new Map(existingModels?.map((model) => [model.id, model]));
	return remoteModels.map((remote) => {
		const existing = existingById.get(remote.id);
		// Explicit overrides live separately. Keep legacy custom fields and retain
		// previous metadata when a later response omits it.
		const model = combineModelMetadata(remote, existing);
		const retainContext =
			existing?.contextWindowSource === "manual" ||
			(existing?.contextWindowSource === "api" && remote.contextWindowSource !== "api");
		const supportedInput = model.input?.filter((item) => item === "text" || item === "image");
		return {
			...existing,
			...model,
			// Never inherit permission to send originals from an older listing.
			officeInput: remote.officeInput,
			gatewayApi: remote.gatewayApi,
			name: existing?.name && existing.name !== remote.id ? existing.name : model.name,
			api: existing?.api ?? remote.api,
			modelId: remote.modelId ?? existing?.modelId,
			cost: existing?.cost ?? remote.cost,
			input: supportedInput?.length ? supportedInput : ["text", "image"],
			...(retainContext && existing?.contextWindow !== undefined
				? { contextWindow: existing.contextWindow, contextWindowSource: existing.contextWindowSource }
				: {}),
		};
	});
}

export function isValidModelKeyInConfig(config: ModelsConfig, modelKey: string | undefined): boolean {
	if (!modelKey) return false;
	const slash = modelKey.indexOf("/");
	if (slash <= 0) return false;
	const providerId = modelKey.slice(0, slash);
	const provider = config.providers[providerId];
	if (!provider || provider.disabled || isImageOnlyGroup(providerId)) return false;
	const model = provider.models?.find((item) => item.id === modelKey.slice(slash + 1));
	return !!model && supportsConversation(model.id, model);
}

export function getAccountIdentityKey(session: {
	isLoggedIn: boolean;
	authType?: "access_token" | "account";
	loginUsername?: string;
	username?: string;
}): string {
	if (!session.isLoggedIn) return "";
	return `${session.authType ?? ""}:${session.loginUsername || session.username || ""}`;
}
