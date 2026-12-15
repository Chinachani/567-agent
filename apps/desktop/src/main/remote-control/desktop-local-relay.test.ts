import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { DesktopLocalRelay } from "./desktop-local-relay.js";
import { createDesktopLocalRelayCertificate } from "./desktop-local-relay-certificate.js";

describe("DesktopLocalRelay", () => {
	it("binds a phone only after hello, rejects bootstrap reuse and preserves resume after a socket loss", async () => {
		const relay = new DesktopLocalRelay();
		const tls = await createDesktopLocalRelayCertificate("127.0.0.1");
		const persist = vi.fn();
		const pairingId = "synthetic-pairing";
		const desktopSecret = "test-desktop-secret";
		const bootstrap = "test-bootstrap-secret";
		const resume = "test-resume-secret";
		const sockets: WebSocket[] = [];
		await relay.start(tls, { pairingId, desktopSecret, bootstrapSecret: bootstrap, onResumeSecret: persist }, 0);
		const base = relay.getLoopbackUrl().replace("https:", "wss:");
		function open(role: "desktop" | "mobile", secret: string, resumeSecret?: string) {
			const client = new WebSocket(
				`${base}/v1/relay/${pairingId}/${role}`,
				["vetta.remote.v1", `vetta.pairing.${secret}`, ...(resumeSecret ? [`vetta.resume.${resumeSecret}`] : [])],
				{ ca: tls.certificate },
			);
			sockets.push(client);
			return client;
		}
		function hello(
			socket: WebSocket,
			role: "desktop" | "mobile",
			id: string,
			capabilities = { chat: true, sessionRead: true },
		) {
			socket.send(
				JSON.stringify({
					type: "hello",
					protocolVersion: 1,
					role,
					deviceId: role,
					deviceName: role,
					capabilities,
					connectionId: id,
				}),
			);
		}
		try {
			let desktop = open("desktop", desktopSecret);
			await once(desktop, "open");
			hello(desktop, "desktop", "pc-first");
			const mobile = open("mobile", bootstrap, resume);
			await once(mobile, "open");
			expect(persist).not.toHaveBeenCalled();
			expect(relay.canInteract(pairingId, "pc-first", "mobile")).toBe(false);
			const ack = once(mobile, "message");
			hello(mobile, "mobile", "phone-first");
			expect(JSON.parse(String((await ack)[0]))).toMatchObject({ type: "hello_ack", connectionId: "phone-first" });
			expect(persist).toHaveBeenCalledExactlyOnceWith(resume);
			expect(relay.canInteract(pairingId, "pc-first", "mobile")).toBe(true);
			expect(relay.canInteract(pairingId, "pc-first", "another")).toBe(false);
			expect(relay.canInteract("other", "pc-first", "mobile")).toBe(false);

			const rejected = open("mobile", bootstrap, "different-phone-secret");
			await once(rejected, "error");
			expect(mobile.readyState).toBe(WebSocket.OPEN);

			const desktopClosed = once(desktop, "close");
			mobile.terminate();
			await desktopClosed;
			desktop = open("desktop", desktopSecret);
			const resumed = open("mobile", resume);
			await Promise.all([once(desktop, "open"), once(resumed, "open")]);
			const resumedAck = once(resumed, "message");
			hello(desktop, "desktop", "pc-second");
			hello(resumed, "mobile", "phone-second", { chat: false, sessionRead: true });
			expect(JSON.parse(String((await resumedAck)[0]))).toMatchObject({
				type: "hello_ack",
				connectionId: "phone-second",
			});
			expect(persist).toHaveBeenCalledTimes(1);
			expect(relay.canInteract(pairingId, "pc-first", "mobile")).toBe(false);
			expect(relay.canInteract(pairingId, "pc-second", "mobile")).toBe(false);
		} finally {
			for (const socket of sockets) socket.terminate();
			await relay.stop();
		}
	});
});
