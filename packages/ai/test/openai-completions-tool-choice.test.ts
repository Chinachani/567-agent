import { getEventListeners } from "node:events";
import { Type } from "@sinclair/typebox";
import { describe, expect, it, vi } from "vitest";
import { buildAzureOpenAIResponsesParams } from "../src/providers/azure-openai-responses/request.js";
import { buildOpenAICompletionsParams } from "../src/providers/openai-completions/request.js";
import { streamOpenAICompletions } from "../src/providers/openai-completions.js";
import { buildOpenAIResponsesParams } from "../src/providers/openai-responses/request.js";
import type { Model, Tool } from "../src/types.js";
import { validateToolCall } from "../src/utils/validation.js";

const mockState = vi.hoisted(() => ({
	lastParams: undefined as unknown,
	lastSignal: undefined as AbortSignal | undefined,
}));

const baseModel: Model<"openai-completions"> = {
	id: "gpt-4o-mini",
	name: "GPT-4o mini",
	api: "openai-completions",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	reasoning: false,
	input: ["text", "image"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128_000,
	maxTokens: 16_384,
};

vi.mock("openai", () => {
	class FakeOpenAI {
		chat = {
			completions: {
				create: (params: unknown, options?: { signal?: AbortSignal }) => {
					mockState.lastParams = params;
					mockState.lastSignal = options?.signal;
					return {
						withResponse: async () => ({
							response: new Response(),
							data: {
								async *[Symbol.asyncIterator]() {
									yield {
										choices: [{ delta: {}, finish_reason: "stop" }],
										usage: {
											prompt_tokens: 1,
											completion_tokens: 1,
											prompt_tokens_details: { cached_tokens: 0 },
											completion_tokens_details: { reasoning_tokens: 0 },
										},
									};
								},
							},
						}),
					};
				},
			},
		};
	}

	return { default: FakeOpenAI };
});

describe("openai-completions tool_choice", () => {
	it("sends the same function as a nested Chat declaration and a flat Responses declaration", () => {
		const read = { name: "read", description: "Read a file", parameters: Type.Object({ page: Type.Integer() }) };
		const write = { ...read, name: "write", description: "Write a file" };
		const nested = { type: "function", function: read };
		// Simulate deserialized client declarations at the provider boundary.
		const tools: Tool[] = JSON.parse(JSON.stringify([nested, { ...nested, ...write }]));
		const context = { messages: [], tools };
		const flatChoice = { type: "function", name: read.name } as const;
		const nestedChoice = { type: "function", function: { name: read.name } } as const;
		const chat = buildOpenAICompletionsParams(baseModel, context, { toolChoice: flatChoice });
		expect(chat.tools).toMatchObject([{ function: read }, { function: write }]);
		expect(chat.tool_choice).toEqual(nestedChoice);
		const options = { toolChoice: nestedChoice };
		const responses = buildOpenAIResponsesParams(
			{ ...baseModel, api: "openai-responses", compat: undefined },
			context,
			options,
		);
		const azure = buildAzureOpenAIResponsesParams(
			{ ...baseModel, api: "azure-openai-responses", compat: undefined },
			context,
			options,
			"deployment",
		);
		for (const params of [responses, azure]) {
			expect(params.tools).toMatchObject([read, write]);
			expect(params.tool_choice).toEqual(flatChoice);
		}
		const call = { type: "toolCall" as const, name: "read", id: "id", arguments: { page: "7" } };
		expect(validateToolCall(tools, call)).toEqual({ page: 7 });
		expect(() => validateToolCall(tools, { ...call, arguments: {} })).toThrow(/required/);
	});

	it("marks reported cached-token details as read-observable", async () => {
		const result = await streamOpenAICompletions(
			baseModel,
			{
				messages: [{ role: "user", content: "Hello", timestamp: Date.now() }],
			},
			{ apiKey: "test" },
		).result();

		expect(result.usage.cacheRead).toBe(0);
		expect(result.usage.cacheUsageReporting).toBe("read-only");
	});

	it("releases the turn abort listener after each streamed request", async () => {
		const controller = new AbortController();

		for (let index = 0; index < 20; index += 1) {
			await streamOpenAICompletions(
				baseModel,
				{
					messages: [{ role: "user", content: "Hello", timestamp: Date.now() }],
				},
				{ apiKey: "test", signal: controller.signal },
			).result();
			expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
		}

		expect(mockState.lastSignal).toBeDefined();
		expect(mockState.lastSignal).not.toBe(controller.signal);
	});

	it("forwards toolChoice from simple options to payload", async () => {
		const tools: Tool[] = [
			{
				name: "ping",
				description: "Ping tool",
				parameters: Type.Object({
					ok: Type.Boolean(),
				}),
			},
		];
		let payload: unknown;

		await streamOpenAICompletions(
			baseModel,
			{
				messages: [
					{
						role: "user",
						content: "Call ping with ok=true",
						timestamp: Date.now(),
					},
				],
				tools,
			},
			{
				apiKey: "test",
				toolChoice: "required",
				onPayload: (params: unknown) => {
					payload = params;
				},
			},
		).result();

		const params = (payload ?? mockState.lastParams) as { tool_choice?: string; tools?: unknown[] };
		expect(params.tool_choice).toBe("required");
		expect(Array.isArray(params.tools)).toBe(true);
		expect(params.tools?.length ?? 0).toBeGreaterThan(0);
	});

	it("omits strict when compat disables strict mode", async () => {
		const model: Model<"openai-completions"> = {
			...baseModel,
			compat: { supportsStrictMode: false },
		};
		const tools: Tool[] = [
			{
				name: "ping",
				description: "Ping tool",
				parameters: Type.Object({
					ok: Type.Boolean(),
				}),
			},
		];
		let payload: unknown;

		await streamOpenAICompletions(
			model,
			{
				messages: [
					{
						role: "user",
						content: "Call ping with ok=true",
						timestamp: Date.now(),
					},
				],
				tools,
			},
			{
				apiKey: "test",
				onPayload: (params: unknown) => {
					payload = params;
				},
			},
		).result();

		const params = (payload ?? mockState.lastParams) as { tools?: Array<{ function?: Record<string, unknown> }> };
		const tool = params.tools?.[0]?.function;
		expect(tool).toBeTruthy();
		expect(tool?.strict).toBeUndefined();
		expect("strict" in (tool ?? {})).toBe(false);
	});
});
