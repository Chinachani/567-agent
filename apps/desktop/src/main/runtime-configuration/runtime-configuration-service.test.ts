import {
	CODING_AGENT_COMPACTION_CONFIGURATION,
	CODING_AGENT_COMPACTION_CONFIGURATION_ID,
	CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID,
	CODING_AGENT_TOOL_ROUND_LIMIT_CONFIGURATION,
} from "@567agent/coding-agent/settings";
import { CODING_IMAGE_CONFIGURATION_ID, VETTA_OCR_CONFIGURATION_ID } from "@567agent/runtime-tools";
import { describe, expect, it, vi } from "vitest";
import {
	DesktopRuntimeConfigurationService,
	type DesktopRuntimeConfigurationServiceDependencies,
} from "./runtime-configuration-service.js";

function createHarness(initialSettings: Record<string, unknown> = {}) {
	let agentSettings: Record<string, unknown> = structuredClone(initialSettings);
	const logger = { info: vi.fn(), warn: vi.fn() };
	const dependencies: DesktopRuntimeConfigurationServiceDependencies = {
		readAgentSettings: () => agentSettings,
		updateAgentSettings: (mutate) => {
			agentSettings = structuredClone(agentSettings);
			mutate(agentSettings);
		},
		logger,
	};
	return {
		service: new DesktopRuntimeConfigurationService(dependencies),
		logger,
		readAgentSettings: () => agentSettings,
	};
}

describe("DesktopRuntimeConfigurationService", () => {
	it("exposes only built-in definitions with their consumers", async () => {
		expect(CODING_AGENT_COMPACTION_CONFIGURATION).toBeTypeOf("object");
		const harness = createHarness();
		const catalog = await harness.service.list();

		expect(catalog.entries.map(({ configurationId }) => configurationId)).toEqual([
			CODING_AGENT_COMPACTION_CONFIGURATION_ID,
			CODING_IMAGE_CONFIGURATION_ID,
			CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID,
			CODING_AGENT_TOOL_ROUND_LIMIT_CONFIGURATION.id,
			VETTA_OCR_CONFIGURATION_ID,
		]);
		expect(
			catalog.entries.find(({ configurationId }) => configurationId === CODING_IMAGE_CONFIGURATION_ID)?.consumers,
		).toContainEqual({
			kind: "runtime",
			id: "model-input-images",
			support: "native",
		});
		await harness.service.close();
	});

	it("applies tool rounds only to interactive conversations and keeps independent model budgets", async () => {
		const harness = createHarness({ toolRoundLimit: { enabled: true, maxRounds: -1 } });
		const { service } = harness;
		const id = CODING_AGENT_TOOL_ROUND_LIMIT_CONFIGURATION.id;
		expect(service.readTurnLimits("conversation")).toEqual({ maxModelCalls: null, maxToolCalls: null });
		await service.set(id, { enabled: true, maxRounds: 8 });
		await service.set(CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID, { enabled: true, maxCalls: 42 });
		for (const maxRounds of [0, -1, 1.5, "2", Number.MAX_SAFE_INTEGER + 1]) {
			await expect(service.set(id, { maxRounds })).rejects.toThrow();
		}
		for (const scope of ["conversation", "project"] as const) {
			expect(service.readTurnLimits(scope)).toEqual({ maxModelCalls: 42, maxToolCalls: null, maxToolRounds: 8 });
		}
		for (const scope of ["subagent", "automation", "batch", "im-claw", "kb-processing", "cli"] as const) {
			expect(service.readTurnLimits(scope)).toEqual({ maxModelCalls: 42 });
		}
		await service.close();
	});

	it("presents the existing 20% free-space setting as an 80% used-context threshold", async () => {
		const harness = createHarness({
			compaction: {
				enabled: true,
				reserveTokens: 36_000,
				minFreePercent: 20,
				keepRecentTokens: 20_000,
			},
		});

		const catalog = await harness.service.list();
		expect(
			catalog.entries.find(({ configurationId }) => configurationId === CODING_AGENT_COMPACTION_CONFIGURATION_ID)
				?.value,
		).toEqual({
			enabled: true,
			reserveTokens: 36_000,
			contextThresholdPercent: 80,
			keepRecentTokens: 20_000,
		});
		await harness.service.close();
	});

	it("persists context compaction settings and exposes them to the next Turn", async () => {
		const harness = createHarness();
		await harness.service.set(CODING_AGENT_COMPACTION_CONFIGURATION_ID, {
			enabled: false,
			reserveTokens: 24_000,
			contextThresholdPercent: 85,
			keepRecentTokens: 12_000,
		});

		expect(harness.readAgentSettings().compaction).toEqual({
			enabled: false,
			reserveTokens: 24_000,
			minFreePercent: 15,
			keepRecentTokens: 12_000,
		});
		expect(harness.service.readCompactionSettings()).toEqual({
			enabled: false,
			reserveTokens: 24_000,
			minFreePercent: 15,
			keepRecentTokens: 12_000,
		});
		await expect(
			harness.service.set(CODING_AGENT_COMPACTION_CONFIGURATION_ID, { contextThresholdPercent: 101 }),
		).rejects.toThrow("contextThresholdPercent");
		await harness.service.close();
	});

	it("defaults to unlimited, retains the chosen count when disabled, and preserves adjacent settings", async () => {
		const harness = createHarness({ custom: { keep: true }, compaction: { enabled: false } });
		expect(harness.service.readModelCallLimit()).toEqual({ enabled: false, maxCalls: 100 });
		await harness.service.set(CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID, { enabled: true, maxCalls: 250 });
		await harness.service.set(CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID, { enabled: false });
		expect(harness.service.readModelCallLimit()).toEqual({ enabled: false, maxCalls: 250 });
		expect(harness.readAgentSettings()).toMatchObject({ custom: { keep: true }, compaction: { enabled: false } });
		await expect(
			harness.service.set(CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID, { maxCalls: 0 }),
		).rejects.toThrow();
		expect(harness.service.readModelCallLimit()).toEqual({ enabled: false, maxCalls: 250 });
		await harness.service.set(CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID, { enabled: true });
		expect(harness.service.readModelCallLimit()).toEqual({ enabled: true, maxCalls: 250 });
		await harness.service.close();
	});

	it("uses safe defaults for damaged stored limits and can repair them with a complete valid value", async () => {
		const harness = createHarness({ modelCallLimit: { enabled: false, maxCalls: -1 } });
		expect(harness.service.readModelCallLimit()).toEqual({ enabled: false, maxCalls: 100 });
		await harness.service.set(CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID, { enabled: true, maxCalls: 200 });
		expect(harness.service.readModelCallLimit()).toEqual({ enabled: true, maxCalls: 200 });
		await harness.service.close();
	});

	it("persists OCR configuration independently and preserves its local default", async () => {
		const harness = createHarness();
		await harness.service.set(VETTA_OCR_CONFIGURATION_ID, { cacheResults: false });
		expect(harness.readAgentSettings().ocr).toEqual({
			defaultProviderId: "desktop-app:ppocrv5",
			remoteProviderPolicy: "ask",
			cacheResults: false,
			defaultOutput: "text",
		});
		await expect(
			harness.service.set(VETTA_OCR_CONFIGURATION_ID, { remoteProviderPolicy: "sometimes" }),
		).rejects.toThrow("remote provider policy");
		await harness.service.close();
	});

	it("validates and persists nested image patches as a complete configuration", async () => {
		const harness = createHarness();
		await harness.service.set(CODING_IMAGE_CONFIGURATION_ID, { resize: { maxWidth: 640 } });

		const images = harness.readAgentSettings().images as Record<string, unknown>;
		expect((images.resize as Record<string, unknown>).maxWidth).toBe(640);
		expect((images.resize as Record<string, unknown>).maxHeight).toBe(1280);
		expect(harness.logger.info).toHaveBeenCalledWith("runtime configuration updated", {
			configurationId: CODING_IMAGE_CONFIGURATION_ID,
		});
		expect(JSON.stringify(harness.logger.info.mock.calls)).not.toContain("640");
		await expect(
			harness.service.set(CODING_IMAGE_CONFIGURATION_ID, { requestBudget: { lowWatermarkBytes: 20_000_000 } }),
		).rejects.toThrow("low watermark");
		await harness.service.close();
	});

	it("rejects configuration ids the host does not own", async () => {
		const harness = createHarness();
		await expect(harness.service.set("plugin.demo.settings", { mode: "safe" })).rejects.toThrow("not editable");
		await harness.service.close();
	});
});
