import { parseModelContext } from "../../shared/model-context.js";
import type { ModelDefinition } from "./model-settings-service.js";
import { parseProviderReasoning } from "./parse-provider-models.js";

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
		const output =
			raw.output_modalities ??
			raw.output ??
			(typeof modalities === "object" && modalities !== null && "output" in modalities
				? modalities.output
				: undefined);
		return [
			{
				id,
				...(typeof raw.modelId === "string" && raw.modelId.length <= 1024 ? { modelId: raw.modelId } : {}),
				...(typeof raw.display_name === "string" && raw.display_name.length <= 256
					? { name: raw.display_name }
					: {}),
				input,
				output: parseModalities(output),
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
	return {
		...model,
		modelId: model.modelId ?? fallback?.modelId,
		name: model.name ?? fallback?.name,
		input: model.input ?? fallback?.input,
		output: model.output ?? fallback?.output,
		reasoning,
		reasoningLevels: levels,
		defaultReasoningLevel: defaultLevel && levels?.includes(defaultLevel) ? defaultLevel : undefined,
		contextWindow: context,
		contextWindowSource:
			model.contextWindow !== undefined ? model.contextWindowSource : (fallback?.contextWindowSource ?? "unknown"),
		maxTokens: model.maxTokens ?? fallback?.maxTokens,
	};
}
