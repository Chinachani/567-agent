import type {
	RuntimeConfigurationDefinition,
	RuntimeConfigurationJsonObject,
} from "@567agent/runtime-core/configuration";

export interface CodingAgentToolRoundLimitConfiguration extends RuntimeConfigurationJsonObject {
	readonly enabled: boolean;
	readonly maxRounds: number;
}

export const CODING_AGENT_TOOL_ROUND_LIMIT_CONFIGURATION = Object.freeze({
	id: "coding.tool-round-limit",
	schemaVersion: 1,
	descriptor: {
		title: "Tool rounds per question",
		description: "All tools requested in one model response count as one round.",
		schema: {
			type: "object",
			additionalProperties: false,
			required: ["enabled", "maxRounds"],
			properties: {
				enabled: { type: "boolean" },
				maxRounds: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
			},
		},
		presentation: { group: "execution", order: ["enabled", "maxRounds"] },
	},
	codec: {
		decode(value: unknown): CodingAgentToolRoundLimitConfiguration {
			if (typeof value !== "object" || value === null || Array.isArray(value))
				throw new TypeError("Invalid tool round limit configuration");
			if (!("enabled" in value) || typeof value.enabled !== "boolean")
				throw new TypeError("Invalid tool round limit enabled flag");
			if (
				!("maxRounds" in value) ||
				typeof value.maxRounds !== "number" ||
				!Number.isSafeInteger(value.maxRounds) ||
				value.maxRounds < 1
			)
				throw new RangeError("maxRounds must be a positive safe integer");
			return { enabled: value.enabled, maxRounds: value.maxRounds };
		},
	},
	defaultValue: { enabled: false, maxRounds: 8 },
	apply: "next-turn",
} satisfies RuntimeConfigurationDefinition<CodingAgentToolRoundLimitConfiguration>);
