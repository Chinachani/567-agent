import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { adaptNodeWebSocket, createDesktopWebSocketFactory, type NodeRemoteWebSocket } from "./desktop-websocket.js";

class FakeNodeWebSocket extends EventEmitter implements NodeRemoteWebSocket {
	readonly readyState = 1;
	bufferedAmount = 0;
	sent: string[] = [];
	closed = false;
	ping = vi.fn();

	send(data: string): void {
		this.sent.push(data);
	}

	close(): void {
		this.closed = true;
	}

	terminate(): void {
		this.close();
	}
}

describe("desktop Node WebSocket adapter", () => {
	it("terminates a half-open socket after a missed heartbeat and allows a responsive connection to stay open", () => {
		vi.useFakeTimers();
		try {
			const socket = new FakeNodeWebSocket();
			adaptNodeWebSocket(socket);
			socket.emit("open");
			vi.advanceTimersByTime(20_000);
			expect(socket.ping).toHaveBeenCalledOnce();
			socket.emit("pong");
			vi.advanceTimersByTime(20_000);
			expect(socket.closed).toBe(false);
			vi.advanceTimersByTime(20_000);
			expect(socket.closed).toBe(true);
			expect(socket.ping).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("disconnects a saturated connection before queuing more bytes", () => {
		const nodeSocket = new FakeNodeWebSocket();
		const socket = adaptNodeWebSocket(nodeSocket);
		nodeSocket.bufferedAmount = 4 * 1024 * 1024 - 2;
		expect(() => socket.send("你")).toThrow("write buffer is full");
		expect(nodeSocket.sent).toEqual([]);
		expect(nodeSocket.closed).toBe(true);
	});

	it("maps ws events to the platform-neutral transport contract", () => {
		const nodeSocket = new FakeNodeWebSocket();
		const socket = adaptNodeWebSocket(nodeSocket);
		let opened = false;
		let received = "";
		let closed = "";
		socket.onopen = () => {
			opened = true;
		};
		socket.onmessage = (event) => {
			received = String(event.data);
		};
		socket.onclose = (event) => {
			closed = event.reason ?? "";
		};

		nodeSocket.emit("open");
		nodeSocket.emit("message", Buffer.from("hello\n"), false);
		nodeSocket.emit("close", 1000, Buffer.from("done"));
		socket.send("outgoing");
		socket.close();

		expect(opened).toBe(true);
		expect(received).toBe("hello\n");
		expect(closed).toBe("done");
		expect(nodeSocket.sent).toEqual(["outgoing"]);
		expect(nodeSocket.closed).toBe(true);
	});

	it("connects with the Node ws implementation when no browser WebSocket global exists", async () => {
		const server = new WebSocketServer({ port: 0 });
		await new Promise<void>((resolve) => server.once("listening", resolve));
		const address = server.address();
		if (typeof address === "string" || address === null) throw new Error("WebSocket test server has no TCP port");

		const serverReceived = new Promise<string>((resolve) => {
			server.once("connection", (client) => {
				client.once("message", (data) => resolve(data.toString()));
				client.send("from-server");
			});
		});
		const socket = createDesktopWebSocketFactory()(`ws://127.0.0.1:${address.port}`);
		const clientReceived = new Promise<string>((resolve, reject) => {
			socket.onopen = () => socket.send("from-client");
			socket.onmessage = (event) => resolve(String(event.data));
			socket.onerror = () => reject(new Error("Node WebSocket adapter failed to connect"));
		});

		try {
			expect(await clientReceived).toBe("from-server");
			expect(await serverReceived).toBe("from-client");
		} finally {
			socket.close();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
