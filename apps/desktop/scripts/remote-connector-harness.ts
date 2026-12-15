import { RemoteConnection, WebSocketRemoteTransport } from "@567agent/remote-control";
import type { DesktopRemoteOperations } from "../src/main/remote-control/desktop-remote-connector.js";

import "./remote-connector-harness-env.mjs";
const { DesktopRemoteConnector } = await import("../src/main/remote-control/desktop-remote-connector.js");

const port = Number(process.env.AGENT567_FAKE_RELAY_PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local relay port");
const connection = new RemoteConnection(
	new WebSocketRemoteTransport(`ws://127.0.0.1:${port}/relay/mobile-desktop-e2e/desktop`),
	{
		role: "desktop",
		deviceId: "desktop-harness",
		deviceName: "Desktop E2E Harness",
		capabilities: { chat: true, sessionRead: true },
		connectionId: "desktop-harness-connection",
	},
);

const operations: DesktopRemoteOperations = {
	listSessions: async () => [],
	createSession: async () => ({ sessionId: "desktop-e2e-session" }),
	openSession: async (sessionId) => ({ sessionId }),
	prompt: async function* (_sessionId, text) {
		yield { type: "delta", text: `desktop:${text}` };
		yield { type: "state", payload: { state: "completed" } };
	},
	abort: async () => undefined,
	resume: async () => undefined,
	diagnostics: async () => ({ state: "online", harness: true }),
};

const connector = new DesktopRemoteConnector(connection, operations);
await connector.start();
console.info("[remote-connector-harness] online");

const stop = async (): Promise<void> => {
	await connector.stop();
	process.exit(0);
};
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
