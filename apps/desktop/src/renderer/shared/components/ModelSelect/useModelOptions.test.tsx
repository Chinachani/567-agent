// @vitest-environment jsdom

import { localModelsConfigAtom, remoteProvidersAtom } from "@shared/store/atoms";
import { selectableDefaultModelAtom } from "@shared/store/model-catalog-atoms";
import type { ModelsConfigData } from "@preload/api";
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useModelOptions } from "./useModelOptions";

// 只替换会发请求的 modelCatalog；原模块还重新导出了 localModelsConfigAtom 等，不能整个换掉。
vi.mock("@shared/store/model-catalog", async (importOriginal) => ({
	...(await importOriginal<typeof import("@shared/store/model-catalog")>()),
	modelCatalog: { revalidate: vi.fn(async () => undefined) },
}));

function renderOptions(config: ModelsConfigData, remote: Record<string, unknown> = {}) {
	const store = createStore();
	store.set(localModelsConfigAtom, config);
	store.set(remoteProvidersAtom, remote);
	const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
	return renderHook(() => useModelOptions(), { wrapper }).result.current;
}

const config: ModelsConfigData = {
	defaultModel: "deepseek/chat",
	providers: {
		deepseek: { displayName: "DeepSeek", disabled: true, models: [{ id: "chat" }, { id: "reasoner" }] },
		kimi: { displayName: "Kimi", models: [{ id: "k2" }] },
	},
};

it("shares one option projection across pickers until a catalog changes", () => {
	const store = createStore();
	store.set(localModelsConfigAtom, config);
	const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
	const first = renderHook(() => useModelOptions(), { wrapper });
	const second = renderHook(() => useModelOptions(), { wrapper });
	expect(first.result.current.options).toBe(second.result.current.options);
	expect(first.result.current.grouped).toBe(second.result.current.grouped);
	const old = first.result.current.options;
	act(() => store.set(remoteProvidersAtom, { docs: { models: [{ id: "new" }] } }));
	expect(first.result.current.options).not.toBe(old);
	expect(second.result.current.options.map((model) => model.key)).toEqual(["kimi/k2", "docs/new"]);
});

it("resolves the selector API from a manual choice, the automatic route and the provider default", () => {
	const { options } = renderOptions({
		providers: {
			"567api": {
				api: "openai-responses",
				modelOverrides: { manual: { api: "openai-responses" } },
				models: [
					{ id: "manual", automaticApi: "openai-completions" },
					{ id: "alias", automaticApi: "openai-completions" },
					{ id: "other" },
				],
			},
		},
	});
	expect(options.map((option) => option.api)).toEqual(["openai-responses", "openai-completions", "openai-responses"]);
});

describe("useModelOptions 停用的服务商", () => {
	it("被停用（disabled）的服务商不出现在模型选项与分组里", () => {
		const { options, grouped } = renderOptions(config);

		expect(options.map((option) => option.key)).toEqual(["kimi/k2"]);
		expect([...grouped.keys()]).toEqual(["kimi"]);
	});

	it("重新启用后又会出现", () => {
		const { options } = renderOptions({
			...config,
			providers: { ...config.providers, deepseek: { displayName: "DeepSeek", models: [{ id: "chat" }] } },
		});

		expect(options.map((option) => option.key)).toEqual(["deepseek/chat", "kimi/k2"]);
	});

	it("默认模型属于被停用的服务商时不再当作默认，避免自动选中一个不可用的模型", () => {
		expect(renderOptions(config).defaultKey).toBeUndefined();
		expect(renderOptions({ ...config, defaultModel: "kimi/k2" }).defaultKey).toBe("kimi/k2");
	});
});

it("shows the current Go default label while preserving provider IDs and custom names", () => {
	const legacy = { displayName: "Vetta Go", models: [{ id: "chat" }] };
	const local = { providers: { "vetta-go": legacy, custom: legacy } };
	const { options, labelFor } = renderOptions(local, { "agent567-go": { ...legacy, displayName: "vetta-go" } });
	expect(options.map((option) => option.key)).toEqual(["vetta-go/chat", "custom/chat", "agent567-go/chat"]);
	expect(labelFor("vetta-go")).toBe("567 Agent Go");
	expect(labelFor("agent567-go")).toBe("567 Agent Go");
	expect(labelFor("custom")).toBe("Vetta Go");
	const custom = { ...legacy, displayName: "Vetta Go Labs" };
	expect(renderOptions({ providers: { "vetta-go": custom } }).labelFor("vetta-go")).toBe("Vetta Go Labs");
});

it("filters proxy names, upstream aliases and dedicated groups for both local and remote models", () => {
	const data = {
		defaultModel: "proxy/legacy",
		providers: {
			proxy: { models: [
				{ id: "legacy", modelId: "relay/gemini-3-pro-image/4k", output: ["text", "image"] },
				{ id: "vip-gpt-image-2", modelId: "alias" },
				{ id: "sort", modelId: "bge-reranker-v2" },
				{ id: "vision", input: ["image"], output: ["text"] },
			] },
			"567api_image": { models: [{ id: "opaque", output: ["text"] }] },
			"567api_123": { displayName: "567 · 绘图专用 (2x)", models: [{ id: "x" }] },
		},
	};
	const result = renderOptions(data, { cloud: { models: [{ id: "slot", name: "Nano Banana Pro" }, { id: "chat" }] } });
	expect(result.options.map((option) => option.key)).toEqual(["proxy/vision", "cloud/chat"]);
	expect(result.defaultKey).toBeUndefined();
	const store = createStore();
	store.set(localModelsConfigAtom, data);
	expect(store.get(selectableDefaultModelAtom)).toBeNull();
	for (const key of ["567api_image/removed", "proxy/old/banana-pro/2K", "567api_123/gone", "proxy/sort"]) {
		store.set(localModelsConfigAtom, { ...data, defaultModel: key });
		expect(store.get(selectableDefaultModelAtom)).toBeNull();
		expect(renderOptions({ ...data, defaultModel: key }).defaultKey).toBeUndefined();
	}
});
