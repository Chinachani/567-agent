import type { AgentHistoryMessage, AgentSessionHistory, LocalAgentClientId } from "@567agent/agent-bridge";
import type { ModelsDevCatalog } from "./presets/models-dev.js";
import { MODELS_DEV_SNAPSHOT } from "./presets/models-dev-snapshot.generated.js";

export function addExternalHistoryEstimates(
	client: LocalAgentClientId,
	history: AgentSessionHistory,
	catalog: ModelsDevCatalog,
): AgentSessionHistory {
	if (client !== "codex") return history;
	return {
		...history,
		messages: history.messages.map((message) => {
			const provider = message.modelProvider ?? history.modelProvider;
			if (provider !== "openai" || !message.model || message.estimatedCostUsd !== undefined) return message;
			const price =
				catalog.providers?.openai?.[message.model]?.model?.cost ??
				MODELS_DEV_SNAPSHOT.providers.openai?.[message.model]?.model.cost;
			const estimate = price && estimateCodexBaseRates(message.usage, price);
			return estimate === undefined ? message : { ...message, offlineEstimateUsd: estimate };
		}),
	};
}

function estimateCodexBaseRates(
	usage: AgentHistoryMessage["usage"],
	price: { input: number; output: number; cacheRead: number },
): number | undefined {
	if (
		!usage ||
		!(Number.isFinite(price.input) && price.input > 0 && Number.isFinite(price.output) && price.output > 0)
	)
		return undefined;
	const { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens } = usage;
	if (
		inputTokens === undefined ||
		outputTokens === undefined ||
		cachedReadTokens === undefined ||
		cachedReadTokens > inputTokens ||
		(cachedWriteTokens ?? 0) > 0 ||
		(cachedReadTokens > 0 && !(Number.isFinite(price.cacheRead) && price.cacheRead > 0))
	) {
		return undefined;
	}
	// Codex's input includes cache reads, and its output already includes reasoning.
	return (
		((inputTokens - cachedReadTokens) * price.input +
			outputTokens * price.output +
			cachedReadTokens * (cachedReadTokens > 0 ? price.cacheRead : 0)) /
		1_000_000
	);
}
