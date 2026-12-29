import { describe, expect, it } from "vitest";
import {
	DEFAULT_CHAT_INFERENCE_API,
	gatewayInferenceApi,
	managedInferenceApi,
	resolveAutomaticModelInferenceApi,
} from "./model-inference-api.js";

describe("managed chat endpoints", () => {
	it("uses the upstream ID and ignores accidental substring matches", () => {
		for (const id of ["vendor/DeepSeek-V4-Pro", "ds", "DS4", "GLM-5", "Qwen3.5", "Kimi-K2", "MiniMax-M2"]) {
			expect(managedInferenceApi({ id }), id).toBe("openai-completions");
		}
		for (const id of ["gpt-5-codex", "gemini-test", "friends", "dsh", "unknown"]) {
			expect(managedInferenceApi({ id }), id).toBeUndefined();
		}
		expect(managedInferenceApi({ id: "deepseek-chat", modelId: "gpt-5" })).toBeUndefined();
	});

	it("recognizes New API wire names and avoids guessing about compact and incompatible declarations", () => {
		expect(gatewayInferenceApi({ supported_endpoint_types: ["openai", "openai-response-compact"] })).toBe(
			"openai-completions",
		);
		expect(gatewayInferenceApi({ supported_endpoint_types: ["openai-response"] })).toBe("openai-responses");
		for (const types of [["openai", "openai-response"], ["openai-response-compact"], ["anthropic"], "openai"]) {
			expect(gatewayInferenceApi({ supported_endpoint_types: types })).toBeUndefined();
		}
	});
});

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
