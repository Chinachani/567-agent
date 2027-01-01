import type { StreamOptions } from "../../types.js";
import type { OpenAIToolChoice } from "../../utils/function-tool.js";

export interface OpenAICompletionsOptions extends StreamOptions {
	toolChoice?: OpenAIToolChoice;
	/** Raw reasoning effort passed through to the provider's reasoning field. */
	reasoningEffort?: string;
}
