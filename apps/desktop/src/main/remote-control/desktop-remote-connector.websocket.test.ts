import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { RemoteConnection, WebSocketRemoteTransport } from "@567agent/remote-control";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DesktopRemoteConnector, type DesktopRemoteOperations } from "./desktop-remote-connector.js";

let relayPort: number;
let relayProcess: ChildProcess;

beforeAll(async () => {
	relayProcess = spawn(
		"bun",
		[resolve(__dirname, "../../../../../packages/remote-control/scripts/fake-relay-server.ts")],
		{
			cwd: resolve(__dirname, "../../../../../packages/remote-control"),
			env: { ...process.env, AGENT567_FAKE_RELAY_PORT: "0" },
			stdio: ["ignore", "pipe", "inherit"],
		},
	);
	const [ready] = await once(relayProcess.stdout!, "data", { signal: AbortSignal.timeout(4_000) });
	const match = /listening on http:\/\/127\.0\.0\.1:(\d+)/u.exec(String(ready));
	if (!match?.[1]) throw new Error("fake relay did not report its listening port");
	relayPort = Number(match[1]);
});

afterAll(() => {
	relayProcess.kill();
});

describe("DesktopRemoteConnector WebSocket integration", () => {
	it("runs a prompt through the local relay process", async () => {
		const baseUrl = `ws://127.0.0.1:${relayPort}/relay/integration`;
		const mobile = connection(`${baseUrl}/mobile`, "mobile", "phone-1", "mobile-connection");
		const desktop = connection(`${baseUrl}/desktop`, "desktop", "desktop-1", "desktop-connection");
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "runtime-session-1" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* (_sessionId, text) {
				yield { type: "delta", text: `relay:${text}` };
			},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({ state: "online" }),
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		const deltas: unknown[] = [];
		mobile.onEvent((event) => {
			if (event.type === "remote-event" && event.event.name === "session.message") deltas.push(event.event.payload);
		});

		await mobile.connect();
		await connector.start();
		await waitForOnline(mobile);
		await expect(mobile.request("session.prompt", { text: "hello" })).resolves.toEqual({
			accepted: true,
			turnId: expect.any(String),
			sessionId: "runtime-session-1",
		});
		await waitFor(() => deltas.length === 1);
		expect(deltas).toEqual([{ kind: "delta", text: "relay:hello" }]);

		await connector.stop();
		await mobile.close();
	}, 10_000);

	it("recovers a pending send after an abrupt desktop host exit without delivering it twice", async () => {
		const root = await mkdtemp(resolve(tmpdir(), "remote-desktop-crash-"));
		const baseUrl = `ws://127.0.0.1:${relayPort}/relay/crash-recovery`;
		const moduleDir = new URL("./", import.meta.url);
		const payload = { text: "check the build", turnId: "before-host-exit" };
		const desktopHost = `
import { mock } from "bun:test";
import { RemoteConnection, WebSocketRemoteTransport } from "@567agent/remote-control";
const [moduleUrl, root, relay, connectionId] = process.argv.slice(-4);
const fromFixture = (path) => new URL(path, moduleUrl).href;
mock.module(fromFixture("../logger.ts"), () => ({ getAppLogger: () => ({ info() {}, warn() {} }) }));
mock.module(fromFixture("../i18n/index.ts"), () => ({ mainT: (key) => key }));
const { DesktopRemoteConnector } = await import(fromFixture("desktop-remote-connector.ts"));
const { RemotePromptLedger } = await import(fromFixture("remote-prompt-ledger.ts"));
const { RemotePromptRecovery } = await import(fromFixture("remote-prompt-recovery.ts"));
let admitted = 0;
const connection = new RemoteConnection(new WebSocketRemoteTransport(relay), {
  role: "desktop", deviceId: "test-desktop", deviceName: "Test Desktop", connectionId,
  capabilities: { chat: true, sessionRead: true },
});
const connector = new DesktopRemoteConnector(connection, {
  createSession: async () => ({ sessionId: "test-session" }),
  openSession: async (sessionId) => ({ sessionId }),
  prompt: async function* () { admitted++; await new Promise(() => {}); },
  abort: async () => {}, resume: async () => {},
  diagnostics: async () => ({ admitted }),
}, new RemotePromptRecovery(new RemotePromptLedger(root)), "test-pairing");
await connector.start();
setInterval(() => {}, 1000);
`;
		const startDesktop = (id: string) => {
			const child = spawn("bun", ["-e", desktopHost, moduleDir.href, root, `${baseUrl}/desktop`, id], {
				cwd: resolve(__dirname, "../../.."),
				env: { ...process.env, AGENT567_HOME: root },
				stdio: ["ignore", "ignore", "inherit"],
			});
			const closed = once(child, "close");
			return async () => {
				child.kill("SIGKILL");
				await closed;
			};
		};
		const mobile = connection(`${baseUrl}/mobile`, "mobile", "test-phone", "mobile-crash-test");
		let terminateDesktop = startDesktop("desktop-original");
		try {
			await mobile.connect();
			await waitForOnline(mobile, 6_000);
			await expect(mobile.request("session.prompt", payload)).resolves.toMatchObject({ accepted: true });
			await expect(mobile.request("diagnostics.snapshot")).resolves.toEqual({ admitted: 1 });
			await terminateDesktop();
			await waitFor(() => mobile.getSnapshot().state !== "online");
			terminateDesktop = startDesktop("desktop-restarted");
			await mobile.connect();
			await waitForOnline(mobile, 6_000);
			await expect(mobile.request("session.turn.read", { turnId: payload.turnId }, "test-session")).rejects.toThrow(
				"remote.turnStatusUncertain",
			);
			await expect(
				mobile.request("session.turn.read", { turnId: "legacy-missing" }, "test-session"),
			).rejects.toThrow("remote.turnStatusUncertain");
			await expect(mobile.request("session.turn.read", { turnId: "legacy-missing" })).rejects.toThrow(
				"remote.turnStatusUncertain",
			);
			await expect(
				mobile.request("session.turn.read", { turnId: payload.turnId, supportsUncertainReceipt: true }),
			).resolves.toMatchObject({
				accepted: true,
				found: false,
				sessionId: "test-session",
			});
			await expect(mobile.request("session.prompt", payload)).resolves.toEqual({
				accepted: true,
				turnId: payload.turnId,
				sessionId: "test-session",
			});
			await expect(mobile.request("diagnostics.snapshot")).resolves.toEqual({ admitted: 0 });
		} finally {
			await Promise.all([mobile.close(), terminateDesktop()]);
			await rm(root, { recursive: true, force: true });
		}
	}, 20_000);
});

function connection(url: string, role: "mobile" | "desktop", deviceId: string, connectionId: string) {
	return new RemoteConnection(new WebSocketRemoteTransport(url), {
		role,
		deviceId,
		deviceName: deviceId,
		capabilities: { chat: true, sessionRead: true },
		connectionId,
		requestTimeoutMs: 3_000,
	});
}

async function waitFor(predicate: () => boolean): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("condition was not met");
}

async function waitForOnline(connection: RemoteConnection, timeoutMs = 3_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (connection.getSnapshot().state === "online") return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("remote connection did not become online");
}
