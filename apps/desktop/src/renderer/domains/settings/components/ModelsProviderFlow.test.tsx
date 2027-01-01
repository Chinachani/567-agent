// @vitest-environment jsdom
import i18n from "i18next";
import { initI18n } from "@shared/i18n";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmDialogAtom } from "@shared/store/atoms";
import { toastsAtom } from "@shared/store/toast-atoms";
import { getDefaultStore } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useModelsSettingsModel } from "./useModelsSettingsModel";
import { ModelsSettingsView } from "./ModelsSettingsView";
import type { ImageGenerationSettingsModel } from "./useImageGenerationSettingsModel";
import { localModelsConfigAtom, modelCatalog } from "../../../shared/store/model-catalog";
import type { ModelsConfigData } from "../../../../preload/api";

vi.mock("../ai-assist", () => ({ SettingsAiAssist: () => null }));
vi.mock("./ImageGenerationSettingsSection", () => ({ ImageGenerationSettingsSection: () => null }));

let disk: ModelsConfigData;
beforeEach(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
	disk = { providers: {} };
	getDefaultStore().set(localModelsConfigAtom, null);
	modelCatalog.reset();
	// Only fake preload's external main/storage boundary. Hook, catalog sync, Jotai are real.
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: {
			models: {
				get: async () => structuredClone(disk),
				set: async (value: ModelsConfigData) => {
					disk = structuredClone(value);
				},
				fetchRemote: async () => ({ providers: {} }),
				onChanged: () => () => undefined,
			},
			appMonitor: { recordEvent: () => undefined },
		},
	});
});

it("loads the preset catalog only on first visit and reuses the visited panel", async () => {
	const list = vi.fn(async () => ({ providers: [], catalogSource: "live" as const }));
	window.agent567.models.listPresets = list;
	window.agent567.models.onPresetsUpdated = () => () => {};
	function Page({ source }: { source: "local" | "presets" }) {
		return (
			<ModelsSettingsView
				model={useModelsSettingsModel()}
				imageGeneration={{} as ImageGenerationSettingsModel}
				tabs={{ value: source, onValueChange: vi.fn() }}
			/>
		);
	}
	const view = render(<Page source="local" />);
	await screen.findByRole("button", { name: "添加服务商" });
	expect(list).not.toHaveBeenCalled();
	view.rerender(<Page source="presets" />);
	await waitFor(() => expect(list).toHaveBeenCalledOnce());
	view.rerender(<Page source="local" />);
	view.rerender(<Page source="presets" />);
	expect(list).toHaveBeenCalledOnce();
	view.unmount();
});

it("shows the model sync progress, updates the reasoning selector, and supports retry after partial sync", async () => {
	const provider = "567api_gpt_pro";
	const modelId = "gateway-test-model";
	disk = {
		defaultModel: `${provider}/${modelId}`,
		providers: { [provider]: { baseUrl: "https://api.567.wiki/v1", api: "openai-responses", models: [{ id: modelId }] } },
	};
	const syncLatestModels = vi.fn(async () => {
		disk.providers[provider].models = [{ id: modelId, reasoning: true, reasoningLevels: ["low", "high"] }];
		return { catalogSynced: false, groups: "synced" as const };
	});
	window.agent567.api567 = { ...window.agent567.api567, syncLatestModels };
	const paints: FrameRequestCallback[] = [];
	const animationFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => paints.push(callback));
	function TestPage(): JSX.Element {
		return (
			<ModelsSettingsView
				model={useModelsSettingsModel()}
				imageGeneration={{} as ImageGenerationSettingsModel}
				tabs={{ value: "local", onValueChange: vi.fn() }}
			/>
		);
	}
	try {
		const user = userEvent.setup();
		render(<TestPage />);
		await user.click(await screen.findByRole("button", { name: "同步最新模型" }));
		expect(screen.getByRole("button", { name: "正在同步模型…" }).hasAttribute("disabled")).toBe(true);
		expect(syncLatestModels).not.toHaveBeenCalled();
		await act(async () => {
			while (paints.length) paints.shift()?.(0);
		});
		expect(syncLatestModels).toHaveBeenCalledOnce();
		const retry = await screen.findByRole("button", { name: "同步最新模型" });
		expect(retry.hasAttribute("disabled")).toBe(false);
		expect(getDefaultStore().get(toastsAtom).at(-1)?.message).toContain("公开模型资料更新失败");
		const selector = screen.getByRole("button", { name: i18n.t("settings:defaultModelSection.rowTitle") });
		expect(selector.textContent).toContain(i18n.t("common:modelSelect.reasoningLevel.low"));
	} finally {
		animationFrame.mockRestore();
	}
});
async function addProvider(baseUrl: string) {
	const hook = renderHook(() => useModelsSettingsModel());
	await waitFor(() => expect(hook.result.current.config).not.toBeNull());
	act(() => hook.result.current.onStartAddProvider());
	act(() => hook.result.current.setProviderForm((previous) => ({ ...previous, name: "my-proxy", baseUrl })));
	await act(async () => {
		await hook.result.current.onAddProvider();
	});
	expect(disk.providers["my-proxy"].baseUrl).toBe(baseUrl);
	expect(hook.result.current.config?.providers["my-proxy"].baseUrl).toBe(baseUrl);
	expect(hook.result.current.addingProvider).toBe(false);
	return hook;
}
it("pulls models, selects new entries, saves their parameters and preserves manually configured models", async () => {
	const hook = await addProvider("https://proxy.example.test/v1");
	const existing = { id: "manual", contextWindow: 99999, contextWindowSource: "manual" as const };
	await act(async () =>
		hook.result.current.saveConfig({
			providers: { "my-proxy": { ...disk.providers["my-proxy"], models: [existing] } },
		}),
	);
	window.agent567.models.fetchProviderModels = vi.fn(async () => ({
		models: ["manual", "new"],
		modelDefinitions: [
			{ id: "manual", contextWindow: 1 },
			{
				id: "new",
				contextWindow: 131072,
				contextWindowSource: "api" as const,
				maxTokens: 8192,
				input: ["text", "image"],
				reasoningLevels: ["high", "low"],
				reasoning: true,
			},
		],
	}));
	await act(async () => hook.result.current.onFetchProviderModels("my-proxy"));
	expect(hook.result.current.fetchedModels?.selected).toEqual(["new"]);
	await act(async () => hook.result.current.onApplyFetchedModels("my-proxy"));
	expect(disk.providers["my-proxy"].models).toEqual([
		existing,
		expect.objectContaining({
			id: "new",
			contextWindow: 131072,
			input: ["text", "image"],
			reasoningLevels: ["high", "low"],
		}),
	]);
	hook.unmount();
	const reopened = renderHook(() => useModelsSettingsModel());
	await waitFor(() =>
		expect(reopened.result.current.config?.providers["my-proxy"].models).toEqual(disk.providers["my-proxy"].models),
	);
});

describe("用户新增自定义供应商 → 保存 → 设置页可继续编辑", () => {
	it("普通自建 URL 保存后出现在 providerNames（正常对照）", async () => {
		const hook = await addProvider("https://proxy.example.test/openai/v1");
		expect(hook.result.current.providerNames).toEqual(["my-proxy"]);
	});
	it("路径含官方域名文字的自建 URL 保存后仍可编辑", async () => {
		const hook = await addProvider("https://proxy.example.test/openai/api.567.wiki/v1");
		expect(new URL(disk.providers["my-proxy"].baseUrl!).hostname).toBe("proxy.example.test");
		expect(hook.result.current.providerNames).toEqual(["my-proxy"]);
	});
	it.each(["https://a.567.wiki/v1", "https://api.567.wiki/v1"])(
		"内置服务商在 %s 仍归在线路与分组设置内",
		async (baseUrl) => {
			disk = { providers: { "567api": { baseUrl, displayName: "567 API" } } };
			const hook = renderHook(() => useModelsSettingsModel());
			await waitFor(() => expect(hook.result.current.config).not.toBeNull());
			expect(hook.result.current.providerNames).toEqual([]);
		},
	);
});

it("keeps an unsaved provider form after storage failure, reports it, then allows retry", async () => {
	const hook = renderHook(() => useModelsSettingsModel());
	await waitFor(() => expect(hook.result.current.config).not.toBeNull());
	act(() => {
		hook.result.current.onStartAddProvider();
		hook.result.current.setProviderForm((form) => ({
			...form,
			name: "retry-me",
			baseUrl: "https://example.test/v1",
		}));
	});
	const set = vi.spyOn(window.agent567.models, "set").mockRejectedValueOnce(new Error("read-only"));
	await act(async () => {
		await hook.result.current.onAddProvider();
	});
	expect(hook.result.current.addingProvider).toBe(true);
	expect(hook.result.current.providerForm.name).toBe("retry-me");
	expect(hook.result.current.saving).toBe(false);
	expect(getDefaultStore().get(toastsAtom).at(-1)?.message).toContain("未能保存");
	expect(disk.providers["retry-me"]).toBeUndefined();
	await act(async () => {
		await hook.result.current.onAddProvider();
	});
	expect(set).toHaveBeenCalledTimes(2);
	expect(disk.providers["retry-me"]).toBeDefined();
	expect(hook.result.current.addingProvider).toBe(false);
});

it("rejects duplicate provider names and invalid model limits without overwriting configuration", async () => {
	const hook = await addProvider("https://original.test/v1");
	act(() => {
		hook.result.current.onStartAddProvider();
		hook.result.current.setProviderForm((form) => ({
			...form,
			name: "my-proxy",
			baseUrl: "https://overwrite.test/v1",
		}));
	});
	await act(async () => {
		await hook.result.current.onAddProvider();
	});
	expect(disk.providers["my-proxy"].baseUrl).toBe("https://original.test/v1");
	act(() => {
		hook.result.current.onStartAddModel("my-proxy");
		hook.result.current.setModelForm((form) => ({
			...form,
			id: "invalid",
			contextWindow: "-1",
			maxTokens: "Infinity",
		}));
	});
	await act(async () => {
		await hook.result.current.onAddModel("my-proxy");
	});
	expect(disk.providers["my-proxy"].models).toEqual([]);
	expect(hook.result.current.addingModelFor).toBe("my-proxy");
});

it("confirms removal, keeps data on cancel, and leaves failed deletes available for retry", async () => {
	const hook = await addProvider("https://example.test/v1");
	await act(async () => hook.result.current.onDeleteProvider("my-proxy"));
	expect(disk.providers["my-proxy"]).toBeDefined();
	act(() => getDefaultStore().set(confirmDialogAtom, null));
	expect(disk.providers["my-proxy"]).toBeDefined();
	await act(async () => hook.result.current.onDeleteProvider("my-proxy"));
	vi.spyOn(window.agent567.models, "set").mockRejectedValueOnce(new Error("read-only"));
	act(() => getDefaultStore().get(confirmDialogAtom)?.onConfirm(false));
	await waitFor(() => expect(hook.result.current.saving).toBe(false));
	expect(disk.providers["my-proxy"]).toBeDefined();
	await act(async () => hook.result.current.onDeleteProvider("my-proxy"));
	act(() => getDefaultStore().get(confirmDialogAtom)?.onConfirm(false));
	await waitFor(() => expect(disk.providers["my-proxy"]).toBeUndefined());
});

it("rejects drawing defaults and keeps the provider editable when saving old settings", async () => {
	const hook = await addProvider("https://example.test/v1");
	const models = [{ id: "vision" }, { id: "legacy", modelId: "relay/banana-pro/v2" }, { id: "chat" }];
	await act(async () =>
		hook.result.current.saveConfig({ providers: { "my-proxy": { models } }, defaultModel: "my-proxy/vision" }),
	);
	await act(async () => hook.result.current.onSetDefaultModel("my-proxy", "legacy"));
	expect(disk.defaultModel).toBe("my-proxy/vision");
	await act(async () => hook.result.current.onChangeDefaultModel("my-proxy/chat"));
	expect(disk.defaultModel).toBe("my-proxy/chat");
	await act(async () => hook.result.current.saveConfig({ ...disk, defaultModel: "my-proxy/legacy" }));
	expect(disk.defaultModel).toBeUndefined();
	expect(disk.providers["my-proxy"].models).toEqual(models);
});

it("confirms deleting a model and clears its default only after confirmation", async () => {
	const hook = await addProvider("https://example.test/v1");
	await act(async () =>
		hook.result.current.saveConfig({
			providers: { "my-proxy": { models: [{ id: "m" }] } },
			defaultModel: "my-proxy/m",
		}),
	);
	await act(async () => hook.result.current.onDeleteModel("my-proxy", "m"));
	expect(disk.defaultModel).toBe("my-proxy/m");
	expect(disk.providers["my-proxy"].models).toHaveLength(1);
	act(() => getDefaultStore().get(confirmDialogAtom)?.onConfirm(false));
	await waitFor(() => expect(disk.providers["my-proxy"].models).toHaveLength(0));
	expect(disk.defaultModel).toBeUndefined();
});
