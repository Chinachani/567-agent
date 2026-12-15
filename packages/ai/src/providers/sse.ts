import { AIStreamProtocolError } from "../protocol/index.js";
import { EmptyProviderStreamError } from "../provider-kit/index.js";

/** SDK defaults advertise JSON even for stream:true. Keep explicit gateway overrides. */
export function sseHeaders(headers: Record<string, string>): Record<string, string> {
	if (Object.keys(headers).some((key) => key.toLowerCase() === "accept")) return headers;
	return { ...headers, Accept: "text/event-stream" };
}

/** Check only after decoding: some relays label a valid SSE body as JSON. */
export function emptySseError(contentType?: string | null, cause?: unknown): AIStreamProtocolError {
	const mime = contentType?.split(";", 1)[0]?.trim().toLowerCase();
	if (mime !== "application/json" && !mime?.endsWith("+json")) return new EmptyProviderStreamError(cause);
	// A complete JSON reply may already have been billed. Never replay it as an empty stream.
	return new AIStreamProtocolError("Expected a stream but received a JSON response without stream events", {
		providerCode: "non_stream_response",
		phase: "stream",
		retryable: false,
		cause,
	});
}
