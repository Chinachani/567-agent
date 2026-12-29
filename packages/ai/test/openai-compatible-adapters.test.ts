import { Type } from "@sinclair/typebox";
import { describe, expect, it, vi } from "vitest";
import { streamQwen } from "../src/providers/qwen.js";
import { streamModel } from "../src/runtime/stream-model.js";
import {
	createControlledSseResponse,
	createProviderTestTransport,
	emptySseResponse,
	errorResponse,
	sseResponse,
} from "../src/testing/provider-test-transport.js";
import type { Api, AssistantMessage, Context, Model, ProviderStreamOptions } from "../src/types.js";

interface OpenAICompatibleFixture {
	readonly api: Api;
	readonly provider: string;
	readonly assertReasoningPayload: (payload: Record<string, unknown>) => void;
}

const context: Context = {
	systemPrompt: "Be concise.",
	messages: [{ role: "user", content: "Hello", timestamp: 1 }],
};

const toolContext: Context = {
	...context,
	tools: [
		{
			name: "lookup",
			description: "Look up a value",
			parameters: Type.Object({ query: Type.String() }),
		},
	],
};

const fixtures: readonly OpenAICompatibleFixture[] = [
	{
		api: "openai-completions",
		provider: "openai-compatible",
		assertReasoningPayload: (payload) => expect(payload.reasoning_effort).toBe("high"),
	},
	{
		api: "nvidia-openai-responses",
		provider: "nvidia",
		assertReasoningPayload: (payload) => {
			expect(payload.chat_template_kwargs).toEqual({ enable_thinking: true });
			expect(payload.reasoning_effort).toBeUndefined();
		},
	},
	{
		api: "qwen-openai-completions",
		provider: "qwen",
		assertReasoningPayload: (payload) => {
			expect(payload.enable_thinking).toBe(true);
			expect(payload.chat_template_kwargs).toEqual({ enable_thinking: true });
			expect(payload.reasoning_effort).toBe("high");
		},
	},
	{
		api: "openai-completions-deepseek",
		provider: "deepseek",
		assertReasoningPayload: (payload) => {
			expect(payload.thinking).toEqual({ type: "enabled", reasoning_effort: "high" });
			expect(payload.reasoning_effort).toBeUndefined();
		},
	},
	{
		api: "zai-openai-completions",
		provider: "zai",
		assertReasoningPayload: (payload) => {
			expect(payload.thinking).toEqual({ type: "enabled" });
			expect(payload.reasoning_effort).toBe("high");
		},
	},
	{
		api: "zhipu-openai-completions",
		provider: "zhipu",
		assertReasoningPayload: (payload) => {
			expect(payload.thinking).toEqual({ type: "enabled" });
			expect(payload.reasoning_effort).toBe("high");
		},
	},
];

describe("OpenAI-compatible native adapters", () => {
	it("loads Office files only for the opted-in Chat model and preserves text and images", async () => {
		const transport = createProviderTestTransport([textResponse(), textResponse()]);
		const chat = model(fixtureFor("openai-completions"));
		const loadOfficeFiles = vi.fn(async () => [
			{ filename: "report.doc", mimeType: "application/msword", data: "AQI=" },
		]);
		const prompt: Context = {
			messages: [
				{ role: "user", content: "Earlier", timestamp: 1 },
				{
					role: "user",
					timestamp: 2,
					content: [
						{ type: "text", text: "Compare" },
						{ type: "image", mimeType: "image/png", data: "AwQ=" },
					],
				},
			],
		};
		for (const current of [chat, { ...chat, officeInput: true }]) {
			const response = await streamModel({
				model: current,
				context: prompt,
				options: { ...adapterOptions(transport.fetch), loadOfficeFiles },
			});
			await expect(response.result).resolves.toMatchObject({ stopReason: "stop" });
		}
		expect(loadOfficeFiles).toHaveBeenCalledOnce();
		expect(transport.requests[0].body).not.toContain("file_data");
		expect(JSON.parse(transport.requests[1].body!).messages).toEqual([
			{ role: "user", content: "Earlier" },
			{
				role: "user",
				content: [
					{ type: "text", text: "Compare" },
					{ type: "image_url", image_url: { url: "data:image/png;base64,AwQ=" } },
					{ type: "file", file: { filename: "report.doc", file_data: "data:application/msword;base64,AQI=" } },
				],
			},
		]);
		expect(JSON.stringify(prompt)).not.toContain("AQI=");
	});

	it("cancels while loading a document before any HTTP request", async () => {
		const transport = createProviderTestTransport([]);
		const controller = new AbortController();
		const response = await streamModel({
			model: { ...model(fixtureFor("openai-completions")), officeInput: true },
			context,
			options: {
				...adapterOptions(transport.fetch),
				signal: controller.signal,
				loadOfficeFiles: async () => {
					controller.abort();
					return [];
				},
			},
		});
		await expect(response.result).rejects.toMatchObject({ code: "AI_ABORTED" });
		expect(transport.requests).toHaveLength(0);
	});

	for (const fixture of fixtures) {
		it(`streams ${fixture.api} through the default adapter registry`, async () => {
			const transport = createProviderTestTransport([textResponse()]);
			const response = await streamModel({
				model: model(fixture),
				context,
				options: adapterOptions(transport.fetch),
			});
			const eventTypes: string[] = [];

			for await (const event of response.events) eventTypes.push(event.type);
			const result = await response.result;
			const metadata = await response.metadata;

			expect(textOf(result)).toBe("hello");
			expect(result.api).toBe("openai-completions");
			expect(result.usage).toMatchObject({ input: 3, output: 2, totalTokens: 5 });
			expect(eventTypes).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
			expect(metadata).toMatchObject({
				finishReason: { unified: "stop", raw: "stop" },
				response: { responseId: "chunk-1" },
			});
			expect(transport.requests).toHaveLength(1);
			fixture.assertReasoningPayload(JSON.parse(transport.requests[0]?.body ?? "{}"));
		});

		it(`preserves tool-call semantics for ${fixture.api}`, async () => {
			const transport = createProviderTestTransport([toolResponse()]);
			const response = await streamModel({
				model: model(fixture),
				context: toolContext,
				options: adapterOptions(transport.fetch),
			});
			const eventTypes: string[] = [];

			for await (const event of response.events) eventTypes.push(event.type);
			const result = await response.result;
			const toolCall = result.content.find((block) => block.type === "toolCall");

			expect(toolCall).toMatchObject({ id: "call-1", name: "lookup", arguments: { query: "test" } });
			expect(result.stopReason).toBe("toolUse");
			expect(eventTypes).toContain("toolcall_delta");
			expect(eventTypes).toContain("toolcall_end");
			expect(JSON.parse(transport.requests[0]?.body ?? "{}")).toMatchObject({
				tools: [expect.objectContaining({ function: expect.objectContaining({ name: "lookup" }) })],
			});
		});
	}

	it.each([
		['{"query":"partial', "length"],
		['{"query":"partial"', "tool_calls"],
		["[]", "tool_calls"],
		["", "length"],
		['{"query":"valid"}', "length"],
	])("never finalizes invalid arguments %j on %s", async (args, reason) => {
		const call = { index: 0, id: "call-1", type: "function", function: { name: "lookup", arguments: args } };
		const transport = createProviderTestTransport([openAISse([openAIChunk({ tool_calls: [call] }, reason)])]);
		const response = await streamModel({
			model: model(fixtureFor("openai-completions")),
			context: toolContext,
			options: adapterOptions(transport.fetch),
		});
		await expect(Promise.all([consume(response.events), response.result])).rejects.toMatchObject({
			code: "AI_STREAM_PROTOCOL_FAILED",
			providerCode: "invalid_tool_arguments",
			retryable: false,
		});
	});

	it("rejects duplicate parallel call IDs before completing either tool", async () => {
		const calls = [0, 1].map((index) => ({
			index,
			id: "call-1",
			type: "function",
			function: { name: "lookup", arguments: '{"query":"test"}' },
		}));
		const transport = createProviderTestTransport([openAISse([openAIChunk({ tool_calls: calls }, "tool_calls")])]);
		const response = await streamModel({
			model: model(fixtureFor("openai-completions")),
			context: toolContext,
			options: adapterOptions(transport.fetch),
		});
		const finished: string[] = [];
		const collect = async () => {
			for await (const event of response.events) {
				if (event.type === "toolcall_end") finished.push(event.toolCall.id);
			}
		};
		await expect(Promise.all([collect(), response.result])).rejects.toMatchObject({
			code: "AI_STREAM_PROTOCOL_FAILED",
		});
		expect(finished).toEqual([]);
	});

	it("rejects a changed tool ID on an unfinished index", async () => {
		const transport = createProviderTestTransport([
			openAISse([
				openAIChunk({ tool_calls: [{ index: 0, id: "a", function: { name: "read", arguments: "{" } }] }),
				openAIChunk(
					{ tool_calls: [{ index: 0, id: "b", function: { name: "write", arguments: "}" } }] },
					"tool_calls",
				),
			]),
		]);
		const response = await streamModel({
			model: model(fixtureFor("openai-completions")),
			context: toolContext,
			options: adapterOptions(transport.fetch),
		});
		await expect(response.result).rejects.toMatchObject({ code: "AI_STREAM_PROTOCOL_FAILED", retryable: false });
	});

	it("finishes interleaved parallel calls once each with their own arguments", async () => {
		const first = (index: number) => ({
			index,
			id: String(index),
			type: "function",
			function: { name: "lookup", arguments: '{"query":' },
		});
		const transport = createProviderTestTransport([
			openAISse([
				openAIChunk({ tool_calls: [first(0), first(1)] }),
				openAIChunk({ tool_calls: [{ index: 0, function: { arguments: '"one"}' } }] }),
				openAIChunk({ tool_calls: [{ index: 1, function: { arguments: '"two"}' } }] }, "tool_calls"),
			]),
		]);
		const response = await streamModel({
			model: model(fixtureFor("openai-completions")),
			context: toolContext,
			options: adapterOptions(transport.fetch),
		});
		const finished = [];
		for await (const event of response.events) {
			if (event.type === "toolcall_end") finished.push([event.contentIndex, event.toolCall.arguments]);
		}
		expect(finished).toEqual([
			[0, { query: "one" }],
			[1, { query: "two" }],
		]);
	});

	it("rejects malformed wire data without a compatibility error event", async () => {
		const fixture = fixtureFor("qwen-openai-completions");
		const transport = createProviderTestTransport([openAISse([{ choices: "invalid" }])]);
		const response = await streamModel({
			model: model(fixture),
			context,
			options: adapterOptions(transport.fetch),
		});

		await expect(consume(response.events)).rejects.toMatchObject({ code: "AI_RESPONSE_VALIDATION_FAILED" });
		await expect(response.result).rejects.toMatchObject({ code: "AI_RESPONSE_VALIDATION_FAILED" });
		await expect(response.metadata).resolves.toMatchObject({ finishReason: { unified: "error" } });
	});

	it("normalizes rate limits after one native transport attempt", async () => {
		const fixture = fixtureFor("openai-completions-deepseek");
		const rateLimitResponse = () =>
			errorResponse(
				429,
				{ error: { type: "rate_limit_error", message: "too many requests" } },
				{
					headers: { "retry-after": "0" },
				},
			);
		const transport = createProviderTestTransport([rateLimitResponse()]);
		const response = await streamModel({
			model: model(fixture),
			context,
			options: adapterOptions(transport.fetch),
		});

		await expect(response.result).rejects.toMatchObject({
			code: "AI_RATE_LIMITED",
			message: "too many requests",
			retryable: true,
			statusCode: 429,
			providerCode: "rate_limit_error",
		});
		expect(transport.requests).toHaveLength(1);
	});

	it("resolves credentials from the selected compatible provider", async () => {
		vi.stubEnv("DEEPSEEK_API_KEY", "deepseek-env-key");
		vi.stubEnv("OPENAI_API_KEY", "unrelated-openai-key");
		try {
			const fixture = fixtureFor("openai-completions-deepseek");
			const transport = createProviderTestTransport([textResponse()]);
			const response = await streamModel({
				model: model(fixture),
				context,
				options: { fetch: transport.fetch },
			});

			await response.result;
			expect(transport.requests[0]?.headers.get("authorization")).toBe("Bearer deepseek-env-key");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("settles an already aborted native adapter request", async () => {
		const fixture = fixtureFor("zai-openai-completions");
		const controller = new AbortController();
		controller.abort("test abort");
		const transport = createProviderTestTransport([textResponse()]);
		const response = await streamModel({
			model: model(fixture),
			context,
			options: { ...adapterOptions(transport.fetch), signal: controller.signal },
		});

		await expect(response.result).rejects.toMatchObject({ code: "AI_ABORTED" });
		expect(transport.requests).toHaveLength(0);
	});

	it("preserves the empty-stream protocol failure after the recovery attempt", async () => {
		const fixture = fixtureFor("nvidia-openai-responses");
		const transport = createProviderTestTransport([emptySseResponse(), emptySseResponse()]);
		const response = await streamModel({
			model: model(fixture),
			context,
			options: { ...adapterOptions(transport.fetch), emptyResponseBackoffMs: 0 },
		});

		await expect(response.result).rejects.toMatchObject({
			code: "AI_STREAM_PROTOCOL_FAILED",
			message: "Stream ended without provider events",
			providerCode: "empty_provider_stream",
			retryable: false,
		});
		expect(transport.requests).toHaveLength(2);
	});

	it("propagates abort after a provider stream has started", async () => {
		const fixture = fixtureFor("zhipu-openai-completions");
		const controlled = createControlledSseResponse();
		const transport = createProviderTestTransport([
			(request) => {
				request.signal.addEventListener(
					"abort",
					() => controlled.fail(new DOMException("The operation was aborted", "AbortError")),
					{ once: true },
				);
				return controlled.response;
			},
		]);
		const controller = new AbortController();
		const response = await streamModel({
			model: model(fixture),
			context,
			options: { ...adapterOptions(transport.fetch), signal: controller.signal },
		});
		controlled.emit({ data: openAIChunk({ role: "assistant", content: "partial" }) });

		controller.abort("test abort");

		await expect(response.result).rejects.toMatchObject({ code: "AI_ABORTED" });
	});

	it("keeps the legacy stream API as an explicit error-event projection", async () => {
		const fixture = fixtureFor("qwen-openai-completions");
		const transport = createProviderTestTransport([openAISse([{ choices: "invalid" }])]);
		const stream = streamQwen(model(fixture) as Model<"qwen-openai-completions">, context, {
			...adapterOptions(transport.fetch),
		});
		const events = [];

		for await (const event of stream) events.push(event);
		const result = await stream.result();

		expect(events.at(-1)?.type).toBe("error");
		expect(result).toMatchObject({ stopReason: "error", errorMessage: expect.stringContaining("validation failed") });
	});
});

function fixtureFor(api: Api): OpenAICompatibleFixture {
	const fixture = fixtures.find((candidate) => candidate.api === api);
	if (!fixture) throw new Error(`Missing fixture for ${api}`);
	return fixture;
}

function model(fixture: OpenAICompatibleFixture): Model<Api> {
	return {
		id: "test-model",
		name: "Test Model",
		api: fixture.api,
		provider: fixture.provider,
		baseUrl: "https://provider.test/v1",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000,
		maxTokens: 100,
	};
}

function adapterOptions(fetch: typeof globalThis.fetch): ProviderStreamOptions {
	return { apiKey: "test", fetch, reasoningEffort: "high" };
}

function textResponse(): Response {
	return openAISse([
		openAIChunk({ role: "assistant", content: "hello" }),
		openAIChunk({}, "stop"),
		{
			id: "chunk-usage",
			object: "chat.completion.chunk",
			created: 1,
			model: "test-model",
			choices: [],
			usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
		},
	]);
}

function toolResponse(): Response {
	return openAISse([
		openAIChunk({
			role: "assistant",
			tool_calls: [
				{
					index: 0,
					id: "call-1",
					type: "function",
					function: { name: "lookup", arguments: '{"query":' },
				},
			],
		}),
		openAIChunk({ tool_calls: [{ index: 0, function: { arguments: '"test"}' } }] }, "tool_calls"),
	]);
}

function openAISse(chunks: readonly unknown[]): Response {
	return sseResponse([...chunks.map((data) => ({ data })), { data: "[DONE]" }]);
}

function openAIChunk(delta: Record<string, unknown>, finishReason: string | null = null): unknown {
	return {
		id: "chunk-1",
		object: "chat.completion.chunk",
		created: 1,
		model: "test-model",
		choices: [{ index: 0, delta, finish_reason: finishReason }],
	};
}

function textOf(message: AssistantMessage): string {
	return message.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("");
}

async function consume(events: AsyncIterable<unknown>): Promise<void> {
	for await (const _event of events) {
		// Drain the stream to observe its terminal contract.
	}
}
