export const MODEL_INFERENCE_API_SET_CHANNEL = "agent567:models:set-inference-api";
export type ModelInferenceApi = "openai-completions" | "openai-responses";

export function isModelInferenceApi(value: unknown): value is ModelInferenceApi {
	return value === "openai-completions" || value === "openai-responses";
}

export const DEFAULT_CHAT_INFERENCE_API: ModelInferenceApi = "openai-responses";

// New API uses "openai" for Chat Completions. Compact is a separate endpoint.
export function gatewayInferenceApi(raw: Record<string, unknown>): ModelInferenceApi | undefined {
	const values = raw.supported_endpoint_types ?? raw.supportedEndpointTypes;
	if (!Array.isArray(values) || values.length > 16) return undefined;
	const endpoints = new Set<string>();
	for (const value of values) {
		if (typeof value !== "string" || value.length > 32) return undefined;
		endpoints.add(value.trim().toLowerCase());
	}
	const chat = endpoints.has("openai") || endpoints.has("openai-completions");
	const responses = endpoints.has("openai-response") || endpoints.has("openai-responses");
	if (chat === responses) return undefined;
	return chat ? "openai-completions" : "openai-responses";
}

// Match a model family, not a group label or a substring of an unrelated ID.
const CHAT_FAMILY =
	/(?:^|[^a-z0-9])(?:deep[-_ ]?seek|ds|(?:chat)?glm|qwen|kimi|moonshot|minimax)(?=$|[^a-z0-9]|v?[0-9])|深度求索|通义千问/i;

export function managedInferenceApi(model: {
	id: string;
	modelId?: string;
	gatewayApi?: string;
}): ModelInferenceApi | undefined {
	if (isModelInferenceApi(model.gatewayApi)) return model.gatewayApi;
	return CHAT_FAMILY.test(model.modelId?.trim() || model.id) ? "openai-completions" : undefined;
}

/**
 * Resolve the protocol shown by the model settings page when no model-level
 * override is present. Only supported protocols participate in this setting.
 * Unknown metadata must fall back to the provider and then the product default
 * instead of being presented as Chat Completions by accident.
 */
export function resolveAutomaticModelInferenceApi(modelApi: unknown, providerApi: unknown): ModelInferenceApi {
	if (isModelInferenceApi(modelApi)) return modelApi;
	if (isModelInferenceApi(providerApi)) return providerApi;
	if (
		providerApi === "openai-completions-deepseek" ||
		providerApi === "zai-openai-completions" ||
		providerApi === "qwen-openai-completions"
	)
		return "openai-completions";
	return DEFAULT_CHAT_INFERENCE_API;
}

// Used only during migration: older catalogs persisted this computed value on each model.
export function legacyManagedInferenceApi(modelId: string, group: string, fallback?: string): string {
	let name = group;
	try {
		name = decodeURIComponent(group);
	} catch {
		/* Keep a malformed legacy label readable. */
	}
	return /(?:^|[^a-z0-9])codex(?=$|[^a-z0-9])/i.test(`${modelId} ${name}`)
		? "openai-responses"
		: (fallback ?? "openai-completions");
}
