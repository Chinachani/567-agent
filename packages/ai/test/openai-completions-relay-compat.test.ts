import { afterEach, describe, expect, it, vi } from "vitest";
import { AI_ERROR_CODES } from "../src/protocol/index.js";
import { streamModel } from "../src/runtime/stream-model.js";
import { streamSimple } from "../src/stream.js";
import {
	createControlledSseResponse,
	createProviderTestTransport,
	emptySseResponse,
	jsonResponse,
	sseResponse,
} from "../src/testing/provider-test-transport.js";
import type { AssistantMessage, Context, Model, ProviderStreamOptions } from "../src/types.js";

/**
 * Wire shapes captured from an OpenAI-compatible relay fronting Hunyuan (`hy3`) and Kimi
 * (`kimi-k2.7`). Both emit `finish_reason: ""` on every non-terminal chunk, which used to fail
 * chunk validation on the very first event and surface as an empty assistant message.
 */
const context: Context = {
	systemPrompt: "Be concise.",
	messages: [{ role: "user", content: "hi", timestamp: 1 }],
};

afterEach(() => vi.useRealTimers());

describe("openai-completions relay compatibility", () => {
	it.each([
		[{ cached_tokens: 6 }, 6],
		[{ prompt_cache_hit_tokens: 4 }, 4],
		[{ prompt_tokens_details: { cached_tokens: 0 }, cached_tokens: 6 }, 0],
		[{ cached_tokens: 12 }, undefined],
		[{ cached_tokens: -4 }, undefined],
	] as const)("counts cache reads once for relay usage %j", async (reported, expected) => {
		const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, ...reported };
		const transport = createProviderTestTransport([
			relaySse([{ ...relayChunk({ content: "hello" }, "stop"), usage }]),
		]);
		const result = await streamSimple(relayModel(), context, relayOptions(transport.fetch)).result();
		expect(result.usage).toMatchObject({
			input: 10 - (expected ?? 0),
			output: 2,
			cacheRead: expected ?? 0,
			totalTokens: 12,
			cacheUsageReporting: expected === undefined ? "unavailable" : "read-only",
		});
	});

	it("asks a content-negotiating relay for streaming replies across turns and retries", async () => {
		const requests = Array.from({ length: 3 }, () => ({ headers }: { headers: Headers }, index: number) => {
			if (headers.get("accept") !== "text/event-stream") return jsonResponse({ choices: [] });
			return index === 0 ? emptySseResponse() : relaySse([relayChunk({ content: "ok" }, "stop")]);
		});
		const transport = createProviderTestTransport(requests);
		for (const sessionId of ["restored", "new"]) {
			const result = await streamSimple(relayModel(), context, {
				...relayOptions(transport.fetch),
				sessionId,
				emptyResponseBackoffMs: 0,
			}).result();
			expect(textOf(result)).toBe("ok");
		}
		expect(transport.requests).toHaveLength(3);
		for (const request of transport.requests) expect(JSON.parse(request.body ?? "{}").stream).toBe(true);
	});

	it("does not replay a 200 JSON response as an unmetered empty stream", async () => {
		const transport = createProviderTestTransport([
			jsonResponse(
				{ choices: [{ message: { content: "private response" } }] },
				{
					headers: { "content-type": "Application/JSON; charset=utf-8" },
				},
			),
			relaySse([relayChunk({ content: "duplicate" }, "stop")]),
		]);
		const result = await streamSimple(relayModel(), context, {
			...relayOptions(transport.fetch),
			emptyResponseBackoffMs: 0,
		}).result();
		expect(transport.requests).toHaveLength(1);
		expect(result).toMatchObject({
			stopReason: "error",
			failure: { providerCode: "non_stream_response", retryable: false },
		});
		expect(JSON.stringify(result)).not.toContain("private response");
	});

	it("accepts valid deltas despite a mislabeled response and keeps explicit accept headers", async () => {
		const wire = relaySse([relayChunk({ content: "ok" }, "stop")]);
		wire.headers.set("content-type", "application/json");
		const transport = createProviderTestTransport([wire]);
		const result = await streamSimple(
			{ ...relayModel(), headers: { aCcEpT: "*/*" } },
			context,
			relayOptions(transport.fetch),
		).result();
		expect(textOf(result)).toBe("ok");
		expect(transport.requests[0]?.headers.get("accept")).toBe("*/*");
	});

	it.each(["wire stream", "stop chunk"])("recovers an unmetered empty %s in the normal chat stream", async (mode) => {
		const empty = mode === "wire stream" ? emptySseResponse() : relaySse([relayChunk({}, "stop")]);
		const transport = createProviderTestTransport([empty, relaySse([relayChunk({ content: "recovered" }, "stop")])]);
		const stream = streamSimple(relayModel(), context, relayOptions(transport.fetch));
		const events: string[] = [];
		for await (const event of stream) events.push(event.type);
		expect(textOf(await stream.result())).toBe("recovered");
		expect(events).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
		expect(transport.requests).toHaveLength(2);
	});

	it("stops after the empty response budget and does not request another turn retry", async () => {
		const transport = createProviderTestTransport([emptySseResponse(), emptySseResponse()]);
		const stream = streamSimple(relayModel(), context, {
			...relayOptions(transport.fetch),
			emptyResponseBackoffMs: 0,
		});
		expect(await stream.result()).toMatchObject({
			stopReason: "error",
			failure: {
				code: AI_ERROR_CODES.STREAM_PROTOCOL_FAILED,
				providerCode: "empty_provider_stream",
				retryable: false,
			},
		});
		expect(transport.requests).toHaveLength(2);
	});

	it("times out after headers when no model output arrives and aborts the provider request", async () => {
		vi.useFakeTimers();
		const wire = createControlledSseResponse();
		const transport = createProviderTestTransport([
			({ signal }) => {
				signal.addEventListener("abort", () => wire.fail(signal.reason), { once: true });
				return wire.response;
			},
		]);
		const stream = streamSimple(relayModel(), context, {
			...relayOptions(transport.fetch),
			firstEventTimeoutMs: 30,
			idleEventTimeoutMs: 100,
		});
		await vi.advanceTimersByTimeAsync(30);
		expect(await stream.result()).toMatchObject({
			stopReason: "error",
			failure: { code: AI_ERROR_CODES.TIMEOUT, retryable: true },
		});
		expect(transport.requests[0]?.signal.aborted).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("keeps metered reasoning on idle timeout and does not replay a partial tool call", async () => {
		vi.useFakeTimers();
		const wire = createControlledSseResponse();
		const transport = createProviderTestTransport([
			({ signal }) => {
				signal.addEventListener("abort", () => wire.fail(signal.reason), { once: true });
				return wire.response;
			},
		]);
		const stream = streamSimple(relayModel(), context, {
			...relayOptions(transport.fetch),
			firstEventTimeoutMs: 100,
			idleEventTimeoutMs: 30,
		});
		const events = stream[Symbol.asyncIterator]();
		wire.emit({
			data: {
				...relayChunk({ reasoning_content: "keep" }, null),
				usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
			},
		});
		expect((await events.next()).value?.type).toBe("start");
		expect((await events.next()).value?.type).toBe("thinking_start");
		expect((await events.next()).value?.type).toBe("thinking_delta");
		await vi.advanceTimersByTimeAsync(20);
		wire.emit({ data: relayChunk({ reasoning_content: " going" }, null) });
		expect((await events.next()).value?.type).toBe("thinking_delta");
		await vi.advanceTimersByTimeAsync(20);
		wire.emit({
			data: relayChunk(
				{ tool_calls: [{ index: 0, id: "call", type: "function", function: { name: "read", arguments: "{" } }] },
				null,
			),
		});
		expect((await events.next()).value?.type).toBe("thinking_end");
		expect((await events.next()).value?.type).toBe("toolcall_start");
		await vi.advanceTimersByTimeAsync(30);
		const result = await stream.result();
		expect(result).toMatchObject({
			stopReason: "error",
			failure: { code: AI_ERROR_CODES.TIMEOUT, retryable: false },
			usage: { input: 10, output: 1 },
		});
		expect(thinkingOf(result)).toBe("keep going");
		expect(transport.requests).toHaveLength(1);
		expect(transport.requests[0]?.signal.aborted).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([undefined, "   \n"])(
		"reports an empty successful completion (%j) instead of silently finishing",
		async (content) => {
			const transport = createProviderTestTransport([
				relaySse([
					relayChunk({ role: "assistant", ...(content === undefined ? {} : { content }) }, null),
					{ ...relayChunk({}, "stop"), usage: { prompt_tokens: 120, completion_tokens: 0, total_tokens: 120 } },
				]),
			]);
			const response = await streamModel({ model: relayModel(), context, options: relayOptions(transport.fetch) });
			await expect(response.result).rejects.toMatchObject({
				code: "AI_STREAM_PROTOCOL_FAILED",
				providerCode: "empty_completion",
				retryable: false,
			});
			const terminal = [];
			try {
				for await (const event of response.events) {
					if (event.type === "error") terminal.push(event.error);
				}
			} catch {
				/* The result and the terminal event carry the same failure. */
			}
			expect(terminal).toHaveLength(1);
			expect(terminal[0]).toMatchObject({ stopReason: "error", usage: { input: 120, output: 0 } });
			expect(transport.requests).toHaveLength(1);
		},
	);

	it("preserves a provider refusal as visible text", async () => {
		const transport = createProviderTestTransport([
			relaySse([
				relayChunk({ role: "assistant", refusal: "I cannot perform this action." }, null),
				relayChunk({}, "stop"),
			]),
		]);
		const response = await streamModel({ model: relayModel(), context, options: relayOptions(transport.fetch) });
		expect(textOf(await response.result)).toBe("I cannot perform this action.");
	});

	it("streams a relay that sends an empty-string finish_reason on every non-terminal chunk", async () => {
		const transport = createProviderTestTransport([
			relaySse([
				relayChunk({ content: "", role: "assistant" }, ""),
				relayChunk({ content: "", reasoning_content: "The" }, ""),
				relayChunk({ content: "", reasoning_content: " user said hi" }, ""),
				relayChunk({ content: "Hi! How can I" }, ""),
				relayChunk({ content: " help you today", role: "assistant" }, ""),
				{
					...relayChunk({ content: "?", role: "assistant" }, "stop"),
					usage: { prompt_tokens: 13, completion_tokens: 35, total_tokens: 48 },
				},
			]),
		]);

		const response = await streamModel({
			model: relayModel(),
			context,
			options: relayOptions(transport.fetch),
		});
		const eventTypes: string[] = [];
		for await (const event of response.events) eventTypes.push(event.type);
		const result = await response.result;

		expect(textOf(result)).toBe("Hi! How can I help you today?");
		expect(thinkingOf(result)).toBe("The user said hi");
		expect(result.stopReason).toBe("stop");
		expect(result.usage).toMatchObject({ input: 13, output: 35 });
		expect(eventTypes).not.toContain("error");
	});

	it("accepts choices without index or delta", async () => {
		const transport = createProviderTestTransport([
			relaySse([
				{ choices: [{ delta: { role: "assistant", content: "ok" } }] },
				{ choices: [{ index: 0, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
			]),
		]);

		const response = await streamModel({
			model: relayModel(),
			context,
			options: relayOptions(transport.fetch),
		});
		const result = await response.result;

		expect(textOf(result)).toBe("ok");
		expect(result.stopReason).toBe("stop");
	});

	it("folds a vendor finish_reason outside the OpenAI enum into a normal stop", async () => {
		const transport = createProviderTestTransport([
			relaySse([relayChunk({ role: "assistant", content: "done" }, null), relayChunk({}, "eos")]),
		]);

		const response = await streamModel({
			model: relayModel(),
			context,
			options: relayOptions(transport.fetch),
		});
		const result = await response.result;

		expect(textOf(result)).toBe("done");
		expect(result.stopReason).toBe("stop");
	});

	it("still rejects a structurally invalid chunk and reports the offending value", async () => {
		const transport = createProviderTestTransport([relaySse([{ choices: "invalid" }])]);

		const response = await streamModel({
			model: relayModel(),
			context,
			options: relayOptions(transport.fetch),
		});

		await expect(response.result).rejects.toMatchObject({
			code: "AI_RESPONSE_VALIDATION_FAILED",
			metadata: {
				errors: [expect.objectContaining({ path: "/choices", received: '"invalid"' })],
			},
		});
	});
});

function relayModel(): Model<"openai-completions"> {
	return {
		id: "hy3",
		name: "hy3",
		api: "openai-completions",
		provider: "openai-compatible",
		baseUrl: "https://relay.test/v1",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000,
		maxTokens: 100,
	};
}

function relayOptions(fetch: typeof globalThis.fetch): ProviderStreamOptions {
	return { apiKey: "test", fetch };
}

function relaySse(chunks: readonly unknown[]): Response {
	return sseResponse([...chunks.map((data) => ({ data })), { data: "[DONE]" }]);
}

function relayChunk(delta: Record<string, unknown>, finishReason: string | null): Record<string, unknown> {
	return {
		id: "be6bca30f1fd464fa748a79c88c52def",
		object: "chat.completion.chunk",
		created: 1786529576,
		model: "hy3",
		choices: [{ delta, finish_reason: finishReason, index: 0, logprobs: null }],
		usage: null,
	};
}

function textOf(message: AssistantMessage): string {
	return message.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("");
}

function thinkingOf(message: AssistantMessage): string {
	return message.content
		.filter((block) => block.type === "thinking")
		.map((block) => block.thinking)
		.join("");
}
