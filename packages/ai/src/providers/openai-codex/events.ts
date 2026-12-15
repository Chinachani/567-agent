import type { ResponseStreamEvent } from "openai/resources/responses/responses.js";
import type { AssistantMessage, Model } from "../../types.js";
import { processResponsesStream, type ResponsesEventSink } from "../openai-responses/events.js";
import { createResponsesJsonParseError } from "../openai-responses/response-schema.js";

type CodexResponseStatus = "completed" | "incomplete" | "failed" | "cancelled" | "queued" | "in_progress";

const CODEX_RESPONSE_STATUSES = new Set<CodexResponseStatus>([
	"completed",
	"incomplete",
	"failed",
	"cancelled",
	"queued",
	"in_progress",
]);

export async function processCodexEvents(
	events: AsyncIterable<Record<string, unknown>>,
	output: AssistantMessage,
	stream: ResponsesEventSink,
	model: Model<"openai-codex-responses">,
): Promise<void> {
	await processResponsesStream(mapCodexEvents(events), output, stream, model);
}

export async function processCodexSseResponse(
	response: Response,
	output: AssistantMessage,
	stream: ResponsesEventSink,
	model: Model<"openai-codex-responses">,
): Promise<void> {
	await processResponsesStream(mapCodexEvents(parseSSE(response)), output, stream, model, {
		contentType: response.headers.get("content-type"),
	});
}

async function* mapCodexEvents(events: AsyncIterable<Record<string, unknown>>): AsyncGenerator<ResponseStreamEvent> {
	for await (const event of events) {
		const type = typeof event.type === "string" ? event.type : undefined;
		if (!type) {
			yield event as unknown as ResponseStreamEvent;
			continue;
		}
		if (type === "response.done" || type === "response.completed") {
			const response = event.response;
			const normalizedResponse =
				response && typeof response === "object"
					? {
							...response,
							status: normalizeCodexStatus("status" in response ? response.status : undefined),
						}
					: response;
			yield { ...event, type: "response.completed", response: normalizedResponse } as ResponseStreamEvent;
			continue;
		}
		yield event as unknown as ResponseStreamEvent;
	}
}

async function* parseSSE(response: Response): AsyncGenerator<Record<string, unknown>> {
	if (!response.body) return;
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const records = buffer.split(/\r?\n\r?\n/);
		buffer = records.pop() ?? "";
		for (const chunk of records) {
			const data = chunk
				.split(/\r?\n/)
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).trim())
				.join("\n")
				.trim();
			if (data && data !== "[DONE]") {
				try {
					yield JSON.parse(data) as Record<string, unknown>;
				} catch (error) {
					throw createResponsesJsonParseError("openai-codex", error);
				}
			}
		}
	}
}

function normalizeCodexStatus(status: unknown): CodexResponseStatus | undefined {
	if (typeof status !== "string") return undefined;
	return CODEX_RESPONSE_STATUSES.has(status as CodexResponseStatus) ? (status as CodexResponseStatus) : undefined;
}
