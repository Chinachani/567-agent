import { encodeRemoteFrame, parseRemoteFrame } from "./protocol.js";
import type { RemoteFrame, RemoteTransport, RemoteTransportHandlers } from "./types.js";

export interface RemoteWebSocket {
	readonly readyState: number;
	onopen: (() => void) | null;
	onerror: (() => void) | null;
	onclose: ((event: { reason?: string }) => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	send(data: string): void;
	close(): void;
}

export type RemoteWebSocketFactory = (url: string, protocols?: readonly string[]) => RemoteWebSocket;

export const REMOTE_WEBSOCKET_PROTOCOL = "vetta.remote.v1";
export const PAIRING_PROTOCOL_PREFIX = "vetta.pairing.";
export const BOOTSTRAP_PROTOCOL_PREFIX = "vetta.bootstrap.";
export const RESUME_PROTOCOL_PREFIX = "vetta.resume.";

/** WebSocket adapter with no dependency on DOM, Electron, or a specific runtime. */
export class WebSocketRemoteTransport implements RemoteTransport {
	private socket: RemoteWebSocket | undefined;
	private connectReject: ((error: Error) => void) | undefined;
	private connectTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private readonly url: string,
		private readonly createSocket: RemoteWebSocketFactory = defaultWebSocketFactory,
	) {}

	async connect(handlers: RemoteTransportHandlers): Promise<void> {
		if (this.socket) throw new Error("remote websocket is already connected");
		const { url, pairingToken, bootstrapToken, resumeToken } = splitPairingTarget(this.url);
		const protocols = pairingToken
			? [
					REMOTE_WEBSOCKET_PROTOCOL,
					`${PAIRING_PROTOCOL_PREFIX}${pairingToken}`,
					...(bootstrapToken ? [`${BOOTSTRAP_PROTOCOL_PREFIX}${bootstrapToken}`] : []),
					...(resumeToken ? [`${RESUME_PROTOCOL_PREFIX}${resumeToken}`] : []),
				]
			: undefined;
		const socket = this.createSocket(url, protocols);
		this.socket = socket;
		socket.onmessage = (event) => {
			if (this.socket === socket) this.handleMessage(socket, event.data, handlers);
		};
		socket.onclose = (event) => {
			if (this.socket !== socket) return;
			this.socket = undefined;
			this.settleConnect(new Error(event.reason || "remote websocket closed before opening"));
			handlers.onClose(event.reason);
		};
		await new Promise<void>((resolve, reject) => {
			this.connectReject = reject;
			this.connectTimer = setTimeout(
				() => this.settleConnect(new Error("remote websocket connection timed out")),
				15_000,
			);
			socket.onopen = () => {
				if (this.socket === socket) this.settleConnect(undefined, resolve);
			};
			socket.onerror = () => {
				if (this.socket === socket) this.settleConnect(new Error("remote websocket connection failed"));
			};
		}).catch(async (error) => {
			if (this.socket === socket) await this.close();
			throw error;
		});
	}

	async send(frame: RemoteFrame): Promise<void> {
		if (!this.socket) throw new Error("remote websocket is not connected");
		this.socket.send(encodeRemoteFrame(frame));
	}

	async close(): Promise<void> {
		this.releaseSocket();
	}

	private releaseSocket(): void {
		this.settleConnect(new Error("remote websocket connection closed"));
		const socket = this.socket;
		this.socket = undefined;
		socket?.close();
	}

	private settleConnect(error?: Error, resolve?: () => void): void {
		if (this.connectTimer) clearTimeout(this.connectTimer);
		this.connectTimer = undefined;
		const reject = this.connectReject;
		this.connectReject = undefined;
		if (error) reject?.(error);
		else resolve?.();
	}

	private handleMessage(socket: RemoteWebSocket, data: unknown, handlers: RemoteTransportHandlers): void {
		if (typeof data !== "string") {
			this.releaseSocket();
			handlers.onClose("remote websocket returned a non-text frame");
			return;
		}
		for (const line of data.split("\n").filter(Boolean)) {
			if (this.socket !== socket) return;
			try {
				handlers.onFrame(parseRemoteFrame(line));
			} catch {
				if (this.socket !== socket) return;
				this.releaseSocket();
				handlers.onClose("remote websocket returned an invalid frame");
				return;
			}
		}
	}
}

export function splitPairingTarget(target: string): {
	readonly url: string;
	readonly pairingToken?: string;
	readonly bootstrapToken?: string;
	readonly resumeToken?: string;
} {
	const separator = target.indexOf("#");
	if (separator < 0) return { url: target };
	const fragment = target.slice(separator + 1);
	const url = target.slice(0, separator);
	if (!fragment) return { url };
	if (!fragment.includes("=")) return { url, pairingToken: fragment };
	const values = new URLSearchParams(fragment);
	const pairingToken = values.get("pairing") ?? undefined;
	const bootstrapToken = values.get("bootstrap") ?? undefined;
	const resumeToken = values.get("resume") ?? undefined;
	return { url, pairingToken, bootstrapToken, resumeToken };
}

function defaultWebSocketFactory(url: string, protocols?: readonly string[]): RemoteWebSocket {
	if (typeof globalThis.WebSocket !== "function") {
		throw new Error("WebSocket is not available in this runtime");
	}
	return new globalThis.WebSocket(url, protocols ? [...protocols] : undefined) as unknown as RemoteWebSocket;
}
