import { describe, expect, it } from "vitest";
import { parsePluginManifest } from "../src/manifest.js";

const baseManifest = {
	id: "agent-codex",
	name: "Codex Bridge",
	version: "0.1.0",
	pluginApiVersion: "^2.0.0",
	entry: "dist/mf-manifest.json",
	moduleFederation: { remoteName: "agent_codex", expose: "./plugin" },
};

describe("plugin external-agent provider manifest", () => {
	it("accepts a host-owned Codex adapter declaration", () => {
		const manifest = parsePluginManifest({
			...baseManifest,
			providers: {
				agentBridge: [{
					id: "codex",
					adapter: "codex-app-server-v1",
					label: "Codex",
					capabilities: ["catalog", "groups", "resume", "prompt", "status"],
				}],
			},
		});
		expect(manifest.providers?.agentBridge?.[0]).toMatchObject({ id: "codex", adapter: "codex-app-server-v1" });
	});

	it.each([
		["dsh", "dsh-sdk-jsonrpc-v1"],
		["pi", "pi-rpc-v1"],
		["claude", "claude-stream-json-v1"],
		["opencode", "opencode-acp-v1"],
		["antigravity", "antigravity-acp-v1"],
	] as const)("accepts the %s host-owned adapter declaration", (id, adapter) => {
		const manifest = parsePluginManifest({
			...baseManifest,
			providers: {
				agentBridge: [{
					id,
					adapter,
					label: id,
					capabilities: ["catalog", "resume", "prompt", "status"],
				}],
			},
		});
		expect(manifest.providers?.agentBridge?.[0]).toMatchObject({ id, adapter });
	});

	it("rejects an adapter outside the host allowlist", () => {
		expect(() => parsePluginManifest({
			...baseManifest,
			providers: { agentBridge: [{ id: "codex", adapter: "arbitrary-command", label: "Codex", capabilities: ["catalog"] }] },
		})).toThrow("providers.agentBridge");
	});
});
