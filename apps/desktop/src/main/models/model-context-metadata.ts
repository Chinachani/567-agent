import { parseModelContext } from "../../shared/model-context.js";
import { gatewayInferenceApi } from "../../shared/model-inference-api.js";
import { isRetrievalPurpose } from "../../shared/model-output-kind.js";
import type { ModelDefinition } from "./model-settings-service.js";
import { parseOfficeInput, parseProviderOutput, parseProviderReasoning } from "./parse-provider-models.js";

export function parseModelList(value: unknown): ModelDefinition[] {
	const entries = Array.isArray(value) ? value : [];
	return entries.slice(0, 10_000).flatMap((entry: unknown) => {
		const raw = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
		const id = typeof entry === "string" ? entry : (raw.id ?? raw.model ?? raw.model_name ?? raw.name);
		if (typeof id !== "string" || !id.trim() || id.length > 1024) return [];
		const metadata = parseModelContext(raw);
		const modalities = raw.modalities;
		const input = parseModalities(
			raw.input_modalities ??
				raw.input ??
				(typeof modalities === "object" && modalities !== null && "input" in modalities
					? modalities.input
					: undefined),
		);
		const modelId = raw.modelId ?? raw.model_id;
		const name = raw.display_name ?? raw.displayName ?? raw.name;
		return [
			{
				id,
				...(typeof modelId === "string" && modelId.length <= 1024 ? { modelId } : {}),
				...(typeof name === "string" && name.length <= 256 && name !== id ? { name } : {}),
				input,
				officeInput: parseOfficeInput(raw),
				gatewayApi: gatewayInferenceApi(raw),
				output: parseProviderOutput(raw),
				...parseProviderReasoning(raw),
				...metadata,
				contextWindowSource: metadata.contextWindow === undefined ? ("unknown" as const) : ("api" as const),
			},
		];
	});
}

function parseModalities(value: unknown): string[] | undefined {
	return Array.isArray(value) &&
		value.length > 0 &&
		value.length <= 16 &&
		value.every((item) => typeof item === "string" && item.length <= 32)
		? value
		: undefined;
}

export function combineModelMetadata(model: ModelDefinition, fallback?: ModelDefinition): ModelDefinition {
	const context = model.contextWindow ?? fallback?.contextWindow;
	const reasoning = model.reasoning ?? fallback?.reasoning;
	const levels = reasoning === false ? undefined : (model.reasoningLevels ?? fallback?.reasoningLevels);
	const defaultLevel = model.defaultReasoningLevel ?? fallback?.defaultReasoningLevel;
	const fallbackOutput = fallback?.output;
	const retrievalOnly = fallbackOutput?.length && fallbackOutput.every(isRetrievalPurpose);
	return {
		...model,
		modelId: model.modelId ?? fallback?.modelId,
		name: model.name ?? fallback?.name,
		input: model.input ?? fallback?.input,
		output: retrievalOnly ? fallbackOutput : (model.output ?? fallbackOutput),
		reasoning,
		reasoningLevels: levels,
		defaultReasoningLevel: defaultLevel && levels?.includes(defaultLevel) ? defaultLevel : undefined,
		contextWindow: context,
		contextWindowSource:
			model.contextWindow !== undefined ? model.contextWindowSource : (fallback?.contextWindowSource ?? "unknown"),
		maxTokens: model.maxTokens ?? fallback?.maxTokens,
	};
}

/** A compatible endpoint can resolve a generic text default on the same live group listing. */
export function combineListedModel(model: ModelDefinition, compatible?: ModelDefinition): ModelDefinition {
	const merged = combineModelMetadata(model, compatible);
	const remapped = model.modelId && compatible?.modelId && model.modelId !== compatible.modelId;
	merged.officeInput = model.officeInput ?? (remapped ? undefined : compatible?.officeInput);
	merged.gatewayApi = model.gatewayApi ?? (remapped ? undefined : compatible?.gatewayApi);
	if (
		model.output?.length === 1 &&
		model.output[0].toLowerCase() === "text" &&
		compatible?.output?.length === 1 &&
		compatible.output[0].toLowerCase() === "image"
	) {
		merged.output = compatible.output;
	}
	return merged;
}
