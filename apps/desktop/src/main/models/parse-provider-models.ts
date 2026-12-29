import { MAX_CONTEXT_WINDOW, parseModelContext } from "../../shared/model-context.js";
import { gatewayInferenceApi } from "../../shared/model-inference-api.js";
import { declaredModelOutputKind, isRetrievalModel, isRetrievalPurpose } from "../../shared/model-output-kind.js";
import type { ModelDefinition } from "./model-settings-service.js";

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}
function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() && value.length <= 1024 ? value.trim() : undefined;
}

/** A gateway may declare a dedicated route even if its generic output defaults to text. */
export function parseProviderOutput(raw: Record<string, unknown>): string[] | undefined {
	if (isRetrievalPurpose(raw.serves)) return [raw.serves.trim().toLowerCase()];
	const candidates = [
		raw.output_modalities,
		raw.output,
		record(raw.modalities).output,
		record(raw.capabilities).output,
		record(raw.architecture).output_modalities,
	];
	const output = candidates.find(
		(value): value is string[] =>
			Array.isArray(value) &&
			value.length > 0 &&
			value.length <= 16 &&
			value.every((item) => typeof item === "string" && item.length <= 32),
	);
	// Preserve a dedicated upstream route even if the user later renames its local alias.
	const kind = declaredModelOutputKind(text(raw.id) ?? "", {
		modelId: text(raw.modelId ?? raw.model_id ?? raw.model ?? raw.model_name),
		name: text(raw.name),
		displayName: text(raw.display_name ?? raw.displayName),
		tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 32).filter((tag) => typeof tag === "string") : undefined,
		output,
	});
	return kind === "image-only" ? ["image"] : output;
}

export function parseOfficeInput(raw: Record<string, unknown>): boolean | undefined {
	const input = record(record(raw.capabilities).input);
	const flag = raw.magpie_chat_office ?? input.office;
	return typeof flag === "boolean" ? flag : undefined;
}

function capability(raw: Record<string, unknown>, flags: string[], aliases: string[]): boolean {
	if (flags.some((key) => raw[key] === true)) return true;
	const architecture = record(raw.architecture);
	const modalities = record(raw.modalities);
	const values = [raw.capabilities, raw.input_modalities, architecture.input_modalities, modalities.input];
	return values.some((value) =>
		Array.isArray(value)
			? value.some((item) => typeof item === "string" && aliases.includes(item.toLowerCase()))
			: aliases.some((alias) => record(value)[alias] === true),
	);
}
function levels(raw: Record<string, unknown>): string[] {
	const entries =
		raw.supported_reasoning_levels ?? raw.reasoning_levels ?? raw.reasoningLevels ?? raw.reasoning_options;
	if (!Array.isArray(entries)) return [];
	const result: string[] = [];
	const push = (value: unknown) => {
		const name = text(value);
		if (name && name.length <= 64 && !result.includes(name) && result.length < 32) result.push(name);
	};
	for (const entry of entries.slice(0, 64)) {
		if (typeof entry === "string") push(entry);
		else {
			const item = record(entry);
			if (item.type !== undefined && item.type !== "effort") continue;
			push(item.effort ?? item.level ?? item.name ?? item.value);
			if (Array.isArray(item.values)) item.values.slice(0, 32).forEach(push);
		}
	}
	return result;
}

export function parseProviderReasoning(
	value: unknown,
): Pick<ModelDefinition, "reasoning" | "reasoningLevels" | "defaultReasoningLevel"> {
	const entry = record(value);
	const declared = [entry.reasoning, entry.supports_reasoning, entry.thinking].find(
		(flag) => typeof flag === "boolean",
	);
	if (declared === false) return { reasoning: false };
	const reasoningLevels = levels(entry);
	if (!reasoningLevels.length) {
		return declared === true || capability(entry, [], ["reasoning", "thinking"]) ? { reasoning: true } : {};
	}
	const defaultLevel = text(entry.default_reasoning_level ?? entry.defaultReasoningLevel);
	return {
		reasoning: true,
		reasoningLevels,
		...(defaultLevel && reasoningLevels.includes(defaultLevel) ? { defaultReasoningLevel: defaultLevel } : {}),
	};
}

/** Adapt upstream model metadata to our existing model/config contract; unknown capabilities stay unknown. */
export function parseProviderModels(body: unknown): ModelDefinition[] {
	const raw = record(body);
	const list = Array.isArray(raw.data) ? raw.data : Array.isArray(raw.models) ? raw.models : [];
	const models = new Map<string, ModelDefinition>();
	for (const value of list.slice(0, 10_000)) {
		const entry = record(value);
		const id = text(typeof value === "string" ? value : (entry.id ?? entry.name ?? entry.model ?? entry.model_name));
		if (!id || models.has(id)) continue;
		const model: ModelDefinition = { id };
		const name = text(entry.display_name ?? entry.displayName ?? entry.name);
		const modelId = text(entry.modelId ?? entry.model_id);
		const modalities = parseProviderOutput(entry);
		if (isRetrievalModel(id, { modelId, name, output: modalities })) continue;
		if (modelId) model.modelId = modelId;
		const gatewayApi = gatewayInferenceApi(entry);
		if (gatewayApi) model.gatewayApi = gatewayApi;
		if (modalities) model.output = modalities;
		if (name && name !== id) model.name = name;
		const metadata = parseModelContext(entry);
		Object.assign(model, metadata);
		model.contextWindowSource = metadata.contextWindow ? "api" : "unknown";
		const output = Number(entry.max_tokens ?? entry.max_completion_tokens ?? entry.n_predict);
		if (model.maxTokens === undefined && Number.isSafeInteger(output) && output > 0 && output <= MAX_CONTEXT_WINDOW)
			model.maxTokens = output;
		if (capability(entry, ["vision", "supports_vision"], ["vision", "image", "image-input", "multimodal"]))
			model.input = ["text", "image"];
		const officeInput = parseOfficeInput(entry);
		if (officeInput !== undefined) model.officeInput = officeInput;
		Object.assign(model, parseProviderReasoning(entry));
		models.set(id, model);
	}
	return [...models.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
