import type { RemoteWebSocket, RemoteWebSocketFactory } from "@567agent/remote-control";
import type { RawData } from "ws";
import NodeWebSocket from "ws";

const MAX_PENDING_FRAME_BYTES = 4 * 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 20_000;

/** Minimal Node WebSocket surface kept separate from the platform-neutral transport. */
export interface NodeRemoteWebSocket {
	readonly readyState: number;
	readonly bufferedAmount: number;
	on(event: "open", listener: () => void): this;
	on(event: "error", listener: (error: unknown) => void): this;
	on(event: "close", listener: (code: number, reason: Buffer) => void): this;
	on(event: "message", listener: (data: RawData, isBinary: boolean) => void): this;
	on(event: "pong", listener: () => void): this;
	send(data: string): void;
	ping(): void;
	close(): void;
	terminate(): void;
}

export function createDesktopWebSocketFactory(ca?: string): RemoteWebSocketFactory {
	return (url, protocols) =>
		adaptNodeWebSocket(
			new NodeWebSocket(
				url,
				protocols ? [...protocols] : undefined,
				ca
					? {
							ca,
						}
					: undefined,
			),
		);
}

export function adaptNodeWebSocket(socket: NodeRemoteWebSocket): RemoteWebSocket {
	let heartbeat: ReturnType<typeof setInterval> | undefined;
	let hasPong = true;
	const adapter: RemoteWebSocket = {
		get readyState() {
			return socket.readyState;
		},
		onopen: null,
		onerror: null,
		onclose: null,
		onmessage: null,
		send(data) {
			if (socket.bufferedAmount + Buffer.byteLength(data) > MAX_PENDING_FRAME_BYTES) {
				// The remote turn and its receipt live beyond this connection.
				socket.terminate();
				throw new Error("Remote websocket write buffer is full");
			}
			socket.send(data);
		},
		close() {
			socket.close();
		},
	};
	socket.on("open", () => {
		heartbeat = setInterval(() => {
			if (socket.readyState !== NodeWebSocket.OPEN) return;
			if (!hasPong) {
				clearInterval(heartbeat);
				socket.terminate();
				return;
			}
			hasPong = false;
			socket.ping();
		}, HEARTBEAT_INTERVAL_MS);
		heartbeat.unref();
		adapter.onopen?.();
	});
	socket.on("pong", () => {
		hasPong = true;
	});
	socket.on("error", () => adapter.onerror?.());
	socket.on("close", (_code, reason) => {
		clearInterval(heartbeat);
		adapter.onclose?.({ reason: reason.toString() });
	});
	socket.on("message", (data, isBinary) => {
		adapter.onmessage?.({ data: isBinary ? data : rawDataToText(data) });
	});
	return adapter;
}

function rawDataToText(data: RawData): string {
	if (typeof data === "string") return data;
	if (Buffer.isBuffer(data)) return data.toString("utf8");
	if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
	return Buffer.concat(data).toString("utf8");
}
