export const MODEL_INFERENCE_API_SET_CHANNEL = "agent567:models:set-inference-api";
export type ModelInferenceApi = "openai-completions" | "openai-responses";

export function isModelInferenceApi(value: unknown): value is ModelInferenceApi {
	return value === "openai-completions" || value === "openai-responses";
}

export const DEFAULT_CHAT_INFERENCE_API: ModelInferenceApi = "openai-responses";

/**
 * Resolve the protocol shown by the model settings page when no model-level
 * override is present. Only supported protocols participate in this setting.
 * Unknown metadata must fall back to the provider and then the product default
 * instead of being presented as Chat Completions by accident.
 */
export function resolveAutomaticModelInferenceApi(modelApi: unknown, providerApi: unknown): ModelInferenceApi {
	if (isModelInferenceApi(modelApi)) return modelApi;
	if (isModelInferenceApi(providerApi)) return providerApi;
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
