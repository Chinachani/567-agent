import { describe, expect, it } from "vitest";
import { DEFAULT_CHAT_INFERENCE_API, resolveAutomaticModelInferenceApi } from "./model-inference-api.js";

describe("resolveAutomaticModelInferenceApi", () => {
	it("prefers a supported model protocol over the provider default", () => {
		expect(resolveAutomaticModelInferenceApi("openai-completions", "openai-responses")).toBe("openai-completions");
	});

	it("falls back to the provider when model metadata is unknown", () => {
		expect(resolveAutomaticModelInferenceApi("legacy-wire", "openai-responses")).toBe("openai-responses");
	});

	it("uses Responses as the product default when neither source is supported", () => {
		expect(resolveAutomaticModelInferenceApi("legacy-wire", "custom-wire")).toBe(DEFAULT_CHAT_INFERENCE_API);
	});
});
