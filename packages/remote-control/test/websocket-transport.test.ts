import { describe, expect, it } from "vitest";
import {
	BOOTSTRAP_PROTOCOL_PREFIX,
	PAIRING_PROTOCOL_PREFIX,
	REMOTE_WEBSOCKET_PROTOCOL,
	RESUME_PROTOCOL_PREFIX,
	type RemoteWebSocket,
	WebSocketRemoteTransport,
} from "../src/index.js";

describe("WebSocketRemoteTransport", () => {
	it.each(["invalid-json", new Uint8Array(1)])(
		"releases a rejected frame's socket before reconnecting (%j)",
		async (data) => {
			const old = fakeSocket();
			const current = fakeSocket();
			let socket = old;
			const transport = new WebSocketRemoteTransport("wss://relay.example", () => socket);
			const events: string[] = [];
			old.close = () => {
				events.push("released");
				old.onclose?.({});
			};
			const handlers = { onFrame: () => events.push("frame"), onClose: () => events.push("close") };
			const first = transport.connect(handlers);
			old.onopen?.();
			await first;
			old.onmessage?.({ data });
			expect(events).toEqual(["released", "close"]);
			socket = current;
			const second = transport.connect(handlers);
			current.onopen?.();
			await second;
			const frame = { data: '{"type":"ack","sequence":1}' };
			old.onmessage?.(frame);
			current.onmessage?.(frame);
			expect(events).toEqual(["released", "close", "frame"]);
			await transport.close();
		},
	);

	it("does not settle a replacement socket or deliver frames from the previous one", async () => {
		const old = fakeSocket();
		const current = fakeSocket();
		let socket = old;
		const transport = new WebSocketRemoteTransport("wss://relay.example", () => socket);
		const received: string[] = [];
		const handlers = { onFrame: () => received.push("frame"), onClose: () => received.push("close") };
		const first = transport.connect(handlers);
		old.onopen?.();
		await first;
		await transport.close();
		socket = current;
		const second = transport.connect(handlers);
		old.onerror?.();
		old.onclose?.({});
		current.onopen?.();
		await second;
		const message = { data: '{"type":"ack","sequence":1}' };
		old.onmessage?.(message);
		current.onmessage?.(message);
		expect(received).toEqual(["frame"]);
		await transport.close();
	});

	it("keeps the pairing token out of the network URL and offers it as a WebSocket protocol", async () => {
		let openedUrl: string | undefined;
		let openedProtocols: readonly string[] | undefined;
		const socket = fakeSocket();
		const transport = new WebSocketRemoteTransport(
			"wss://relay.example/v1/relay/pairing-id/mobile#pairing_secret_12345678901234567890",
			(url, protocols) => {
				openedUrl = url;
				openedProtocols = protocols;
				queueMicrotask(() => socket.onopen?.());
				return socket;
			},
		);

		await transport.connect({ onFrame: () => undefined, onClose: () => undefined });

		expect(openedUrl).toBe("wss://relay.example/v1/relay/pairing-id/mobile");
		expect(openedProtocols).toEqual([
			REMOTE_WEBSOCKET_PROTOCOL,
			`${PAIRING_PROTOCOL_PREFIX}pairing_secret_12345678901234567890`,
		]);
	});

	it("offers one-time bootstrap and resume credentials without exposing them in the URL", async () => {
		let openedUrl: string | undefined;
		let openedProtocols: readonly string[] | undefined;
		const socket = fakeSocket();
		const transport = new WebSocketRemoteTransport(
			"wss://relay.example/v1/relay/pairing-id/mobile#pairing=bootstrap-secret&bootstrap=desktop-bootstrap&resume=mobile-resume",
			(url, protocols) => {
				openedUrl = url;
				openedProtocols = protocols;
				queueMicrotask(() => socket.onopen?.());
				return socket;
			},
		);

		await transport.connect({ onFrame: () => undefined, onClose: () => undefined });

		expect(openedUrl).toBe("wss://relay.example/v1/relay/pairing-id/mobile");
		expect(openedProtocols).toEqual([
			REMOTE_WEBSOCKET_PROTOCOL,
			`${PAIRING_PROTOCOL_PREFIX}bootstrap-secret`,
			`${BOOTSTRAP_PROTOCOL_PREFIX}desktop-bootstrap`,
			`${RESUME_PROTOCOL_PREFIX}mobile-resume`,
		]);
	});
});

function fakeSocket(): RemoteWebSocket {
	return {
		readyState: 0,
		onopen: null,
		onerror: null,
		onclose: null,
		onmessage: null,
		send: () => undefined,
		close: () => undefined,
	};
}
