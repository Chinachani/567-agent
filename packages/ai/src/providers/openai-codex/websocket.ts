import type { AssistantMessage, Model } from "../../types.js";
import type { ResponsesEventSink } from "../openai-responses/events.js";
import { createResponsesJsonParseError } from "../openai-responses/response-schema.js";
import { processCodexEvents } from "./events.js";
import type { CodexRequestBody, OpenAICodexResponsesOptions } from "./options.js";

const OPENAI_BETA_RESPONSES_WEBSOCKETS = "responses_websockets=2026-02-06";
const SESSION_WEBSOCKET_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHED_SESSIONS = 32;
const MAX_QUEUED_FRAMES = 4096;
const MAX_QUEUED_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_QUEUED_BYTES = 128 * 1024 * 1024;

type WebSocketEventType = "open" | "message" | "error" | "close";
type WebSocketListener = (event: unknown) => void;

interface WebSocketLike {
	close(code?: number, reason?: string): void;
	send(data: string): void;
	addEventListener(type: WebSocketEventType, listener: WebSocketListener): void;
	removeEventListener(type: WebSocketEventType, listener: WebSocketListener): void;
}

interface CachedWebSocketConnection {
	socket: WebSocketLike;
	idleTimer: ReturnType<typeof setTimeout>;
}

type WebSocketConstructor = new (
	url: string,
	protocols?: string | string[] | { headers?: Record<string, string> },
) => WebSocketLike;

const websocketSessionCache = new Map<string, CachedWebSocketConnection>();
let totalQueuedBytes = 0;

export async function processCodexWebSocketStream(
	url: string,
	body: CodexRequestBody,
	headers: Headers,
	output: AssistantMessage,
	stream: ResponsesEventSink,
	model: Model<"openai-codex-responses">,
	onStart: () => void,
	options?: OpenAICodexResponsesOptions,
): Promise<void> {
	const { socket, release } = await acquireWebSocket(url, headers, options?.sessionId, options?.signal);
	let keepConnection = true;
	try {
		socket.send(JSON.stringify({ type: "response.create", ...body }));
		onStart();
		stream.push({ type: "start", partial: output });
		await processCodexEvents(parseWebSocket(socket, options?.signal), output, stream, model);
		if (options?.signal?.aborted) keepConnection = false;
	} catch (error) {
		keepConnection = false;
		throw error;
	} finally {
		release({ keep: keepConnection });
	}
}

async function acquireWebSocket(
	url: string,
	headers: Headers,
	sessionId: string | undefined,
	signal?: AbortSignal,
): Promise<{ socket: WebSocketLike; release: (options?: { keep?: boolean }) => void }> {
	signal?.throwIfAborted();
	if (!sessionId) {
		const socket = await connectWebSocket(url, headers, signal);
		return {
			socket,
			release: () => closeWebSocketSilently(socket),
		};
	}

	const cacheKey = JSON.stringify([url, Array.from(headers.entries()).sort(), sessionId]);
	// Only idle sockets live in the cache. Concurrent turns always acquire separate sockets.
	const cached = websocketSessionCache.get(cacheKey);
	let reusable: WebSocketLike | undefined;
	if (cached) {
		clearTimeout(cached.idleTimer);
		websocketSessionCache.delete(cacheKey);
		if (isWebSocketReusable(cached.socket)) reusable = cached.socket;
		else closeWebSocketSilently(cached.socket);
	}
	const socket = reusable ?? (await connectWebSocket(url, headers, signal));
	return {
		socket,
		release: ({ keep } = {}) => {
			if (!keep || !isWebSocketReusable(socket) || websocketSessionCache.has(cacheKey)) {
				closeWebSocketSilently(socket);
				return;
			}
			cacheIdleSocket(cacheKey, socket);
		},
	};
}

async function connectWebSocket(url: string, headers: Headers, signal?: AbortSignal): Promise<WebSocketLike> {
	signal?.throwIfAborted();
	const WebSocketConstructor = getWebSocketConstructor();
	if (!WebSocketConstructor) throw new Error("WebSocket transport is not available in this runtime");
	const socketHeaders = headersToRecord(headers);
	socketHeaders["OpenAI-Beta"] = OPENAI_BETA_RESPONSES_WEBSOCKETS;

	return new Promise<WebSocketLike>((resolve, reject) => {
		let settled = false;
		let socket: WebSocketLike;
		try {
			socket = new WebSocketConstructor(url, { headers: socketHeaders });
		} catch (error) {
			reject(error instanceof Error ? error : new Error(String(error)));
			return;
		}

		const onOpen: WebSocketListener = () => settle(() => resolve(socket));
		const onError: WebSocketListener = (event) =>
			settle(() => {
				closeWebSocketSilently(socket);
				reject(extractWebSocketError(event));
			});
		const onClose: WebSocketListener = (event) => settle(() => reject(extractWebSocketCloseError(event)));
		const onAbort = () =>
			settle(() => {
				socket.close(1000, "aborted");
				reject(createAbortedWebSocketError());
			});
		const cleanup = () => {
			socket.removeEventListener("open", onOpen);
			socket.removeEventListener("error", onError);
			socket.removeEventListener("close", onClose);
			signal?.removeEventListener("abort", onAbort);
		};
		const settle = (complete: () => void) => {
			if (settled) return;
			settled = true;
			cleanup();
			complete();
		};

		socket.addEventListener("open", onOpen);
		socket.addEventListener("error", onError);
		socket.addEventListener("close", onClose);
		signal?.addEventListener("abort", onAbort);
		if (signal?.aborted) onAbort();
	});
}

function frameSize(data: unknown): number {
	if (typeof data === "string") return data.length * 2;
	if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return data.byteLength;
	if (data && typeof data === "object" && "size" in data && typeof data.size === "number") return data.size;
	return 0;
}

async function* parseWebSocket(socket: WebSocketLike, signal?: AbortSignal): AsyncGenerator<Record<string, unknown>> {
	// Queue raw frames, not parallel decode promises. Blob reads can finish out of wire order.
	const queue: { data: unknown; size: number }[] = [];
	let queuedBytes = 0;
	let pending: (() => void) | undefined;
	let failure: Error | undefined;
	let overflow = false;
	let emittedOutput = false;
	const wake = () => {
		pending?.();
		pending = undefined;
	};
	const fail = (error: Error) => {
		failure ??= error;
		wake();
	};
	const onMessage: WebSocketListener = (event) => {
		if (failure || !event || typeof event !== "object" || !("data" in event)) return;
		const data = event.data;
		const size = frameSize(data);
		if (
			!Number.isSafeInteger(size) ||
			size < 0 ||
			queue.length >= MAX_QUEUED_FRAMES ||
			queuedBytes + size > MAX_QUEUED_BYTES ||
			totalQueuedBytes + size > MAX_TOTAL_QUEUED_BYTES
		) {
			overflow = true;
			fail(createWebSocketError("WebSocket receive queue limit exceeded", { retryable: false }));
			return;
		}
		queuedBytes += size;
		totalQueuedBytes += size;
		queue.push({ data, size });
		wake();
	};
	const onError: WebSocketListener = (event) => fail(extractWebSocketError(event));
	const onClose: WebSocketListener = (event) => fail(extractWebSocketCloseError(event));
	const onAbort = () => fail(createAbortedWebSocketError());

	socket.addEventListener("message", onMessage);
	socket.addEventListener("error", onError);
	socket.addEventListener("close", onClose);
	signal?.addEventListener("abort", onAbort);
	try {
		while (true) {
			if (signal?.aborted) throw createAbortedWebSocketError();
			// A close can arrive immediately after a valid terminal frame. Drain those frames first.
			if (failure && (overflow || queue.length === 0)) throw emittedOutput ? markNotRetryable(failure) : failure;
			const frame = queue.shift();
			if (!frame) {
				await new Promise<void>((resolve) => {
					pending = resolve;
				});
				continue;
			}
			let next: Record<string, unknown>;
			try {
				const text = await decodeWebSocketData(frame.data);
				if (!text) continue;
				next = JSON.parse(text) as Record<string, unknown>;
				if (!next || typeof next !== "object") throw new Error("Expected a Responses event");
			} catch (error) {
				throw createResponsesJsonParseError("openai-codex", error);
			} finally {
				queuedBytes -= frame.size;
				totalQueuedBytes -= frame.size;
			}
			if (signal?.aborted) throw createAbortedWebSocketError();
			if (overflow) throw failure;
			if (!isLifecycleOnlyEvent(next)) emittedOutput = true;
			yield next;
			if (
				next.type === "response.completed" ||
				next.type === "response.done" ||
				next.type === "response.failed" ||
				next.type === "response.incomplete"
			)
				return;
		}
	} finally {
		totalQueuedBytes -= queuedBytes;
		socket.removeEventListener("message", onMessage);
		socket.removeEventListener("error", onError);
		socket.removeEventListener("close", onClose);
		signal?.removeEventListener("abort", onAbort);
	}
}

function getWebSocketConstructor(): WebSocketConstructor | null {
	const webSocketConstructor = (globalThis as { WebSocket?: unknown }).WebSocket;
	return typeof webSocketConstructor === "function" ? (webSocketConstructor as unknown as WebSocketConstructor) : null;
}

function headersToRecord(headers: Headers): Record<string, string> {
	const record: Record<string, string> = {};
	for (const [key, value] of headers.entries()) record[key] = value;
	return record;
}

function isWebSocketReusable(socket: WebSocketLike): boolean {
	const readyState = (socket as { readyState?: unknown }).readyState;
	return typeof readyState !== "number" || readyState === 1;
}

function closeWebSocketSilently(socket: WebSocketLike, code = 1000, reason = "done"): void {
	try {
		socket.close(code, reason);
	} catch {}
}

function cacheIdleSocket(key: string, socket: WebSocketLike): void {
	if (websocketSessionCache.size >= MAX_CACHED_SESSIONS) {
		const oldest = websocketSessionCache.entries().next().value;
		if (oldest) {
			websocketSessionCache.delete(oldest[0]);
			clearTimeout(oldest[1].idleTimer);
			closeWebSocketSilently(oldest[1].socket, 1000, "idle_capacity");
		}
	}
	const idleTimer = setTimeout(() => {
		if (websocketSessionCache.get(key)?.socket !== socket) return;
		websocketSessionCache.delete(key);
		closeWebSocketSilently(socket, 1000, "idle_timeout");
	}, SESSION_WEBSOCKET_CACHE_TTL_MS);
	websocketSessionCache.set(key, { socket, idleTimer });
}

function extractWebSocketError(event: unknown): Error {
	const record = event && typeof event === "object" ? (event as Record<string, unknown>) : undefined;
	const message =
		typeof record?.message === "string" && record.message.length > 0 ? record.message : "WebSocket error";
	const status = readHandshakeStatus(record, message);
	return createWebSocketError(message, { status, retryable: isRetryableHandshakeStatus(status) });
}

/** 握手被拒时运行时通常只给出 HTTP 状态：优先取结构化字段，其次从消息里解析。 */
function readHandshakeStatus(record: Record<string, unknown> | undefined, message: string): number | undefined {
	if (record) {
		for (const key of ["status", "statusCode"]) {
			const value = record[key];
			if (typeof value === "number") return value;
		}
		const response = record.response;
		if (response && typeof response === "object") {
			const status = (response as { status?: unknown }).status;
			if (typeof status === "number") return status;
		}
	}
	const matched = /(?:server response|status(?: code)?|HTTP)\D{0,3}([1-5]\d{2})\b/i.exec(message);
	return matched ? Number(matched[1]) : undefined;
}

/** 4xx（除 408/429）是认证/参数类错误，重试无意义；无状态码的网络错误、5xx、408、429 可重试。 */
function isRetryableHandshakeStatus(status: number | undefined): boolean {
	if (status === undefined) return true;
	if (status === 408 || status === 429) return true;
	return status >= 500;
}

function isLifecycleOnlyEvent(event: Record<string, unknown>): boolean {
	return (
		event.type === "response.created" || event.type === "response.in_progress" || event.type === "response.queued"
	);
}

function createAbortedWebSocketError(): Error {
	return Object.assign(new Error("Request was aborted"), { name: "AbortError", retryable: false });
}

function markNotRetryable(error: Error): Error {
	return Object.assign(error, { retryable: false });
}

function extractWebSocketCloseError(event: unknown): Error {
	if (!event || typeof event !== "object") return createWebSocketError("WebSocket closed", { retryable: true });
	const code = "code" in event ? (event as { code?: unknown }).code : undefined;
	const reason = "reason" in event ? (event as { reason?: unknown }).reason : undefined;
	const codeText = typeof code === "number" ? ` ${code}` : "";
	const reasonText = typeof reason === "string" && reason.length > 0 ? ` ${reason}` : "";
	return createWebSocketError(`WebSocket closed${codeText}${reasonText}`.trim(), { retryable: true });
}

/**
 * 显式标记 retryable：无状态码的普通 Error 会被归一化为不可重试的 AI_TRANSPORT_FAILED，
 * 瞬时网络故障的自动重试会被跳过。带 HTTP 状态时由归一化器按状态码分类。
 */
function createWebSocketError(message: string, options: { status?: number; retryable: boolean }): Error {
	return Object.assign(new Error(message), {
		retryable: options.retryable,
		phase: "stream" as const,
		...(options.status === undefined ? {} : { status: options.status }),
	});
}

async function decodeWebSocketData(data: unknown): Promise<string | null> {
	if (typeof data === "string") return data;
	if (data instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(data));
	if (ArrayBuffer.isView(data)) {
		return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
	}
	if (data && typeof data === "object" && "arrayBuffer" in data) {
		const arrayBuffer = await (data as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer();
		return new TextDecoder().decode(new Uint8Array(arrayBuffer));
	}
	return null;
}
