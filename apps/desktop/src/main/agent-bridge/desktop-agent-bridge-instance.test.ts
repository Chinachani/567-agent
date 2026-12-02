import { expect, it, vi } from "vitest";
import { getDesktopAgentBridge } from "./desktop-agent-bridge-instance.js";

const { listPlugins } = vi.hoisted(() => ({ listPlugins: vi.fn((): unknown[] => []) }));
vi.mock("electron", () => ({ app: { once: vi.fn() } }));
vi.mock("../plugins/plugin-catalog.js", () => ({ listPlugins }));
vi.mock("../config/desktop-config-store.js", () => ({
	onDesktopConfigChanged: vi.fn(),
	readConfigSync: () => ({ externalAgentCliPaths: { codex: "/custom/codex" } }),
}));
vi.mock("../projects/project-service-instance.js", () => ({
	getDesktopProjectService: () => ({ list: async () => ({ projects: [] }) }),
}));
vi.mock("../ssh/ssh-host-service-instance.js", () => ({ getSshHostService: () => ({ list: async () => [] }) }));
vi.mock("../ssh/ssh-runtime.js", () => ({ getSshConnection: vi.fn() }));
vi.mock("./local-client-detection.js", () => ({
	detectLocalClient: (_client: string, executable?: string) => ({ executable }),
}));

it("registers built-in Codex without a plugin and exposes only one Codex with legacy plugins installed", async () => {
	const bridge = getDesktopAgentBridge();
	const codex = { id: "codex", configuredExecutable: "/custom/codex", detectedExecutable: "/custom/codex" };
	expect((await bridge.sources()).clients).toEqual([expect.objectContaining(codex)]);

	listPlugins.mockReturnValue([
		{
			id: "agent-codex",
			enabled: true,
			grantedPermissions: ["agent.session.read"],
			agentBridgeProviders: [{ id: "codex", label: "Old Codex plugin" }],
		},
		{
			id: "agent-dsh",
			enabled: true,
			grantedPermissions: ["agent.session.read"],
			agentBridgeProviders: [{ id: "dsh", label: "DSH" }],
		},
		{
			id: "agent-pi",
			enabled: true,
			grantedPermissions: [],
			agentBridgeProviders: [{ id: "pi", label: "Pi" }],
		},
	]);
	expect((await bridge.sources()).clients).toEqual([
		expect.objectContaining({ ...codex, label: "Codex" }),
		expect.objectContaining({ id: "dsh", pluginId: "agent-dsh" }),
	]);
});
