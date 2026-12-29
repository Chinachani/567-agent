import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@567agent/ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ home: "" }));
vi.mock("@567agent/action-rpc", () => ({ getAgent567HomePath: () => fixture.home }));
vi.mock("electron", () => ({
	safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret" },
}));
beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-10-24T00:00:00Z"));
	fixture.home = mkdtempSync(join(tmpdir(), "567-inference-"));
	mkdirSync(join(fixture.home, "desktop-app"));
	writeFileSync(
		join(fixture.home, "desktop-app/device-fingerprint.id"),
		"fixture-device-fingerprint-0000000000000000",
	);
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(fixture.home, { recursive: true, force: true });
});
const model: Model<"openai-completions"> = {
	api: "openai-completions",
	provider: "567api",
	id: "test",
	name: "Test",
	baseUrl: "https://api.567.wiki/v1",
	input: ["text"],
	contextWindow: 8192,
	maxTokens: 100,
	reasoning: false,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	headers: { "X-567-Group": "default", "x-567-timestamp": "old", "X-567-Nonce": "frozen", "X-567-Signature": "old" },
};
function reply() {
	return new Response(
		'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}\n\ndata: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\ndata: [DONE]\n\n',
		{ headers: { "content-type": "text/event-stream" } },
	);
}

it("signs actual OpenAI requests afresh across turns while preserving group, auth, stream and usage", async () => {
	const sent: Headers[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		sent.push(new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)));
		return reply();
	};
	const { createDesktopModelStream } = await import("../agent-runtime/model-stream.js");
	const log = { info: vi.fn() };
	const stream = createDesktopModelStream(log);
	for (let i = 0; i < 2; i++) {
		const result = await stream(
			model,
			{ messages: [{ role: "user", content: "fixture", timestamp: 1 }] },
			{
				apiKey: "sk-fixture",
				sessionId: "private-session",
				fetch: fetcher,
				headers: { "X-567-Group": "wrong", "x-567-nonce": "stale-option" },
			},
		).result();
		expect(result.stopReason).toBe("stop");
		expect(result.content).toEqual([{ type: "text", text: "ok" }]);
		expect(result.usage.input).toBe(2);
		vi.setSystemTime(Date.now() + 10000);
	}
	expect(sent).toHaveLength(2);
	expect(sent[0].get("accept")).toBe("text/event-stream");
	expect(log.info).toHaveBeenCalledTimes(2);
	const logged = log.info.mock.calls.map(([, fields]) => fields);
	expect(logged[0]).toMatchObject({
		requestedStream: true,
		acceptsSse: true,
		format: "sse",
		attempts: 1,
		status: 200,
		stopReason: "stop",
		firstTextMs: expect.any(Number),
	});
	expect(logged[0].session).toBe(logged[1].session);
	expect(JSON.stringify(logged)).not.toMatch(/private-session|fixture|567.wiki|authorization|X-567/i);
	expect(sent[0].get("x-567-group")).toBe("default");
	expect(sent[0].get("authorization")).toBe("Bearer sk-fixture");
	expect(sent[0].get("x-567-timestamp")).not.toBe(sent[1].get("x-567-timestamp"));
	expect(sent[0].get("x-567-nonce")).not.toBe(sent[1].get("x-567-nonce"));
	expect(sent[0].get("x-567-signature")).not.toBe(sent[1].get("x-567-signature"));
	expect(model.headers?.["X-567-Nonce"]).toBe("frozen");
});

it(
	"sends legacy managed DeepSeek through Chat, respects a manual choice, and leaves private providers alone",
	{ timeout: 20_000 },
	async () => {
		const { createCodingAgentAuthRuntime } = await import("@567agent/coding-agent/host-services");
		const { NodeTransactionalTextStorage } = await import("@567agent/runtime-node/host");
		const { createDesktopModelRuntime } = await import("../models/desktop-model-runtime.js");
		const { createApi567InferenceStream } = await import("./inference.js");
		const path = join(fixture.home, "models.json");
		const id = "route/DS-v4-flash";
		const provider = {
			baseUrl: model.baseUrl,
			api: "openai-responses",
			managedChatProtocolVersion: 1,
			headers: { "X-567-Group": "default" },
			models: [{ id }, { id: "deepseek-chat", api: "openai-responses" }],
		};
		const write = (override: boolean) => {
			const providers = {
				"567api": { ...provider, modelOverrides: override ? { [id]: { api: "openai-responses" } } : {} },
				"567api_private": { ...provider, baseUrl: "https://private.example/v1" },
			};
			writeFileSync(path, JSON.stringify({ providers }));
		};
		write(false);
		const auth = createCodingAgentAuthRuntime(new NodeTransactionalTextStorage(join(fixture.home, "auth.json")));
		const catalog = createDesktopModelRuntime(auth, path);
		const request = vi.fn<typeof fetch>().mockResolvedValueOnce(reply());
		const selected = catalog.find("567api", id)!;
		expect(selected.api).toBe("openai-completions");
		const answer = await createApi567InferenceStream()(
			selected,
			{ messages: [{ role: "user", content: "hi", timestamp: 1 }] },
			{ apiKey: "sk-fixture", fetch: request },
		).result();
		expect(answer.stopReason).toBe("stop");
		expect(request).toHaveBeenCalledTimes(1);
		const [url, init] = request.mock.calls[0];
		expect(String(url)).toBe("https://api.567.wiki/v1/chat/completions");
		expect(JSON.parse(String(init?.body))).toMatchObject({ model: id, messages: expect.any(Array), stream: true });
		expect(catalog.find("567api", "deepseek-chat")?.api).toBe("openai-responses");
		expect(catalog.find("567api_private", id)?.api).toBe("openai-responses");
		write(true);
		catalog.refresh();
		expect(catalog.find("567api", id)?.api).toBe("openai-responses");
		write(false);
		catalog.refresh();
		expect(catalog.find("567api", id)?.api).toBe("openai-completions");
	},
);

it("keeps diagnostics separate across concurrent sessions without reading or replaying JSON replies", async () => {
	const { createDesktopModelStream } = await import("../agent-runtime/model-stream.js");
	const log = { info: vi.fn() };
	const stream = createDesktopModelStream(log);
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json({ content: "private-reply" }))
		.mockResolvedValueOnce(reply());
	const onPayload = vi.fn();
	const messages = await Promise.all(
		["session-a", "session-b"].map((sessionId) =>
			stream(
				model,
				{ messages: [{ role: "user", content: "private-input", timestamp: 1 }] },
				{
					sessionId,
					apiKey: "sk-fixture",
					fetch: fetcher,
					onPayload,
					emptyResponseBackoffMs: 0,
				},
			).result(),
		),
	);
	expect(fetcher).toHaveBeenCalledTimes(2);
	expect(onPayload).toHaveBeenCalledWith(expect.objectContaining({ stream: true }));
	expect(messages.map((m) => m.stopReason).sort()).toEqual(["error", "stop"]);
	const logged = log.info.mock.calls.map(([, fields]) => fields);
	expect(new Set(logged.map((entry) => entry.session)).size).toBe(2);
	expect(logged).toContainEqual(
		expect.objectContaining({ requestedStream: true, format: "json", status: 200, attempts: 1, stopReason: "error" }),
	);
	expect(logged).toContainEqual(
		expect.objectContaining({ requestedStream: true, format: "sse", status: 200, attempts: 1, stopReason: "stop" }),
	);
	expect(JSON.stringify(logged)).not.toMatch(/private-|fixture|567.wiki|authorization|X-567/i);
});

it("refreshes signatures on repeated transport attempts and refuses origin changes", async () => {
	const sent: Headers[] = [];
	const fetcher: typeof fetch = async (_input, init) => {
		sent.push(new Headers(init?.headers));
		return new Response("ok");
	};
	const { withApi567InferenceOptions } = await import("./inference.js");
	const signal = new AbortController().signal;
	const opts = withApi567InferenceOptions(model, { fetch: fetcher, signal })!;
	await opts.fetch!("https://api.567.wiki/v1/chat/completions", {
		method: "POST",
		headers: { Authorization: "Bearer fixture" },
		body: "{}",
		signal,
	});
	await opts.fetch!("https://api.567.wiki/v1/chat/completions", {
		method: "POST",
		headers: { Authorization: "Bearer fixture" },
		body: "{}",
		signal,
	});
	expect(sent[0].get("x-567-nonce")).not.toBe(sent[1].get("x-567-nonce"));
	await expect(opts.fetch!("https://untrusted.test/v1/chat/completions")).rejects.toThrow();
	expect(sent).toHaveLength(2);
	expect(opts.signal).toBe(signal);
});

it("leaves custom providers and gateways outside managed origins untouched", async () => {
	const { withApi567InferenceOptions } = await import("./inference.js");
	const options = { apiKey: "fixture", headers: { "X-Custom": "kept" } };
	expect(withApi567InferenceOptions({ ...model, provider: "custom" }, options)).toBe(options);
	expect(withApi567InferenceOptions({ ...model, gatewayUrl: "https://private.test/v1" }, options)).toBe(options);
});

it("regenerates the nonce when the real SDK retries an HTTP attempt", async () => {
	const sent: Headers[] = [];
	let first!: () => void;
	const received = new Promise<void>((resolve) => {
		first = resolve;
	});
	const fetcher: typeof fetch = async (_input, init) => {
		sent.push(new Headers(init?.headers));
		if (sent.length === 1) {
			first();
			return new Response('{"error":{"message":"fixture retry"}}', {
				status: 503,
				headers: { "retry-after-ms": "1" },
			});
		}
		return reply();
	};
	const { createApi567InferenceStream } = await import("./inference.js");
	const result = createApi567InferenceStream()(
		model,
		{ messages: [] },
		{ apiKey: "sk-fixture", fetch: fetcher, maxRetries: 1 },
	).result();
	await received;
	await vi.advanceTimersByTimeAsync(10);
	expect((await result).stopReason).toBe("stop");
	expect(sent).toHaveLength(2);
	expect(sent[0].get("x-567-nonce")).not.toBe(sent[1].get("x-567-nonce"));
});

it("uses the real Responses SDK with managed signatures, tool completion and usage", async () => {
	const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
	const message = {
		type: "message",
		id: "msg_1",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text: "ok", annotations: [] }],
	};
	const tool = {
		type: "function_call",
		id: "fc_1",
		call_id: "call_1",
		name: "lookup",
		arguments: '{"value":"test"}',
		status: "completed",
	};
	const events = [
		{ type: "response.output_item.added", output_index: 0, item: { ...message, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "ok" },
		{ type: "response.output_item.done", output_index: 0, item: message },
		{ type: "response.output_item.added", output_index: 1, item: { ...tool, status: "in_progress", arguments: "" } },
		{ type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: tool.arguments },
		{ type: "response.output_item.done", output_index: 1, item: tool },
		{
			type: "response.completed",
			response: {
				id: "resp_1",
				status: "completed",
				output: [message, tool],
				usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
			},
		},
	];
	const fetcher: typeof fetch = async (input, init) => {
		sent.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
		return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
			headers: { "content-type": "text/event-stream" },
		});
	};
	const { createApi567InferenceStream } = await import("./inference.js");
	for (let i = 0; i < 2; i++) {
		const result = await createApi567InferenceStream()(
			{ ...model, id: "gpt-codex", api: "openai-responses" },
			{ messages: [{ role: "user", content: "hi", timestamp: 1 }] },
			{ apiKey: "sk-fixture", fetch: fetcher },
		).result();
		expect(result.stopReason).toBe("toolUse");
		expect(result.content).toContainEqual({ type: "text", text: "ok", textSignature: "msg_1" });
		expect(result.content).toContainEqual(
			expect.objectContaining({ type: "toolCall", name: "lookup", arguments: { value: "test" } }),
		);
		expect(result.usage.input).toBe(4);
	}
	expect(sent.every((request) => request.url.endsWith("/v1/responses"))).toBe(true);
	expect(sent[0].body.store).toBe(false);
	expect(sent[0].headers.get("x-567-group")).toBe("default");
	expect(sent[0].headers.get("authorization")).toBe("Bearer sk-fixture");
	expect(sent[0].headers.get("x-567-nonce")).not.toBe(sent[1].headers.get("x-567-nonce"));
});
