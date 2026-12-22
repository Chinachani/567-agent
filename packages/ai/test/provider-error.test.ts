import { describe, expect, it } from "vitest";
import { AIError, getAIErrorDetails } from "../src/protocol/index.js";
import { normalizeProviderError, requireProviderCredential } from "../src/provider-kit/index.js";
import { normalizeAssistantMessageError } from "../src/runtime/index.js";
import type { Model } from "../src/types.js";

const model: Model<"openai-completions"> = {
	id: "test-model",
	name: "Test Model",
	api: "openai-completions",
	provider: "test-provider",
	baseUrl: "https://provider.test/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 1_000,
	maxTokens: 100,
};

describe("normalizeProviderError", () => {
	it("restores a structured terminal assistant failure without text classification", () => {
		const details = getAIErrorDetails(
			new AIError("AI_BILLING_REQUIRED", "quota exhausted", {
				retryable: false,
				statusCode: 402,
				provider: "test-provider",
				modelId: "test-model",
				providerCode: "insufficient_quota",
			}),
		);
		const restored = normalizeAssistantMessageError(
			{
				role: "assistant",
				content: [],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "error",
				errorMessage: "503 temporary text that must not override the contract",
				failure: details,
				timestamp: 1,
			},
			model,
		);

		expect(restored).toMatchObject({
			code: "AI_BILLING_REQUIRED",
			message: "quota exhausted",
			retryable: false,
			statusCode: 402,
			providerCode: "insufficient_quota",
		});
	});

	it("classifies missing credentials as non-retryable authentication failures", () => {
		expect(() => requireProviderCredential(model, undefined)).toThrowError(
			expect.objectContaining({
				code: "AI_AUTHENTICATION_FAILED",
				retryable: false,
				provider: "test-provider",
				modelId: "test-model",
				phase: "resolve",
			}),
		);
	});
	it.each([
		[401, "AI_AUTHENTICATION_FAILED", false],
		[403, "AI_PERMISSION_DENIED", false],
		[404, "AI_INVALID_REQUEST", false],
		[429, "AI_RATE_LIMITED", true],
		[503, "AI_TRANSPORT_FAILED", true],
	] as const)("maps HTTP %i to %s", (status, code, retryable) => {
		const source = Object.assign(new Error("provider failed"), { status });
		const result = normalizeProviderError(source, model);

		expect(result).toMatchObject({
			code,
			retryable,
			statusCode: status,
			provider: "test-provider",
			modelId: "test-model",
		});
		expect(result.cause).toBe(source);
	});

	it("recognizes context overflow before generic invalid requests", () => {
		const source = Object.assign(new Error("context_length_exceeded"), { status: 400 });

		expect(normalizeProviderError(source, model)).toMatchObject({
			code: "AI_CONTEXT_OVERFLOW",
			statusCode: 400,
		});
	});

	it("preserves an existing structured AI error", () => {
		const source = new AIError("AI_STREAM_PROTOCOL_FAILED", "malformed event");

		expect(normalizeProviderError(source, model)).toBe(source);
	});

	it("retries a provider stream closed during response.in_progress", () => {
		const source = new AIError(
			"AI_TRANSPORT_FAILED",
			"upstream stream closed before a terminal event (last event: response.in_progress)",
			{ provider: model.provider, modelId: model.id },
		);

		expect(normalizeProviderError(source, model)).toMatchObject({
			code: "AI_TRANSPORT_FAILED",
			retryable: true,
			phase: "stream",
			provider: model.provider,
		});
	});

	it.each(["AI_TRANSPORT_FAILED", "AI_STREAM_PROTOCOL_FAILED"] as const)(
		"preserves an explicit no-retry decision and diagnosis for %s gateway failures",
		(code) => {
			const source = new AIError(
				code,
				"upstream stream closed before a terminal event (last event: response.in_progress)",
				{
					retryable: false,
					metadata: { emittedOutput: true },
				},
			);
			expect(normalizeProviderError(source, model)).toBe(source);
		},
	);

	it("keeps a stream protocol diagnosis even when its text matches the gateway closure", () => {
		const source = new AIError(
			"AI_STREAM_PROTOCOL_FAILED",
			"upstream stream closed before a terminal event (last event: response.queued)",
		);
		expect(normalizeProviderError(source, model)).toBe(source);
	});

	it.each([
		"Invalid response.in_progress transition",
		"response.queued item has the wrong role",
		"upstream stream closed before a terminal event (last event: response.output_item.added)",
		"prefix upstream stream closed before a terminal event (last event: response.in_progress)",
	])("does not infer transient recovery from unrelated stream diagnostics: %s", (message) => {
		expect(normalizeProviderError(new Error(message), model).retryable).toBe(false);
	});

	it("keeps an explicit non-retryable decision for a network transport error", () => {
		const cause = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
		const source = new AIError("AI_TRANSPORT_FAILED", "connection reset", {
			retryable: false,
			metadata: { source: "batch-job" },
			cause,
		});

		expect(normalizeProviderError(source, model)).toBe(source);
	});

	it("makes a default network transport error retryable without dropping metadata", () => {
		const cause = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
		const source = new AIError("AI_TRANSPORT_FAILED", "connection reset", {
			metadata: { source: "provider" },
			cause,
		});

		expect(normalizeProviderError(source, model)).toMatchObject({
			retryable: true,
			metadata: { source: "provider" },
		});
	});

	it("maps statusless failures to non-retryable transport errors", () => {
		expect(normalizeProviderError(new Error("socket closed"), model)).toMatchObject({
			code: "AI_TRANSPORT_FAILED",
			retryable: false,
			message: "socket closed",
		});
	});

	it("preserves a statusless SDK retryable HTTP failure for recovery", () => {
		expect(normalizeProviderError(new Error("Retryable HTTP Error: Internal Server Error"), model)).toMatchObject({
			code: "AI_TRANSPORT_FAILED",
			retryable: true,
			message: "Retryable HTTP Error: Internal Server Error",
		});
	});

	it("extracts Google provider diagnostics from a JSON error message", () => {
		const payload = {
			error: {
				code: 503,
				message: "No capacity available for model gpt-oss-120b-medium",
				status: "UNAVAILABLE",
				details: [{ reason: "MODEL_CAPACITY_EXHAUSTED" }],
			},
		};
		const source = Object.assign(new Error(JSON.stringify(payload)), { name: "ApiError", status: 503 });

		expect(normalizeProviderError(source, model)).toMatchObject({
			code: "AI_TRANSPORT_FAILED",
			message: "No capacity available for model gpt-oss-120b-medium",
			statusCode: 503,
			providerCode: "MODEL_CAPACITY_EXHAUSTED",
			responseBodyPreview: JSON.stringify(payload),
			retryable: true,
		});
	});

	it("extracts Anthropic-style nested SDK error diagnostics", () => {
		const source = Object.assign(new Error("503 upstream request failed"), {
			status: 503,
			error: {
				error: {
					message: "Provider is overloaded",
					type: "overloaded_error",
				},
			},
		});

		expect(normalizeProviderError(source, model)).toMatchObject({
			message: "Provider is overloaded",
			statusCode: 503,
			providerCode: "overloaded_error",
			responseBodyPreview: '{"error":{"message":"Provider is overloaded","type":"overloaded_error"}}',
			retryable: true,
		});
	});

	it.each([
		[Object.assign(new Error("connection failed"), { name: "APIConnectionError" })],
		[new TypeError("fetch failed")],
		[
			Object.assign(new Error("request failed"), {
				cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
			}),
		],
	])("marks known statusless network failures as retryable", (source) => {
		expect(normalizeProviderError(source, model)).toMatchObject({
			code: "AI_TRANSPORT_FAILED",
			retryable: true,
		});
	});

	it("does not retry quota exhaustion reported as HTTP 429", () => {
		const source = Object.assign(new Error("insufficient_quota: account has no remaining credits"), { status: 429 });

		expect(normalizeProviderError(source, model)).toMatchObject({
			code: "AI_BILLING_REQUIRED",
			retryable: false,
			statusCode: 429,
		});
	});

	it.each([
		[401, "余额不足。请前往计费页面充值"],
		[402, "payment required"],
		[429, "quota exhausted"],
	] as const)("prioritizes explicit billing signals over HTTP %i", (status, message) => {
		const source = Object.assign(new Error(message), { status });

		expect(normalizeProviderError(source, model)).toMatchObject({
			code: "AI_BILLING_REQUIRED",
			retryable: false,
			statusCode: status,
		});
	});

	it("preserves Vercel-style safe response diagnostics", () => {
		const source = Object.assign(new Error("gateway overloaded"), {
			statusCode: 503,
			code: "overloaded_error",
			url: "https://provider.test/v1/chat?api_key=should-not-leak",
			responseHeaders: {
				"x-request-id": "req-123",
				"retry-after": "2",
				authorization: "should-not-leak",
			},
			responseBody: JSON.stringify({ error: { type: "overloaded_error" } }),
		});

		const result = normalizeProviderError(source, model);

		expect(result).toMatchObject({
			code: "AI_TRANSPORT_FAILED",
			statusCode: 503,
			providerCode: "overloaded_error",
			requestId: "req-123",
			retryAfterMs: 2_000,
			url: "https://provider.test/v1/chat",
			responseHeaders: { "x-request-id": "req-123", "retry-after": "2" },
			responseBodyPreview: '{"error":{"type":"overloaded_error"}}',
		});
		expect(result.responseHeaders).not.toHaveProperty("authorization");
	});

	it("reads nested SDK response status and request id", () => {
		const source = {
			message: "upstream rejected request",
			response: { status: 429, headers: { "x-request-id": "req-nested", "retry-after": "1" } },
		};

		expect(normalizeProviderError(source, model)).toMatchObject({
			code: "AI_RATE_LIMITED",
			statusCode: 429,
			responseHeaders: { "x-request-id": "req-nested", "retry-after": "1" },
			retryAfterMs: 1_000,
		});
	});

	it("reads millisecond retry headers and preserves them as safe diagnostics", () => {
		const source = Object.assign(new Error("temporary provider failure"), {
			status: 503,
			responseHeaders: {
				"retry-after-ms": "1750",
				"x-ratelimit-reset-after": "4",
				"x-request-id": "req-ms",
			},
		});

		expect(normalizeProviderError(source, model)).toMatchObject({
			retryAfterMs: 1_750,
			responseHeaders: {
				"retry-after-ms": "1750",
				"x-ratelimit-reset-after": "4",
				"x-request-id": "req-ms",
			},
		});
	});

	it("honors a provider x-should-retry=false decision without dropping Retry-After", () => {
		const source = Object.assign(new Error("server is busy"), {
			status: 503,
			responseHeaders: {
				"x-should-retry": "false",
				"retry-after": "2",
			},
		});

		expect(normalizeProviderError(source, model)).toMatchObject({
			code: "AI_TRANSPORT_FAILED",
			retryable: false,
			retryAfterMs: 2_000,
		});
	});

	it.each(["credit_balance_exhausted", "organization_spend_limit_exceeded", "usage_limit_reached"] as const)(
		"does not retry explicit provider billing code %s",
		(providerCode) => {
			const source = Object.assign(new Error("provider rejected the request"), {
				status: 429,
				code: providerCode,
			});

			expect(normalizeProviderError(source, model)).toMatchObject({
				code: "AI_BILLING_REQUIRED",
				retryable: false,
				providerCode,
			});
		},
	);
});
