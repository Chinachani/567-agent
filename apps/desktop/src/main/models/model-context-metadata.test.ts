import { describe, expect, it } from "vitest";
import { combineModelMetadata, parseModelList } from "./model-context-metadata.js";

describe("model context metadata", () => {
	it("接口明确容量优先，只有输出长度时容量仍未知", () => {
		const listed = parseModelList([
			{ id: "gateway-model", context_window: "8192", max_output_tokens: "1024" },
			{ id: "gateway-output-only", max_tokens: 64000, max_output_tokens: 2048 },
		]);
		const models = [combineModelMetadata(listed[0], { id: "gateway-model", contextWindow: 128000 }), listed[1]];
		expect(models[0]).toMatchObject({ contextWindow: 8192, contextWindowSource: "api", maxTokens: 1024 });
		expect(models[1]).toMatchObject({ contextWindowSource: "unknown", maxTokens: 2048 });
		expect(models[1].contextWindow).toBeUndefined();
	});
	it("preserves a gateway's explicit reasoning denial and the model identity", () => {
		const [original] = parseModelList([{ id: "gateway", reasoning: false }]);
		const [fallback] = parseModelList([
			{ id: "canonical", reasoning_levels: ["high"], default_reasoning_level: "high" },
		]);
		const model = combineModelMetadata(original, fallback);
		expect(model).toMatchObject({ id: "gateway", reasoning: false });
		expect(model.reasoningLevels).toBeUndefined();
		expect(model.defaultReasoningLevel).toBeUndefined();
	});
	it("leaves an unreported output limit unknown rather than claiming a 4096-token model maximum", () => {
		const [unknown, listed] = parseModelList(["unreported", "reported"]);
		const known = combineModelMetadata(listed, { id: "reported", contextWindow: 64000, maxTokens: 8192 });
		expect(unknown.maxTokens).toBeUndefined();
		expect(known.maxTokens).toBe(8192);
	});
});
