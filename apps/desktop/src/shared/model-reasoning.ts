export const MODEL_REASONING_SET_CHANNEL = "agent567:models:set-reasoning";

export interface ModelReasoningOverride {
	reasoning: boolean;
	reasoningLevels: string[];
	defaultReasoningLevel?: string;
}

export function parseModelReasoningOverride(value: unknown): ModelReasoningOverride | null {
	if (value === null) return null;
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid model reasoning settings");
	const raw = value as Record<string, unknown>;
	if (
		typeof raw.reasoning !== "boolean" ||
		Object.keys(raw).some((key) => !["reasoning", "reasoningLevels", "defaultReasoningLevel"].includes(key))
	) {
		throw new Error("Invalid model reasoning settings");
	}
	if (
		!Array.isArray(raw.reasoningLevels) ||
		raw.reasoningLevels.length > 32 ||
		!raw.reasoningLevels.every((level) => typeof level === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(level))
	) {
		throw new Error("Invalid reasoning levels");
	}
	const levels = [...new Set(raw.reasoningLevels as string[])];
	if (raw.reasoning && !levels.length) throw new Error("Reasoning requires at least one level");
	const defaultLevel = raw.defaultReasoningLevel;
	if (defaultLevel !== undefined && (typeof defaultLevel !== "string" || !levels.includes(defaultLevel))) {
		throw new Error("Invalid default reasoning level");
	}
	return {
		reasoning: raw.reasoning,
		reasoningLevels: raw.reasoning ? levels : [],
		...(raw.reasoning && { defaultReasoningLevel: typeof defaultLevel === "string" ? defaultLevel : levels[0] }),
	};
}
