import type { StreamOptions } from "../../types.js";
import type { OpenAIToolChoice } from "../../utils/function-tool.js";

export interface AzureOpenAIResponsesOptions extends StreamOptions {
	toolChoice?: OpenAIToolChoice;
	reasoningEffort?: string;
	reasoningSummary?: "auto" | "detailed" | "concise" | null;
	azureApiVersion?: string;
	azureResourceName?: string;
	azureBaseUrl?: string;
	azureDeploymentName?: string;
}
