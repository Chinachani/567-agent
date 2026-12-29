import { AIStreamProtocolError } from "../protocol/index.js";
import type { Api, AssistantMessage, Model } from "../types.js";

export function invalidToolCall(model: Model<Api>, message: string): AIStreamProtocolError {
	return new AIStreamProtocolError(message, {
		provider: model.provider,
		modelId: model.id,
		providerCode: "invalid_tool_arguments",
		phase: "stream",
		retryable: false,
	});
}

/** Only previews may repair partial JSON. Parser errors can contain private tool input. */
export function parseFinalToolArguments(
	model: Model<Api>,
	input: string | Record<string, unknown>,
): Record<string, unknown> {
	let value: unknown;
	try {
		value = typeof input === "string" ? JSON.parse(input) : input;
	} catch {
		// Use the same sanitized error for malformed JSON and non-object arguments.
	}
	if (value !== null && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
	throw invalidToolCall(model, "Model returned incomplete or invalid tool arguments");
}

/** A closed JSON object alone cannot confirm that the provider finished the whole batch. */
export function validateToolCallBatch(model: Model<Api>, output: AssistantMessage): void {
	const ids = new Set<string>();
	for (const block of output.content) {
		if (block.type !== "toolCall") continue;
		if (output.stopReason === "length" || output.stopReason === "error") {
			throw invalidToolCall(model, "Model stopped before completing the tool calls");
		}
		// Responses stores a replay item ID after the actual function call ID.
		const id = model.api.endsWith("responses") ? block.id.split("|", 1)[0] : block.id;
		if (!id?.trim() || !block.name.trim() || ids.has(id)) {
			throw invalidToolCall(model, "Model returned a missing or duplicate tool call identity");
		}
		ids.add(id);
	}
}
