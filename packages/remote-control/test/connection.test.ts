import { describe, expect, it } from "vitest";
import {
	FakeTransport,
	RemoteConnection,
	RemoteEventJournal,
	type RemoteFrame,
	type RemoteTransportHandlers,
} from "../src/index.js";

const capabilities = { chat: true, sessionRead: true } as const;

function pair() {
	const mobileTransport = new FakeTransport();
	const desktopTransport = new FakeTransport();
	mobileTransport.connectPeer(desktopTransport);
	return { mobileTransport, desktopTransport };
}

async function connectClient(
	client: RemoteConnection,
	peerTransport: FakeTransport,
	peerDeviceId = "desktop-1",
): Promise<void> {
	await peerTransport.connect({
		onFrame: (frame) => {
			if (frame.type === "hello") {
				void peerTransport.send({
					type: "hello_ack",
					protocolVersion: 1,
					connectionId: frame.connectionId,
					peerDeviceId,
				});
			}
		},
		onClose: () => undefined,
	});
	await client.connect();
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("RemoteConnection", () => {
	it("accepts work only from a handshaken route and clears its peer identity on disconnect", async () => {
		const attempts: RemoteTransportHandlers[] = [];
		const connection = new RemoteConnection(
			{
				async connect(handlers) {
					attempts.push(handlers);
				},
				async send() {},
				async close() {},
			},
			{ role: "desktop", deviceId: "host", deviceName: "Host", connectionId: "route", capabilities },
		);
		const received: string[] = [];
		connection.onEvent((event) => {
			if (event.type === "remote-request") received.push(event.request.requestId);
		});
		await connection.connect();
		const request = { type: "request", method: "session.list", requestId: "early" } as const;
		attempts[0].onFrame(request);
		attempts[0].onFrame({ type: "hello_ack", protocolVersion: 1, connectionId: "route", peerDeviceId: "phone" });
		attempts[0].onFrame({ ...request, requestId: "live" });
		attempts[0].onClose();
		expect(connection.getSnapshot().peerDeviceId).toBeUndefined();
		await connection.connect();
		attempts[1].onFrame(request);
		expect(received).toEqual(["live"]);
		await connection.close();
	});

	it("releases the transport after a failed hello so the next connection can open", async () => {
		let opened = false;
		let failHello = true;
		const connection = new RemoteConnection(
			{
				async connect() {
					if (opened) throw new Error("still open");
					opened = true;
				},
				async send() {
					if (failHello) throw new Error("hello failed");
				},
				async close() {
					opened = false;
				},
			},
			{ role: "mobile", deviceId: "phone", deviceName: "Phone", capabilities },
		);
		await expect(connection.connect()).rejects.toThrow("hello failed");
		expect(connection.getSnapshot().state).toBe("failed");
		failHello = false;
		await connection.connect();
		expect(connection.getSnapshot().state).toBe("reconnecting");
		await connection.close();
	});

	it("isolates a replacement handshake and its requests from callbacks on the old transport", async () => {
		const attempts: RemoteTransportHandlers[] = [];
		const sent: RemoteFrame[] = [];
		const connection = new RemoteConnection(
			{
				async connect(handlers) {
					attempts.push(handlers);
				},
				async send(frame) {
					sent.push(frame);
				},
				async close() {},
			},
			{ role: "mobile", deviceId: "phone", connectionId: "same", deviceName: "Phone", capabilities },
		);
		const ack = { type: "hello_ack", protocolVersion: 1, connectionId: "same", peerDeviceId: "peer" } as const;
		await connection.connect();
		const old = attempts[0];
		old.onClose();
		await Promise.all([connection.connect(), connection.connect()]);
		expect(attempts).toHaveLength(2);
		old.onFrame(ack);
		expect(connection.getSnapshot().state).toBe("reconnecting");
		attempts[1].onFrame(ack);
		const pending = connection.request("diagnostics.snapshot");
		const request = sent.at(-1);
		if (request?.type !== "request") throw new Error("missing request");
		const response = { type: "response", requestId: request.requestId, success: true } as const;
		old.onFrame({ ...response, payload: "old" });
		old.onClose();
		expect(connection.getSnapshot()).toMatchObject({ state: "online", pendingRequestCount: 1 });
		attempts[1].onFrame({ ...response, payload: "new" });
		await expect(pending).resolves.toBe("new");
		await connection.close();
	});

	it("does not send hello after close while the transport is opening", async () => {
		const sent: RemoteFrame[] = [];
		const connection = new RemoteConnection(
			{
				async connect() {},
				async send(frame) {
					sent.push(frame);
				},
				async close() {},
			},
			{ role: "mobile", deviceId: "phone", deviceName: "Phone", capabilities },
		);
		const opening = connection.connect();
		await connection.close();
		await opening;
		expect(sent).toEqual([]);
		expect(connection.getSnapshot().state).toBe("closed");
	});

	it("closes an unrecoverable replay gap and starts a distinct publisher on reconnect", async () => {
		const journal = new RemoteEventJournal("desktop-test", 256, 450);
		const { mobileTransport, desktopTransport } = pair();
		const desktop = new RemoteConnection(desktopTransport, {
			role: "desktop",
			deviceId: "desktop-1",
			deviceName: "Desktop",
			capabilities,
			eventJournal: journal,
		});
		await connectClient(desktop, mobileTransport, "phone-1");
		await desktop.emitEvent("session.message", { text: "你".repeat(100) });
		await desktop.emitEvent("session.message", { text: "好".repeat(100) });
		expect(journal.after(0).map((event) => event.sequence)).toEqual([2]);
		await mobileTransport.send({ type: "ack", sequence: 99 });
		expect(journal.after(0).map((event) => event.sequence)).toEqual([2]);
		await mobileTransport.send({ type: "resume", lastEventSequence: 0 });
		expect(desktop.getSnapshot().state).toBe("reconnecting");
		expect(journal.publisherId).not.toBe("desktop-test");
		expect(journal.after(0)).toEqual([]);
		await connectClient(desktop, mobileTransport, "phone-1");
		const event = await desktop.emitEvent("device.status");
		expect(event.sequence).toBe(1);
		expect(event.eventId).toBe(`${journal.publisherId}-event-1`);
		await mobileTransport.send({ type: "ack", sequence: 1 });
		expect(journal.canReplayFrom(1)).toBe(true);
		expect(journal.after(0)).toEqual([]);
		await desktop.close();
	});

	it("ignores a hello acknowledgement for a stale connection", async () => {
		const { mobileTransport, desktopTransport } = pair();
		const mobile = new RemoteConnection(mobileTransport, {
			role: "mobile",
			deviceId: "phone-1",
			deviceName: "Phone",
			capabilities,
			connectionId: "mobile-connection",
		});
		await desktopTransport.connect({
			onFrame: (frame) => {
				if (frame.type === "hello") {
					void desktopTransport.send({
						type: "hello_ack",
						protocolVersion: 1,
						connectionId: "stale-connection",
						peerDeviceId: "desktop-1",
					});
				}
			},
			onClose: () => undefined,
		});

		await mobile.connect();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(mobile.getSnapshot().state).toBe("connecting");
		expect(mobile.getSnapshot().peerDeviceId).toBeUndefined();
	});

	it("correlates request and response and reports RTT", async () => {
		const { mobileTransport, desktopTransport } = pair();
		let now = 100;
		const mobile = new RemoteConnection(mobileTransport, {
			role: "mobile",
			deviceId: "phone-1",
			deviceName: "Phone",
			capabilities,
			now: () => now,
			requestTimeoutMs: 100,
		});
		await desktopTransport.connect({
			onFrame: (frame) => {
				if (frame.type === "hello") {
					void desktopTransport.send({
						type: "hello_ack",
						protocolVersion: 1,
						connectionId: frame.connectionId,
						peerDeviceId: "desktop-1",
					});
				}
				if (frame.type === "request") {
					now = 125;
					void desktopTransport.send({
						type: "response",
						requestId: frame.requestId,
						success: true,
						payload: { ok: true },
					});
				}
			},
			onClose: () => undefined,
		});
		await mobile.connect();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mobile.getSnapshot().state).toBe("online");

		await expect(mobile.request("diagnostics.snapshot")).resolves.toEqual({ ok: true });
		expect(mobile.getSnapshot().lastRttMs).toBe(25);
	});

	it("moves to reconnecting on transport close and ignores duplicate events", async () => {
		const { mobileTransport, desktopTransport } = pair();
		const mobile = new RemoteConnection(mobileTransport, {
			role: "mobile",
			deviceId: "phone-1",
			deviceName: "Phone",
			capabilities,
			requestTimeoutMs: 100,
		});
		const events: string[] = [];
		mobile.onEvent((event) => {
			if (event.type === "remote-event") events.push(event.event.eventId);
		});
		await connectClient(mobile, desktopTransport);
		await desktopTransport.send({
			type: "event",
			eventId: "e1",
			sequence: 1,
			name: "session.state",
			payload: { state: "idle" },
		});
		await desktopTransport.send({
			type: "event",
			eventId: "e1",
			sequence: 1,
			name: "session.state",
			payload: { state: "idle" },
		});
		expect(events).toEqual(["e1"]);
		mobileTransport.forceDisconnect();
		expect(mobile.getSnapshot().state).toBe("reconnecting");
	});

	it("requests missing events when sequence contains a gap", async () => {
		const { mobileTransport, desktopTransport } = pair();
		const mobile = new RemoteConnection(mobileTransport, {
			role: "mobile",
			deviceId: "phone-1",
			deviceName: "Phone",
			capabilities,
		});
		const receivedByPeer: string[] = [];
		await desktopTransport.connect({
			onFrame: (frame) => {
				receivedByPeer.push(frame.type);
				if (frame.type === "hello") {
					void desktopTransport.send({
						type: "hello_ack",
						protocolVersion: 1,
						connectionId: frame.connectionId,
						peerDeviceId: "desktop-1",
					});
				}
			},
			onClose: () => undefined,
		});
		await mobile.connect();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await desktopTransport.send({ type: "event", eventId: "e2", sequence: 2, name: "session.state" });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mobile.getSnapshot().state).toBe("recovering");
		expect(receivedByPeer).toContain("resume");
		expect(mobile.getSnapshot().lastEventSequence).toBe(0);
	});
});
