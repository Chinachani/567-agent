import { Type } from "@sinclair/typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantMessage } from "../src/protocol/message-factory.js";
import { azureOpenAIResponsesAdapter, streamAzureOpenAIResponses } from "../src/providers/azure-openai-responses.js";
import { openAICodexResponsesAdapter, streamOpenAICodexResponses } from "../src/providers/openai-codex-responses.js";
import { openAIResponsesAdapter, streamOpenAIResponses } from "../src/providers/openai-responses.js";
import type { ModelStreamResponse } from "../src/runtime/language-model-adapter.js";
import { streamModel } from "../src/runtime/stream-model.js";
import {
	createControlledSseResponse,
	createProviderTestTransport,
	emptySseResponse,
	errorResponse,
	sseResponse,
} from "../src/testing/provider-test-transport.js";
import type { Api, AssistantMessage, AssistantMessageEvent, Context, FetchFunction, Model } from "../src/types.js";
import type { AssistantMessageEventStream } from "../src/utils/event-stream.js";

interface ResponsesFamilyFixture {
	readonly api: Api;
	readonly model: Model<Api>;
	stream(fetch: FetchFunction, signal?: AbortSignal): Promise<ModelStreamResponse>;
	legacy(fetch: FetchFunction): AssistantMessageEventStream;
}

const context: Context = {
	systemPrompt: "Be concise.",
	messages: [{ role: "user", content: "Hello", timestamp: 1 }],
	tools: [
		{
			name: "lookup",
			description: "Look up a value",
			parameters: Type.Object({ query: Type.String() }),
		},
	],
};

const codexToken = createCodexToken();
const originalWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
const openAIModel = createModel("openai-responses", "openai", "https://provider.test/v1");
const ollamaModel = createModel("openai-responses", "ollama", "https://ollama.test/v1");
const azureModel = createModel("azure-openai-responses", "azure-openai-responses", "https://azure.test/openai/v1");
const codexModel = createModel("openai-codex-responses", "openai-codex", "https://chatgpt.test/backend-api");

const encryptedRejection = {
	code: "invalid_encrypted_content",
	message: "The encrypted content for item rs_old could not be verified.",
	param: null,
};
const priorResponse: AssistantMessage = {
	...createAssistantMessage(
		{ api: openAIModel.api, provider: openAIModel.provider, model: openAIModel.id },
		{ stopReason: "toolUse" },
	),
	content: [
		{
			type: "thinking",
			thinking: "",
			thinkingSignature: JSON.stringify({
				type: "reasoning",
				id: "rs_old",
				encrypted_content: "stale",
				summary: [],
			}),
		},
		{ type: "text", text: "previous answer" },
		{ type: "toolCall", id: "call_old|fc_old", name: "lookup", arguments: { query: "test" } },
	],
};
const encryptedHistory: Context = {
	...context,
	messages: [
		...context.messages,
		priorResponse,
		{
			role: "toolResult",
			toolCallId: "call_old|fc_old",
			toolName: "lookup",
			content: [{ type: "text", text: "tool answer" }],
			isError: false,
			timestamp: 3,
		},
	],
};

describe("Responses encrypted reasoning through the registered stream", () => {
	it.each([
		{ model: openAIModel, channel: "HTTP 400", apiKey: "test" },
		{ model: openAIModel, channel: "SSE error", apiKey: "test" },
		{ model: azureModel, channel: "HTTP 400", apiKey: "test" },
		{ model: codexModel, channel: "SSE error", apiKey: codexToken },
	])("repairs one explicit $channel for $model.api before output", async ({ model, apiKey, channel }) => {
		const transport = createProviderTestTransport([
			channel === "HTTP 400"
				? errorResponse(400, { error: encryptedRejection })
				: responsesSse([{ type: "error", ...encryptedRejection }]),
			responsesSse(textEvents()),
		]);
		const options = { apiKey, fetch: transport.fetch, maxRetries: 0, azureBaseUrl: model.baseUrl };
		const response = await streamModel({
			model,
			context: {
				...encryptedHistory,
				messages: encryptedHistory.messages.map((message) =>
					message.role === "assistant"
						? { ...message, api: model.api, provider: model.provider, model: model.id }
						: message,
				),
			},
			options,
		});
		const events = await collectEvents(response.events);
		expect(
			events.filter((event) => ["start", "done", "error"].includes(event.type)).map((event) => event.type),
		).toEqual(["start", "done"]);
		expect(await response.result).toMatchObject({ stopReason: "stop", signedReasoningReset: true });
		const [initial, repaired] = transport.requests.map((request) => JSON.parse(request.body ?? "{}").input);
		expect(initial).toContainEqual(expect.objectContaining({ id: "rs_old", encrypted_content: "stale" }));
		expect(repaired).toEqual(initial.filter((item: { type?: string }) => item.type !== "reasoning"));
		expect(repaired).toContainEqual(expect.objectContaining({ type: "function_call", call_id: "call_old" }));
		expect(repaired).toContainEqual({ type: "function_call_output", call_id: "call_old", output: "tool answer" });
	});

	it("keeps compatibility errors unrelated to verification on the original failure path", async () => {
		const message = "Encrypted content is not supported with this model.";
		const transport = createProviderTestTransport([errorResponse(400, { error: { message } })]);
		const response = await streamModel({
			model: openAIModel,
			context: encryptedHistory,
			options: { apiKey: "test", fetch: transport.fetch, maxRetries: 0 },
		});
		await expect(response.result).rejects.toMatchObject({ statusCode: 400, message });
		expect(transport.requests).toHaveLength(1);
	});

	it("does not replay an explicit error after text is delivered", async () => {
		const transport = createProviderTestTransport([
			responsesSse([...textEvents().slice(0, 3), { type: "error", ...encryptedRejection }]),
		]);
		const response = await streamModel({
			model: openAIModel,
			context: encryptedHistory,
			options: { apiKey: "test", fetch: transport.fetch, maxRetries: 0 },
		});
		const events: AssistantMessageEvent[] = [];
		await expect(
			(async () => {
				for await (const event of response.events) events.push(event);
			})(),
		).rejects.toMatchObject({ providerCode: encryptedRejection.code });
		expect(events).toContainEqual(expect.objectContaining({ type: "text_delta", delta: "hello" }));
		expect(events.at(-1)).toMatchObject({ type: "error", error: { content: [{ type: "text", text: "hello" }] } });
		expect(transport.requests).toHaveLength(1);
	});
});

const fixtures: readonly ResponsesFamilyFixture[] = [
	{
		api: "openai-responses",
		model: openAIModel,
		stream: (fetch, signal) =>
			openAIResponsesAdapter.stream({
				model: openAIModel,
				context,
				options: { apiKey: "test", fetch, signal },
			}),
		legacy: (fetch) => streamOpenAIResponses(openAIModel, context, { apiKey: "test", fetch }),
	},
	{
		api: "openai-responses",
		model: ollamaModel,
		stream: (fetch, signal) =>
			openAIResponsesAdapter.stream({ model: ollamaModel, context, options: { apiKey: "test", fetch, signal } }),
		legacy: (fetch) => streamOpenAIResponses(ollamaModel, context, { apiKey: "test", fetch }),
	},
	{
		api: "azure-openai-responses",
		model: azureModel,
		stream: (fetch, signal) =>
			azureOpenAIResponsesAdapter.stream({
				model: azureModel,
				context,
				options: { apiKey: "test", azureBaseUrl: azureModel.baseUrl, fetch, signal },
			}),
		legacy: (fetch) =>
			streamAzureOpenAIResponses(azureModel, context, {
				apiKey: "test",
				azureBaseUrl: azureModel.baseUrl,
				fetch,
			}),
	},
	{
		api: "openai-codex-responses",
		model: codexModel,
		stream: (fetch, signal) =>
			openAICodexResponsesAdapter.stream({
				model: codexModel,
				context,
				options: { apiKey: codexToken, fetch, signal, transport: "sse" },
			}),
		legacy: (fetch) =>
			streamOpenAICodexResponses(codexModel, context, {
				apiKey: codexToken,
				fetch,
				transport: "sse",
			}),
	},
];

afterEach(() => {
	const globals = globalThis as { WebSocket?: unknown };
	if (originalWebSocket === undefined) {
		Reflect.deleteProperty(globals, "WebSocket");
	} else {
		globals.WebSocket = originalWebSocket;
	}
	FakeWebSocket.onSend = undefined;
	FakeWebSocket.onConstruct = undefined;
	FakeWebSocket.instances = [];
});

for (const fixture of fixtures) {
	describe(`${fixture.model.provider} ${fixture.api} native adapter`, () => {
		it("streams text, usage, lifecycle, and request payload", async () => {
			const transport = createProviderTestTransport([responsesSse(textEvents())]);
			const response = await fixture.stream(transport.fetch);
			const events = await collectEvents(response.events);
			const result = await response.result;

			expect(textOf(result)).toBe("hello");
			expect(result).toMatchObject({ api: fixture.api, stopReason: "stop" });
			expect(result.usage).toMatchObject({
				input: 3,
				output: 2,
				totalTokens: 5,
				cacheUsageReporting: "read-only",
			});
			expect(events.map((event) => event.type)).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
			expect(transport.requests).toHaveLength(1);
			expect(transport.requests[0]?.headers.get("accept")).toBe("text/event-stream");
			expect(JSON.parse(transport.requests[0]?.body ?? "{}")).toMatchObject({ stream: true });
		});

		it("counts a relay's top-level cached tokens once when detail is omitted", async () => {
			const frames = textEvents();
			const final = frames.at(-1) as { response: { usage: Record<string, unknown> } };
			delete final.response.usage.input_tokens_details;
			final.response.usage.cached_tokens = 2;
			const transport = createProviderTestTransport([responsesSse(frames)]);
			const stream = await fixture.stream(transport.fetch);
			await collectEvents(stream.events);
			expect((await stream.result).usage).toMatchObject({
				input: 1,
				cacheRead: 2,
				output: 2,
				totalTokens: 5,
				cacheUsageReporting: "read-only",
			});
		});

		it("streams tool arguments and returns toolUse", async () => {
			const transport = createProviderTestTransport([responsesSse(toolEvents())]);
			const response = await fixture.stream(transport.fetch);
			const events = await collectEvents(response.events);
			const result = await response.result;
			const toolCall = result.content.find((block) => block.type === "toolCall");

			expect(toolCall).toMatchObject({
				id: "call-1|fc-1",
				name: "lookup",
				arguments: { query: "test" },
			});
			expect(result.stopReason).toBe("toolUse");
			expect(events.map((event) => event.type)).toContain("toolcall_delta");
			expect(events.map((event) => event.type)).toContain("toolcall_end");
		});

		it("rejects malformed wire payloads through the native failure channel", async () => {
			const transport = createProviderTestTransport([
				responsesSse([{ type: "response.output_text.delta", output_index: 0, delta: 42 }]),
			]);
			const response = await fixture.stream(transport.fetch);
			const settled = await settleResponse(response);

			expect(settled.eventError).toMatchObject({ code: "AI_RESPONSE_VALIDATION_FAILED" });
			expect(settled.resultError).toMatchObject({ code: "AI_RESPONSE_VALIDATION_FAILED" });
		});

		it("rejects streams that end without a terminal response", async () => {
			const transport = createProviderTestTransport([
				responsesSse([{ type: "response.created", response: { status: "in_progress" } }]),
			]);
			const response = await fixture.stream(transport.fetch);
			const settled = await settleResponse(response);

			expect(settled.eventError).toMatchObject({ code: "AI_STREAM_PROTOCOL_FAILED" });
			expect(settled.resultError).toMatchObject({ code: "AI_STREAM_PROTOCOL_FAILED" });
		});

		it("reports a successful JSON reply without events distinctly from an empty SSE stream", async () => {
			const transport = createProviderTestTransport([Response.json({ output: [] })]);
			const settled = await settleResponse(await fixture.stream(transport.fetch));
			expect(settled.eventError).toMatchObject({ providerCode: "non_stream_response", retryable: false });
			expect(settled.resultError).toMatchObject({ providerCode: "non_stream_response", retryable: false });
		});

		it("rejects an empty provider stream", async () => {
			const transport = createProviderTestTransport([emptySseResponse()]);
			const response = await fixture.stream(transport.fetch);
			const settled = await settleResponse(response);

			expect(settled.eventError).toMatchObject({
				code: "AI_STREAM_PROTOCOL_FAILED",
				metadata: { reason: "empty_provider_stream" },
			});
			expect(settled.resultError).toMatchObject({ code: "AI_STREAM_PROTOCOL_FAILED" });
		});

		it("rejects a complete tool inside an incomplete response", async () => {
			const transport = createProviderTestTransport([
				responsesSse([toolAdded(0), toolDone(0), incompleteEvents().at(-1)]),
			]);
			const settled = await settleResponse(await fixture.stream(transport.fetch));
			expect(settled.resultError).toMatchObject({ code: "AI_STREAM_PROTOCOL_FAILED", retryable: false });
		});

		it("rejects tools on response.incomplete even when a relay omits the nested status", async () => {
			const terminal = { type: "response.incomplete", response: { output: [] } };
			const transport = createProviderTestTransport([responsesSse([toolAdded(0), toolDone(0), terminal])]);
			const settled = await settleResponse(await fixture.stream(transport.fetch));
			expect(settled.resultError).toMatchObject({ code: "AI_STREAM_PROTOCOL_FAILED" });
		});

		it("returns a successful length terminal for response.incomplete", async () => {
			const transport = createProviderTestTransport([responsesSse(incompleteEvents())]);
			const response = await fixture.stream(transport.fetch);
			const events = await collectEvents(response.events);
			const result = await response.result;

			expect(result.stopReason).toBe("length");
			expect(events.at(-1)).toMatchObject({ type: "done", reason: "length" });
		});

		it("rejects response.failed instead of producing completed(error)", async () => {
			const transport = createProviderTestTransport([responsesSse([failedEvent()])]);
			const response = await fixture.stream(transport.fetch);
			const settled = await settleResponse(response);

			expect(settled.eventError).toMatchObject({
				code: "AI_TRANSPORT_FAILED",
				message: "provider failed",
				providerCode: "provider_failed",
			});
			expect(settled.resultError).toMatchObject({
				code: "AI_TRANSPORT_FAILED",
				message: "provider failed",
				providerCode: "provider_failed",
			});
		});

		it("maps HTTP errors without converting them into successful results", async () => {
			const transport = createProviderTestTransport([
				errorResponse(400, { error: { type: "invalid_request_error", message: "bad request" } }),
			]);
			const response = await fixture.stream(transport.fetch);
			const settled = await settleResponse(response);

			expect(settled.eventError).toMatchObject({
				code: "AI_INVALID_REQUEST",
				message: "bad request",
				statusCode: 400,
				providerCode: "invalid_request_error",
			});
			expect(settled.resultError).toMatchObject({
				code: "AI_INVALID_REQUEST",
				message: "bad request",
				statusCode: 400,
				providerCode: "invalid_request_error",
			});
		});

		it("settles an already aborted call without touching transport", async () => {
			const controller = new AbortController();
			controller.abort();
			const transport = createProviderTestTransport([responsesSse(textEvents())]);
			const response = await fixture.stream(transport.fetch, controller.signal);
			const settled = await settleResponse(response);

			expect(settled.eventError).toMatchObject({ code: "AI_ABORTED" });
			expect(settled.resultError).toMatchObject({ code: "AI_ABORTED" });
			expect(transport.requests).toHaveLength(0);
		});

		it("preserves the legacy error terminal only at the compatibility boundary", async () => {
			const transport = createProviderTestTransport([emptySseResponse()]);
			const stream = fixture.legacy(transport.fetch);
			const events: AssistantMessageEvent[] = [];
			for await (const event of stream) events.push(event);
			const result = await stream.result();

			expect(result.stopReason).toBe("error");
			expect(events.at(-1)?.type).toBe("error");
		});
	});
}

describe("Responses family streaming laws", () => {
	it("uses the native adapters through the default registry", async () => {
		for (const fixture of fixtures) {
			const transport = createProviderTestTransport([
				responsesSse([{ type: "response.output_text.delta", output_index: 0, delta: 42 }]),
			]);
			const response = await streamModel({
				model: fixture.model,
				context,
				options: {
					apiKey: fixture.api === "openai-codex-responses" ? codexToken : "test",
					fetch: transport.fetch,
					transport: "sse",
				},
			});
			const settled = await settleResponse(response);

			expect(settled.resultError).toMatchObject({ code: "AI_RESPONSE_VALIDATION_FAILED" });
		}
	});

	it("routes interleaved deltas by output_index", async () => {
		const transport = createProviderTestTransport([responsesSse(interleavedEvents())]);
		const response = await openAIResponsesAdapter.stream({
			model: openAIModel,
			context,
			options: { apiKey: "test", fetch: transport.fetch },
		});
		const result = await response.result;

		expect(result.content).toMatchObject([
			{ type: "text", text: "hello" },
			{ type: "toolCall", name: "lookup", arguments: { query: "test" } },
		]);
	});

	it("routes interleaved compatible-gateway events by item_id when output_index is omitted", async () => {
		const transport = createProviderTestTransport([responsesSse(interleavedEventsWithoutOutputIndexes())]);
		const response = await openAIResponsesAdapter.stream({
			model: openAIModel,
			context,
			options: { apiKey: "test", fetch: transport.fetch },
		});
		const result = await response.result;

		expect(result.content).toMatchObject([
			{ type: "text", text: "hello" },
			{ type: "toolCall", name: "lookup", arguments: { query: "test" } },
		]);
	});

	it("still rejects a genuine output item type change", async () => {
		const transport = createProviderTestTransport([
			responsesSse([messageAdded(0, "msg-1"), toolDone(0), completedEvent()]),
		]);
		const response = await openAIResponsesAdapter.stream({
			model: openAIModel,
			context,
			options: { apiKey: "test", fetch: transport.fetch },
		});
		const settled = await settleResponse(response);

		expect(settled.resultError).toMatchObject({
			code: "AI_STREAM_PROTOCOL_FAILED",
			message: "Output item type changed while streaming",
		});
	});

	it("propagates cancellation after transport starts", async () => {
		for (const fixture of fixtures) {
			const controlled = createControlledSseResponse();
			const controller = new AbortController();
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
			const response = await fixture.stream(transport.fetch, controller.signal);
			const iterator = response.events[Symbol.asyncIterator]();
			await expect(iterator.next()).resolves.toMatchObject({ value: { type: "start" } });

			controller.abort();
			const [eventResult, messageResult] = await Promise.allSettled([iterator.next(), response.result]);
			// Terminal error events are observable before the stream's result rejects.
			// Consumers that only need the failure can inspect this event; consumers
			// continuing iteration receive the same AI_ABORTED rejection afterwards.
			expect(eventResult).toMatchObject({
				status: "fulfilled",
				value: { done: false, value: { type: "error", reason: "aborted", error: { stopReason: "aborted" } } },
			});
			expect(messageResult).toMatchObject({ status: "rejected", reason: { code: "AI_ABORTED" } });
			await expect(iterator.next()).rejects.toMatchObject({ code: "AI_ABORTED" });
		}
	});

	it("streams Codex deltas across split CRLF boundaries before the final response arrives", async () => {
		const encoder = new TextEncoder();
		const body = new TransformStream<Uint8Array, Uint8Array>();
		const writer = body.writable.getWriter();
		const transport = createProviderTestTransport([
			new Response(body.readable, { headers: { "content-type": "text/event-stream" } }),
		]);
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: { apiKey: codexToken, fetch: transport.fetch, transport: "sse" },
		});
		const events: AssistantMessageEvent[] = [];
		const consume = (async () => {
			for await (const event of response.events) events.push(event);
		})();
		const records = textEvents().map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`);
		const first = records.slice(0, 3).join("");
		await writer.write(encoder.encode(first.slice(0, -1)));
		await writer.write(encoder.encode("\n"));
		try {
			await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "text_delta", delta: "hello" }));
		} finally {
			await writer.write(encoder.encode(records.slice(3).join("")));
			await writer.close();
			await Promise.allSettled([consume, response.result]);
		}
		expect(events.at(-1)).toMatchObject({ type: "done" });
		expect(textOf(await response.result)).toBe("hello");
	});

	it("classifies malformed Codex SSE JSON as response validation failure", async () => {
		const transport = createProviderTestTransport([responsesSse(["{not-json"])]);
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: { apiKey: codexToken, fetch: transport.fetch, transport: "sse" },
		});
		const settled = await settleResponse(response);

		expect(settled.eventError).toMatchObject({ code: "AI_RESPONSE_VALIDATION_FAILED" });
		expect(settled.resultError).toMatchObject({ code: "AI_RESPONSE_VALIDATION_FAILED" });
	});
});

// Ollama v0.40.2 keeps text open while emitting tools at the same index,
// then only includes that text in the terminal snapshot.
describe("Ollama Responses item identity", () => {
	const textItem = {
		type: "message",
		id: "msg-1",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text: "hello", annotations: [] }],
	};
	const completed = (output: unknown[]) => ({
		type: "response.completed",
		response: { status: "completed", output, usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } },
	});
	const prefix = () => [
		messageAdded(0, "msg-1"),
		{ type: "response.output_text.delta", output_index: 0, item_id: "msg-1", delta: "hello" },
		toolAdded(0),
		{ type: "response.function_call_arguments.delta", output_index: 0, item_id: "fc-1", delta: '{"query":"test"}' },
	];
	async function run(events: unknown[], provider = "ollama") {
		const transport = createProviderTestTransport([responsesSse(events)]);
		return openAIResponsesAdapter.stream({
			model: { ...openAIModel, provider },
			context,
			options: { apiKey: "test", fetch: transport.fetch },
		});
	}
	it("preserves text and one tool call when Ollama reuses an active index and omits text done", async () => {
		const response = await run([...prefix(), toolDone(0), completed([textItem])]);
		const events = await collectEvents(response.events);
		const result = await response.result;
		expect(result.content).toMatchObject([
			{ type: "text", text: "hello" },
			{ type: "toolCall", id: "call-1|fc-1", name: "lookup", arguments: { query: "test" } },
		]);
		expect(result.stopReason).toBe("toolUse");
		expect(result.usage).toMatchObject({ input: 3, output: 2, totalTokens: 5 });
		expect(events.filter((e) => e.type === "toolcall_end")).toHaveLength(1);
		expect(events.filter((e) => e.type === "text_end")).toHaveLength(1);
	});
	it("preserves thinking before a text-plus-tool response", async () => {
		const reasoning = { type: "reasoning", id: "rs-1", summary: [{ type: "summary_text", text: "Plan" }] };
		const response = await run([
			{ type: "response.output_item.added", output_index: 0, item: { ...reasoning, summary: [] } },
			{ type: "response.reasoning_summary_text.delta", output_index: 0, item_id: "rs-1", delta: "Plan" },
			{ type: "response.output_item.done", output_index: 0, item: reasoning },
			...prefix().map((event) => ({ ...(event as Record<string, unknown>), output_index: 1 })),
			toolDone(1),
			completed([reasoning, textItem]),
		]);
		const result = await response.result;
		expect(result.content).toMatchObject([
			{ type: "thinking", thinking: "Plan" },
			{ type: "text", text: "hello" },
			{ type: "toolCall", name: "lookup" },
		]);
		expect(result.stopReason).toBe("toolUse");
	});

	it("accepts explicit text completion after the provider advances its index", async () => {
		const response = await run([...prefix(), toolDone(0), messageDone(1, "msg-1", "hello"), completed([textItem])]);
		expect((await response.result).stopReason).toBe("toolUse");
	});
	it("keeps strict duplicate-index validation for other Responses providers", async () => {
		const response = await run([...prefix(), toolDone(0), completed([textItem])], "openai");
		expect((await settleResponse(response)).resultError).toMatchObject({ code: "AI_STREAM_PROTOCOL_FAILED" });
	});
	it.each([
		["truncated final tool input", [...prefix(), toolDone(0, '{"query":"cut'), completed([textItem])]],
		["unfinished tool", [...prefix(), toolDone(0, "{}", "incomplete"), completed([textItem])]],
		["duplicate item ID", [...prefix(), toolAdded(1), toolDone(0), completed([textItem])]],
		["replayed completed tool", [...prefix(), toolDone(0), toolAdded(0), completed([textItem])]],
		[
			"ambiguous index-only delta",
			[...prefix(), { type: "response.output_text.delta", output_index: 0, delta: "wrong" }],
		],
		[
			"unknown ID",
			[...prefix(), { type: "response.output_text.delta", output_index: 0, item_id: "unknown", delta: "wrong" }],
		],
		["missing text snapshot", [...prefix(), toolDone(0), completed([])]],
		["unfinished tool", [...prefix(), completed([textItem])]],
		["truncated stream", prefix()],
		[
			"mismatched text snapshot",
			[
				...prefix(),
				toolDone(0),
				completed([{ ...textItem, content: [{ type: "output_text", text: "different" }] }]),
			],
		],
		["duplicate text snapshot", [...prefix(), toolDone(0), completed([textItem, textItem])]],
	] as const)("rejects %s without treating an invalid stream as success", async (_name, events) => {
		expect((await settleResponse(await run([...events]))).resultError).toMatchObject({
			code: "AI_STREAM_PROTOCOL_FAILED",
		});
	});
});

describe("Responses family request mapping", () => {
	it("preserves OpenAI cache, reasoning, service-tier, and pricing options", async () => {
		const model: Model<"openai-responses"> = {
			...openAIModel,
			baseUrl: "https://api.openai.com/v1",
			reasoning: true,
			cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
		};
		let payload: unknown;
		const transport = createProviderTestTransport([responsesSse(textEvents("priority"))]);
		const response = await openAIResponsesAdapter.stream({
			model,
			context,
			options: {
				apiKey: "test",
				fetch: transport.fetch,
				sessionId: "session-1",
				cacheRetention: "long",
				reasoningEffort: "high",
				serviceTier: "priority",
				onPayload: (value) => {
					payload = value;
				},
			},
		});
		const result = await response.result;

		expect(payload).toMatchObject({
			prompt_cache_key: "session-1",
			prompt_cache_retention: "24h",
			reasoning: { effort: "high", summary: "auto" },
			include: ["reasoning.encrypted_content"],
			service_tier: "priority",
		});
		expect(result.usage.cost.total).toBeCloseTo(0.00001);
	});

	it("keeps Azure deployment and endpoint options outside the shared reducer", async () => {
		const model: Model<"azure-openai-responses"> = {
			...azureModel,
			name: "GPT-5 Test",
			reasoning: true,
		};
		let payload: unknown;
		const transport = createProviderTestTransport([responsesSse(textEvents())]);
		const response = await azureOpenAIResponsesAdapter.stream({
			model,
			context,
			options: {
				apiKey: "test",
				fetch: transport.fetch,
				azureBaseUrl: "https://resource.test/openai/v1",
				azureDeploymentName: "deployment-1",
				reasoningEffort: "high",
				onPayload: (value) => {
					payload = value;
				},
			},
		});
		await response.result;

		expect(payload).toMatchObject({
			model: "deployment-1",
			reasoning: { effort: "high", summary: "auto" },
			include: ["reasoning.encrypted_content"],
		});
		expect(transport.requests[0]?.url).toContain("resource.test");
	});

	it("maps Codex session identity to headers and in-memory prompt caching", async () => {
		const transport = createProviderTestTransport([responsesSse(textEvents())]);
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: {
				apiKey: codexToken,
				fetch: transport.fetch,
				transport: "sse",
				sessionId: "session-1",
			},
		});
		await response.result;

		const request = transport.requests[0];
		expect(request?.headers.get("conversation_id")).toBe("session-1");
		expect(request?.headers.get("session_id")).toBe("session-1");
		expect(JSON.parse(request?.body ?? "{}")).toMatchObject({
			prompt_cache_key: "session-1",
			prompt_cache_retention: "in-memory",
		});
	});
});

describe("Codex Responses WebSocket transport", () => {
	it("streams successful frames through the native adapter", async () => {
		installFakeWebSocket((socket) => {
			queueMicrotask(() => {
				for (const event of textEvents()) socket.emit("message", { data: JSON.stringify(event) });
			});
		});
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: { apiKey: codexToken, transport: "websocket" },
		});
		const result = await response.result;

		expect(textOf(result)).toBe("hello");
		expect(FakeWebSocket.instances[0]?.url).toBe("wss://chatgpt.test/backend-api/codex/responses");
		expect(JSON.parse(FakeWebSocket.instances[0]?.sent[0] ?? "{}")).toMatchObject({
			type: "response.create",
			stream: true,
		});
	});

	it("keeps asynchronous binary messages in arrival order through the terminal frame", async () => {
		installFakeWebSocket((socket) => {
			queueMicrotask(() => {
				const [first, ...rest] = textEvents();
				socket.emit("message", { data: new Blob([JSON.stringify(first)]) });
				for (const event of rest) socket.emit("message", { data: JSON.stringify(event) });
				socket.emit("close", { code: 1000 });
			});
		});
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: { apiKey: codexToken, transport: "websocket" },
		});
		expect(textOf(await response.result)).toBe("hello");
	});

	it.each(["count", "bytes"])("stops a queued frame %s overflow without replaying the request", async (limit) => {
		const fetch = vi.fn();
		const bytes = new Blob([JSON.stringify(messageAdded(0, "msg-1"))]);
		const decode = vi.spyOn(bytes, "arrayBuffer");
		Object.defineProperty(bytes, "size", { value: 33 * 1024 * 1024 });
		installFakeWebSocket((socket) => {
			queueMicrotask(() => {
				if (limit === "bytes") socket.emit("message", { data: bytes });
				else {
					const data = JSON.stringify({ type: "response.created", response: { status: "in_progress" } });
					for (let index = 0; index < 4097; index++) socket.emit("message", { data });
				}
				socket.emit("close", { code: 1006 });
			});
		});
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: { apiKey: codexToken, transport: "auto", fetch, sessionId: "queue-limit" },
		});
		const result = await settleResponse(response);
		expect(result.resultError).toMatchObject({ code: "AI_TRANSPORT_FAILED", retryable: false });
		expect(result.eventError).toMatchObject({ code: "AI_TRANSPORT_FAILED", retryable: false });
		expect(decode).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
		expect(FakeWebSocket.instances[0]?.readyState).toBe(3);
	});

	it("shares the buffered byte budget across concurrent turns and releases it on completion", async () => {
		let allSent!: () => void;
		const ready = new Promise<void>((resolve) => {
			allSent = resolve;
		});
		const sockets: FakeWebSocket[] = [];
		installFakeWebSocket((socket) => {
			sockets.push(socket);
			if (sockets.length === 5) allSent();
		});
		const request = () =>
			openAICodexResponsesAdapter.stream({
				model: codexModel,
				context,
				options: { apiKey: codexToken, transport: "websocket" },
			});
		const responses = await Promise.all(Array.from({ length: 5 }, request));
		await ready;
		const [first, ...rest] = textEvents();
		const firstFrame = new Blob([JSON.stringify(first)]);
		// Account for a 30 MiB frame without allocating the whole payload in a unit test.
		Object.defineProperty(firstFrame, "size", { value: 30 * 1024 * 1024 });
		const send = (socket: FakeWebSocket) => {
			socket.emit("message", { data: firstFrame });
			for (const event of rest) socket.emit("message", { data: JSON.stringify(event) });
		};
		const last = settleResponse(responses[4]);
		sockets.forEach(send);
		expect((await last).resultError).toMatchObject({ code: "AI_TRANSPORT_FAILED", retryable: false });
		for (const response of responses.slice(0, 4)) expect(textOf(await response.result)).toBe("hello");
		installFakeWebSocket((socket) => queueMicrotask(() => send(socket)));
		const followUp = await request();
		expect(textOf(await followUp.result)).toBe("hello");
	});

	it("evicts the oldest idle socket after 32 sessions and reuses recent sessions", async () => {
		vi.useFakeTimers();
		try {
			installFakeWebSocket((socket) =>
				queueMicrotask(() => {
					for (const event of textEvents()) socket.emit("message", { data: JSON.stringify(event) });
				}),
			);
			for (let index = 0; index < 34; index++) {
				const response = await openAICodexResponsesAdapter.stream({
					model: codexModel,
					context,
					options: { apiKey: codexToken, transport: "websocket", sessionId: `session-${Math.min(index, 32)}` },
				});
				expect(textOf(await response.result)).toBe("hello");
			}
			expect(FakeWebSocket.instances).toHaveLength(33);
			expect(FakeWebSocket.instances[0]?.readyState).toBe(3);
			expect(FakeWebSocket.instances.at(-1)?.sent).toHaveLength(2);
		} finally {
			vi.advanceTimersByTime(5 * 60 * 1000);
			vi.useRealTimers();
		}
	});

	it("rejects malformed JSON frames", async () => {
		installFakeWebSocket((socket) => {
			queueMicrotask(() => socket.emit("message", { data: "{not-json" }));
		});
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: { apiKey: codexToken, transport: "websocket" },
		});
		const settled = await settleResponse(response);

		expect(settled.eventError).toMatchObject({ code: "AI_RESPONSE_VALIDATION_FAILED" });
		expect(settled.resultError).toMatchObject({ code: "AI_RESPONSE_VALIDATION_FAILED" });
	});

	it("rejects a socket that closes before a terminal response", async () => {
		installFakeWebSocket((socket) => {
			queueMicrotask(() => socket.emit("close", { code: 1006, reason: "lost" }));
		});
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: { apiKey: codexToken, transport: "websocket" },
		});
		const settled = await settleResponse(response);

		expect(settled.eventError).toMatchObject({ code: "AI_TRANSPORT_FAILED" });
		expect(settled.resultError).toMatchObject({ code: "AI_TRANSPORT_FAILED" });
	});

	it("allows retry only before substantive output", async () => {
		const cases = [
			{ events: [], retryable: true },
			{ events: [{ type: "response.created", response: { status: "in_progress" } }], retryable: true },
			{
				events: [
					messageAdded(0, "msg-1"),
					{ type: "response.output_text.delta", output_index: 0, delta: "partial" },
				],
				retryable: false,
			},
			{ events: [toolAdded(0)], retryable: false },
		];
		for (const testCase of cases) {
			installFakeWebSocket((socket) =>
				queueMicrotask(() => {
					for (const event of testCase.events) socket.emit("message", { data: JSON.stringify(event) });
					socket.emit("close", { code: 1006, reason: "lost" });
				}),
			);
			const response = await openAICodexResponsesAdapter.stream({
				model: codexModel,
				context,
				options: { apiKey: codexToken, transport: "websocket" },
			});
			const settled = await settleResponse(response);
			expect(settled.resultError).toMatchObject({ code: "AI_TRANSPORT_FAILED", retryable: testCase.retryable });
		}
	});

	it.each([400, 401, 403, 422, 408, 429, 500, 503])("classifies a rejected HTTP %s handshake", async (status) => {
		installFakeWebSocket(() => {});
		FakeWebSocket.onConstruct = (socket) =>
			socket.emit("error", { message: "Handshake rejected", statusCode: status });
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: { apiKey: codexToken, transport: "websocket" },
		});
		const settled = await settleResponse(response);
		expect(settled.resultError).toMatchObject({
			statusCode: status,
			retryable: status >= 500 || status === 408 || status === 429,
		});
		expect(FakeWebSocket.instances.at(-1)?.readyState).toBe(3);
	});

	it("reuses only the same endpoint, credentials and session, and expires idle connections", async () => {
		vi.useFakeTimers();
		try {
			installFakeWebSocket((socket) =>
				queueMicrotask(() => {
					for (const event of textEvents()) socket.emit("message", { data: JSON.stringify(event) });
				}),
			);
			for (const variation of ["original", "original", "credential", "endpoint"]) {
				const response = await openAICodexResponsesAdapter.stream({
					model:
						variation === "endpoint" ? { ...codexModel, baseUrl: "https://other.test/backend-api" } : codexModel,
					context,
					options: {
						apiKey: codexToken,
						transport: "websocket",
						sessionId: "cache-isolation",
						headers: variation === "credential" ? { Authorization: "Bearer rotated" } : undefined,
					},
				});
				expect(textOf(await response.result)).toBe("hello");
			}
			expect(FakeWebSocket.instances).toHaveLength(3);
			vi.advanceTimersByTime(5 * 60 * 1000);
			expect(FakeWebSocket.instances.every((socket) => socket.readyState === 3)).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([{ status: 401 }, { response: { status: 403 } }, { message: "Unexpected server response: 422" }])(
		"reads structured and text handshake status: %j",
		async (details) => {
			installFakeWebSocket(() => {});
			FakeWebSocket.onConstruct = (socket) => socket.emit("error", { message: "Handshake rejected", ...details });
			const response = await openAICodexResponsesAdapter.stream({
				model: codexModel,
				context,
				options: { apiKey: codexToken, transport: "websocket" },
			});
			expect((await settleResponse(response)).resultError).toMatchObject({ retryable: false });
		},
	);

	it("propagates cancellation after the socket starts", async () => {
		let markRequestSent: (() => void) | undefined;
		const requestSent = new Promise<void>((resolve) => {
			markRequestSent = resolve;
		});
		installFakeWebSocket(() => markRequestSent?.());
		const controller = new AbortController();
		const response = await openAICodexResponsesAdapter.stream({
			model: codexModel,
			context,
			options: { apiKey: codexToken, transport: "websocket", signal: controller.signal },
		});
		const events = collectEvents(response.events);
		await requestSent;

		controller.abort();
		const [eventResult, messageResult] = await Promise.allSettled([events, response.result]);
		expect(eventResult).toMatchObject({ status: "rejected", reason: { code: "AI_ABORTED" } });
		expect(messageResult).toMatchObject({ status: "rejected", reason: { code: "AI_ABORTED" } });
	});
});

async function collectEvents(events: AsyncIterable<AssistantMessageEvent>): Promise<AssistantMessageEvent[]> {
	const collected: AssistantMessageEvent[] = [];
	for await (const event of events) collected.push(event);
	return collected;
}

async function settleResponse(response: ModelStreamResponse): Promise<{ eventError: unknown; resultError: unknown }> {
	const [eventSettlement, resultSettlement] = await Promise.allSettled([
		collectEvents(response.events),
		response.result,
	]);
	return {
		eventError: eventSettlement.status === "rejected" ? eventSettlement.reason : undefined,
		resultError: resultSettlement.status === "rejected" ? resultSettlement.reason : undefined,
	};
}

function responsesSse(events: readonly unknown[]): Response {
	return sseResponse([...events.map((data) => ({ data })), { data: "[DONE]" }]);
}

function textEvents(serviceTier?: string): unknown[] {
	return [
		messageAdded(0, "msg-1"),
		{
			type: "response.content_part.added",
			output_index: 0,
			part: { type: "output_text", text: "", annotations: [] },
		},
		{ type: "response.output_text.delta", output_index: 0, delta: "hello" },
		messageDone(0, "msg-1", "hello"),
		completedEvent(serviceTier),
	];
}

function toolEvents(): unknown[] {
	return [
		toolAdded(0),
		{ type: "response.function_call_arguments.delta", output_index: 0, delta: '{"query":' },
		{
			type: "response.function_call_arguments.delta",
			output_index: 0,
			delta: '"test"}',
		},
		{
			type: "response.function_call_arguments.done",
			output_index: 0,
			arguments: '{"query":"test"}',
			name: "lookup",
		},
		toolDone(0),
		completedEvent(),
	];
}

function interleavedEvents(): unknown[] {
	return [
		messageAdded(0, "msg-1"),
		toolAdded(1),
		{ type: "response.output_text.delta", output_index: 0, delta: "hello" },
		{ type: "response.function_call_arguments.delta", output_index: 1, delta: '{"query":"test"}' },
		messageDone(0, "msg-1", "hello"),
		toolDone(1),
		completedEvent(),
	];
}

function interleavedEventsWithoutOutputIndexes(): unknown[] {
	return [
		withoutOutputIndex(messageAdded(0, "msg-1")),
		withoutOutputIndex(toolAdded(1)),
		{ type: "response.output_text.delta", item_id: "msg-1", delta: "hello" },
		{
			type: "response.function_call_arguments.delta",
			item_id: "fc-1",
			delta: '{"query":"test"}',
		},
		withoutOutputIndex(messageDone(0, "msg-1", "hello")),
		withoutOutputIndex(toolDone(1)),
		completedEvent(),
	];
}

function withoutOutputIndex(value: unknown): unknown {
	if (typeof value !== "object" || value === null) return value;
	const { output_index: _outputIndex, ...event } = value as Record<string, unknown>;
	return event;
}

function messageAdded(outputIndex: number, id: string): unknown {
	return {
		type: "response.output_item.added",
		output_index: outputIndex,
		item: { type: "message", id, role: "assistant", status: "in_progress", content: [] },
	};
}

function messageDone(outputIndex: number, id: string, text: string): unknown {
	return {
		type: "response.output_item.done",
		output_index: outputIndex,
		item: {
			type: "message",
			id,
			role: "assistant",
			status: "completed",
			content: [{ type: "output_text", text, annotations: [] }],
		},
	};
}

function toolAdded(outputIndex: number): unknown {
	return {
		type: "response.output_item.added",
		output_index: outputIndex,
		item: {
			type: "function_call",
			id: "fc-1",
			call_id: "call-1",
			name: "lookup",
			arguments: "",
			status: "in_progress",
		},
	};
}

function toolDone(outputIndex: number, args = '{"query":"test"}', status = "completed"): unknown {
	return {
		type: "response.output_item.done",
		output_index: outputIndex,
		item: {
			type: "function_call",
			id: "fc-1",
			call_id: "call-1",
			name: "lookup",
			arguments: args,
			status,
		},
	};
}

function completedEvent(serviceTier?: string): unknown {
	return {
		type: "response.completed",
		response: {
			id: "response-1",
			object: "response",
			status: "completed",
			service_tier: serviceTier,
			output: [],
			usage: {
				input_tokens: 3,
				output_tokens: 2,
				total_tokens: 5,
				input_tokens_details: { cached_tokens: 0 },
			},
		},
	};
}

function incompleteEvents(): unknown[] {
	return [
		messageAdded(0, "msg-1"),
		messageDone(0, "msg-1", "partial"),
		{
			type: "response.incomplete",
			response: {
				id: "response-1",
				object: "response",
				status: "incomplete",
				output: [],
				usage: {
					input_tokens: 3,
					output_tokens: 2,
					total_tokens: 5,
					input_tokens_details: { cached_tokens: 0 },
				},
			},
		},
	];
}

function failedEvent(): unknown {
	return {
		type: "response.failed",
		response: {
			id: "response-1",
			object: "response",
			status: "failed",
			output: [],
			error: { code: "provider_failed", message: "provider failed" },
		},
	};
}

function textOf(message: AssistantMessage): string {
	return message.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("");
}

function createModel<TApi extends Api>(api: TApi, provider: string, baseUrl: string): Model<TApi> {
	return {
		id: "test-model",
		name: "Test Model",
		api,
		provider,
		baseUrl,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000,
		maxTokens: 100,
	};
}

function createCodexToken(): string {
	const payload = Buffer.from(
		JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account-1" } }),
		"utf8",
	).toString("base64");
	return `header.${payload}.signature`;
}

type FakeWebSocketEventType = "open" | "message" | "error" | "close";
type FakeWebSocketListener = (event: unknown) => void;

class FakeWebSocket {
	static instances: FakeWebSocket[] = [];
	static onConstruct: ((socket: FakeWebSocket) => void) | undefined;
	static onSend: ((socket: FakeWebSocket, data: string) => void) | undefined;

	readonly url: string;
	readonly sent: string[] = [];
	readyState = 0;
	readonly #listeners = new Map<FakeWebSocketEventType, Set<FakeWebSocketListener>>();

	constructor(url: string) {
		this.url = url;
		FakeWebSocket.instances.push(this);
		queueMicrotask(() => {
			if (FakeWebSocket.onConstruct) FakeWebSocket.onConstruct(this);
			else {
				this.readyState = 1;
				this.emit("open", {});
			}
		});
	}

	send(data: string): void {
		this.sent.push(data);
		FakeWebSocket.onSend?.(this, data);
	}

	close(code = 1000, reason = "done"): void {
		this.readyState = 3;
		this.emit("close", { code, reason });
	}

	addEventListener(type: FakeWebSocketEventType, listener: FakeWebSocketListener): void {
		const listeners = this.#listeners.get(type) ?? new Set<FakeWebSocketListener>();
		listeners.add(listener);
		this.#listeners.set(type, listeners);
	}

	removeEventListener(type: FakeWebSocketEventType, listener: FakeWebSocketListener): void {
		this.#listeners.get(type)?.delete(listener);
	}

	emit(type: FakeWebSocketEventType, event: unknown): void {
		for (const listener of this.#listeners.get(type) ?? []) listener(event);
	}
}

function installFakeWebSocket(onSend: (socket: FakeWebSocket, data: string) => void): void {
	FakeWebSocket.onSend = onSend;
	(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
}
