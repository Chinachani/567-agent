import { AI_ERROR_CODES, AIError } from "@567agent/ai/protocol";
import { describe, expect, it } from "vitest";
import { classifyRuntimeFailure, isRetryableRuntimeError } from "../src/execution/failure-classification.js";

describe("runtime failure classification", () => {
	it.each([
		["prompt is too long: 101 tokens > 100 maximum", "input-too-large"],
		["HTTP 429 too many requests", "transient"],
		["No capacity available: MODEL_CAPACITY_EXHAUSTED", "transient"],
		["ECONNRESET", "transient"],
		["invalid API key", "permanent"],
		["No API provider registered for api: custom-503", "permanent"],
		["No API key for gateway-429", "permanent"],
		["AbortError: cancelled", "aborted"],
	] as const)("classifies %s", (message, expected) => {
		expect(classifyRuntimeFailure(new Error(message))).toBe(expected);
	});

	it("keeps local configuration failures permanent even inside a transient wrapper", () => {
		const failure = new AIError(AI_ERROR_CODES.AUTHENTICATION_FAILED, "No credentials for server-503", {
			phase: "resolve",
			retryable: false,
		});
		expect(classifyRuntimeFailure(failure)).toBe("permanent");
		expect(classifyRuntimeFailure(new Error("fetch failed", { cause: failure }))).toBe("permanent");
		expect(classifyRuntimeFailure(failure, AbortSignal.abort())).toBe("aborted");
		const cyclic = new Error("503");
		cyclic.cause = cyclic;
		expect(classifyRuntimeFailure(cyclic)).toBe("transient");
	});

	it("keeps quota exhaustion non-retryable", () => {
		expect(isRetryableRuntimeError("429 insufficient_quota: exceeded your current quota")).toBe(false);
	});
});
