import type { AgentProcessSpec } from "@567agent/agent-bridge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ resolve: vi.fn(), spawn: vi.fn() }));
vi.mock("electron", () => ({ session: { defaultSession: { resolveProxy: fake.resolve } } }));
vi.mock("@567agent/agent-bridge/node", () => ({
	spawnAgentLineProcess: fake.spawn,
	AgentExecutableNotFoundError: class extends Error {},
}));

import { openLocalAgentProcess } from "./local-line-process.js";

const spec: AgentProcessSpec = { command: "agy", args: ["acp"], cwd: "/project" };
beforeEach(() => {
	vi.clearAllMocks();
	for (const key of [
		"HTTP_PROXY",
		"HTTPS_PROXY",
		"ALL_PROXY",
		"http_proxy",
		"https_proxy",
		"all_proxy",
		"NO_PROXY",
		"no_proxy",
	])
		vi.stubEnv(key, "");
});
afterEach(() => vi.unstubAllEnvs());

it("starts a local client with Electron's system proxy and retains per-process environment", async () => {
	fake.resolve.mockResolvedValue("PROXY proxy.test:8080");
	await openLocalAgentProcess({ ...spec, env: { CUSTOM_CLIENT_SETTING: "keep" } });
	expect(fake.spawn).toHaveBeenCalledWith({
		...spec,
		env: {
			HTTP_PROXY: "http://proxy.test:8080",
			HTTPS_PROXY: "http://proxy.test:8080",
			NO_PROXY: "127.0.0.1,localhost,::1",
			CUSTOM_CLIENT_SETTING: "keep",
		},
	});
});

it("respects explicit proxy settings from the parent and process spec", async () => {
	vi.stubEnv("https_proxy", "http://parent.test:8080");
	await openLocalAgentProcess(spec);
	expect(fake.resolve).not.toHaveBeenCalled();
	await openLocalAgentProcess({ ...spec, env: { HTTPS_PROXY: "http://chosen.test:8080" } });
	expect(fake.resolve).not.toHaveBeenCalled();
	expect(fake.spawn).toHaveBeenLastCalledWith({ ...spec, env: { HTTPS_PROXY: "http://chosen.test:8080" } });
});

it("still opens a local client when system proxy lookup fails", async () => {
	fake.resolve.mockRejectedValue(new Error("system proxy unavailable"));
	await openLocalAgentProcess(spec);
	expect(fake.spawn).toHaveBeenCalledWith({ ...spec, env: {} });
});
