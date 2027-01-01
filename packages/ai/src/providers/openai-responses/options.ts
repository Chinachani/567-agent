import type { ResponseCreateParamsStreaming } from "openai/resources/responses/responses.js";
import type { StreamOptions } from "../../types.js";
import type { OpenAIToolChoice } from "../../utils/function-tool.js";

export interface OpenAIResponsesOptions extends StreamOptions {
	toolChoice?: OpenAIToolChoice;
	/** Raw reasoning effort passed through to reasoning.effort. */
	reasoningEffort?: string;
	reasoningSummary?: "auto" | "detailed" | "concise" | null;
	serviceTier?: ResponseCreateParamsStreaming["service_tier"];
}
