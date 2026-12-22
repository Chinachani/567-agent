import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT567_HOME_ENV } from "@567agent/action-rpc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopConfig } from "./desktop-config-store.js";

const temporaryRoots: string[] = [];
let previousHome: string | undefined;

/** desktop-config.json 的路径在模块加载时算好，所以每个用例重置模块并重设 AGENT567_HOME。 */
async function loadStoreWithConfig(config: Record<string, unknown> | undefined): Promise<{
	readDesktopConfig: () => Promise<DesktopConfig>;
	readConfigSync: () => DesktopConfig;
	readScreenControlConfigSync: () => DesktopConfig["screenControl"];
	updateDesktopConfig: (
		mutate: (config: DesktopConfig) => DesktopConfig | Promise<DesktopConfig>,
	) => Promise<DesktopConfig>;
}> {
	const home = await mkdtemp(join(tmpdir(), "vetta-config-"));
	temporaryRoots.push(home);
	process.env[AGENT567_HOME_ENV] = home;
	if (config) {
		await writeFile(join(home, "desktop-config.json"), JSON.stringify(config), "utf8");
	}
	vi.resetModules();
	return await import("./desktop-config-store.js");
}

beforeEach(() => {
	previousHome = process.env[AGENT567_HOME_ENV];
});

afterEach(async () => {
	if (previousHome === undefined) delete process.env[AGENT567_HOME_ENV];
	else process.env[AGENT567_HOME_ENV] = previousHome;
	await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("external Agent authorization", () => {
	it.each([{}, { agentBridgeSendEnabled: "true", agentBridgeApprovalEnabled: "true" }])(
		"defaults to off for older or invalid config %o",
		async (fixture) => {
			const store = await loadStoreWithConfig(fixture);
			expect(await store.readDesktopConfig()).toMatchObject({
				agentBridgeSendEnabled: false,
				agentBridgeApprovalEnabled: false,
				agentBridgeApprovalMode: fixture.agentBridgeApprovalEnabled === "true" ? "deny" : "review",
			});
		},
	);

	it("migrates the legacy approval switch and prefers the explicit permission mode", async () => {
		const legacy = await loadStoreWithConfig({ agentBridgeApprovalEnabled: true });
		expect((await legacy.readDesktopConfig()).agentBridgeApprovalMode).toBe("ask");

		const explicit = await loadStoreWithConfig({
			agentBridgeApprovalEnabled: false,
			agentBridgeApprovalMode: "review",
		});
		expect((await explicit.readDesktopConfig()).agentBridgeApprovalMode).toBe("review");
	});

	it("retains the selected CLI path when saving the setting and reloading the configuration", async () => {
		const externalAgentCliPaths = { codex: "/custom/codex" };
		const store = await loadStoreWithConfig({ externalAgentCliPaths });
		await store.updateDesktopConfig((config) => ({ ...config, agentBridgeSendEnabled: true }));
		expect((await store.readDesktopConfig()).agentBridgeApprovalEnabled).toBe(false);
		await store.updateDesktopConfig((config) => ({ ...config, agentBridgeApprovalEnabled: true }));
		vi.resetModules();
		const restarted = await import("./desktop-config-store.js");
		expect(await restarted.readDesktopConfig()).toMatchObject({
			agentBridgeSendEnabled: true,
			agentBridgeApprovalEnabled: true,
			agentBridgeApprovalMode: "ask",
			externalAgentCliPaths,
		});
	});

	it("restores the previous project list from the config backup after a torn primary write", async () => {
		const store = await loadStoreWithConfig({ projects: [{ path: "/workspace/project" }] });
		await store.updateDesktopConfig((config) => ({ ...config, language: "en" }));
		const home = temporaryRoots.at(-1);
		if (!home) throw new Error("Test home was not created");
		await writeFile(join(home, "desktop-config.json"), '{"projects":', "utf8");

		expect(await store.readDesktopConfig()).toMatchObject({
			projects: [{ path: "/workspace/project" }],
		});
	});
});

describe("defaultAgentMode 兼容旧字段名", () => {
	it("只有旧 agentMode 字段的配置仍能读出", async () => {
		const store = await loadStoreWithConfig({ agentMode: "coding" });
		expect((await store.readDesktopConfig()).defaultAgentMode).toBe("coding");
	});

	it("新字段优先于旧字段", async () => {
		const store = await loadStoreWithConfig({ agentMode: "coding", defaultAgentMode: "work" });
		expect((await store.readDesktopConfig()).defaultAgentMode).toBe("work");
	});

	it("两个字段都没有时回落 work", async () => {
		const store = await loadStoreWithConfig({});
		expect((await store.readDesktopConfig()).defaultAgentMode).toBe("work");
	});

	it("配置文件不存在时回落 work", async () => {
		const store = await loadStoreWithConfig(undefined);
		expect((await store.readDesktopConfig()).defaultAgentMode).toBe("work");
	});
});

describe("updateDesktopConfig", () => {
	it("keeps the selected update mirror across unrelated settings saves", async () => {
		const store = await loadStoreWithConfig({ updateSource: "gh-proxy" });
		expect((await store.readDesktopConfig()).updateSource).toBe("gh-proxy");
		await store.updateDesktopConfig((config) => ({ ...config, language: "en" }));
		expect((await store.readDesktopConfig()).updateSource).toBe("gh-proxy");
	});

	it.each([undefined, "unknown-source"])(
		"uses GitHub for a missing or unsupported update source (%s)",
		async (updateSource) => {
			const store = await loadStoreWithConfig({ updateSource });
			expect((await store.readDesktopConfig()).updateSource).toBe("github");
		},
	);

	it("preserves independent fields when concurrent updates overlap", async () => {
		const store = await loadStoreWithConfig({});
		let startFirstMutation!: () => void;
		let releaseFirstMutation!: () => void;
		const firstMutationStarted = new Promise<void>((resolve) => {
			startFirstMutation = resolve;
		});
		const firstMutationGate = new Promise<void>((resolve) => {
			releaseFirstMutation = resolve;
		});

		const first = store.updateDesktopConfig(async (config) => {
			startFirstMutation();
			await firstMutationGate;
			return { ...config, language: "en" };
		});
		await firstMutationStarted;
		const second = store.updateDesktopConfig((config) => ({
			...config,
			remoteControl: { relayBaseUrl: "https://relay.example" },
		}));
		releaseFirstMutation();
		await Promise.all([first, second]);

		const config = await store.readDesktopConfig();
		expect(config.language).toBe("en");
		expect(config.remoteControl?.relayBaseUrl).toBe("https://relay.example");
	});
});

describe("appshot configuration patches", () => {
	it("keeps the selected gesture when disabling appshot", async () => {
		const { mergeAppshotConfig } = await import("./desktop-config-store.js");

		expect(mergeAppshotConfig({ enabled: true, gesture: "both-alt" }, { enabled: false })).toEqual({
			enabled: false,
			gesture: "both-alt",
		});
	});
});

it("retains updater preferences and the previous installed version across unrelated writes and a restart", async () => {
	const preferences = {
		automaticCheck: false,
		checkIntervalMinutes: 360,
		automaticDownload: false,
		showReminder: false,
	};
	const store = await loadStoreWithConfig({
		updatePreferences: preferences,
		lastRunVersion: "1.5.0",
		previousRunVersion: "1.4.4",
		updateSource: "gh-proxy",
	});
	await store.updateDesktopConfig((config) => ({ ...config, language: "en" }));
	vi.resetModules();
	const restarted = await import("./desktop-config-store.js");
	expect(await restarted.readDesktopConfig()).toMatchObject({
		updatePreferences: preferences,
		previousRunVersion: "1.4.4",
		updateSource: "gh-proxy",
		language: "en",
	});
});

describe("local screen permissions", () => {
	it("never revives screen access from a backup made before revocation", async () => {
		const enabled = { observeEnabled: true, inputEnabled: true };
		const disabled = { observeEnabled: false, inputEnabled: false };
		const store = await loadStoreWithConfig({ screenControl: enabled, language: "en" });
		expect(store.readScreenControlConfigSync()).toEqual({
			observeEnabled: true,
			inputEnabled: process.platform === "linux" || process.platform === "win32",
		});
		await store.updateDesktopConfig((config) => ({ ...config, screenControl: disabled }));
		expect(store.readScreenControlConfigSync()).toEqual(disabled);
		await writeFile(join(temporaryRoots.at(-1)!, "desktop-config.json"), "{");
		expect(store.readScreenControlConfigSync()).toEqual(disabled);
		expect(store.readConfigSync()).toMatchObject({ language: "en", screenControl: disabled });
		expect(await store.readDesktopConfig()).toMatchObject({ language: "en", screenControl: disabled });
	});
	it.each([undefined, {}, { observeEnabled: "true", inputEnabled: true }, { inputEnabled: true }])(
		"fails closed with old or invalid settings %o",
		async (screenControl) => {
			const store = await loadStoreWithConfig({ screenControl, remoteControl: { inputEnabled: true } });
			expect((await store.readDesktopConfig()).screenControl).toEqual({
				observeEnabled: false,
				inputEnabled: false,
			});
		},
	);
	it("persists both explicit grants independently from remote control", async () => {
		const screenControl = { observeEnabled: true, inputEnabled: true };
		const store = await loadStoreWithConfig({ screenControl });
		expect((await store.readDesktopConfig()).screenControl).toEqual(screenControl);
	});
});
