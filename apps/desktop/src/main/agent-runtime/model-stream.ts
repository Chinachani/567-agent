import { createHash } from "node:crypto";
import { getApiProviderSource, type SimpleStreamFunction } from "@567agent/ai";
import { createLoopbackSessionAffinityStream } from "@567agent/runtime-node/host";
import { createApi567InferenceStream } from "../567api/inference.js";
import { takeOfficeLoader } from "../conversations/office-attachments.js";
import { projectScreenObservation, screenToolMode } from "../screen-control/screen-turn.js";

interface ModelStreamLogger {
	info(message: string, fields: Record<string, unknown>): void;
}

function responseFormat(contentType: string | null) {
	const mime = contentType?.split(";", 1)[0]?.trim().toLowerCase();
	if (mime === "text/event-stream") return "sse";
	if (mime === "application/json" || mime?.endsWith("+json")) return "json";
	return mime ? "other" : "missing";
}

/** Observe the SDK request and response headers without copying the body or consuming any events. */
export function createDesktopModelStream(
	log: ModelStreamLogger,
	downstream?: SimpleStreamFunction,
): SimpleStreamFunction {
	const invoke = createLoopbackSessionAffinityStream(createApi567InferenceStream(downstream));
	return (model, context, options) => {
		const projected = projectScreenObservation(model, context, options?.sessionId);
		const screenTools = screenToolMode(projected);
		const hasScreenshot = projected.messages !== context.messages;
		const source = getApiProviderSource(model.api);
		if (source !== undefined && source !== "built-in")
			return invoke(model, projected, hasScreenshot ? { ...options, onPayload: undefined } : options);
		const loadOfficeFiles = takeOfficeLoader(model, projected, options?.sessionId);
		const send = options?.fetch ?? globalThis.fetch;
		let requestedStream: boolean | undefined;
		let attempts = 0;
		let acceptsSse = false;
		let status: number | undefined;
		let format: string | undefined;
		const stream = invoke(model, projected, {
			...options,
			loadOfficeFiles,
			onPayload(payload) {
				if (!hasScreenshot && !loadOfficeFiles) options?.onPayload?.(payload);
				if (payload && typeof payload === "object" && "stream" in payload && typeof payload.stream === "boolean") {
					requestedStream = payload.stream;
				}
			},
			async fetch(input, init) {
				attempts++;
				const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
				acceptsSse = headers.get("accept")?.toLowerCase().includes("text/event-stream") ?? false;
				status = undefined;
				format = undefined;
				const response = await send(input, loadOfficeFiles ? { ...init, redirect: "error" } : init);
				status = response.status;
				format = responseFormat(response.headers.get("content-type"));
				return response;
			},
		});
		void stream
			.result()
			.then((message) => {
				if (requestedStream === undefined || !attempts) return;
				const timing = message.usage.performance;
				log.info("model stream", {
					session: options?.sessionId
						? createHash("sha256").update(options.sessionId).digest("hex").slice(0, 12)
						: undefined,
					api: model.api,
					screenTools,
					requestedStream,
					acceptsSse,
					attempts,
					status,
					format,
					stopReason: message.stopReason,
					firstOutputMs: timing?.firstOutputMs,
					firstTextMs: timing?.firstTextMs,
					durationMs: timing?.durationMs,
				});
			})
			.catch(() => undefined);
		return stream;
	};
}
