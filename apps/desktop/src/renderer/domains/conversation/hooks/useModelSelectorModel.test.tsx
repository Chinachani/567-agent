// @vitest-environment jsdom

import { selectedModelAtom } from "@shared/store/atoms";
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { isImageGenerationModel, type ModelSelectorScope, useModelSelectorModel } from "./useModelSelectorModel";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@shared/store/model-catalog", async (importOriginal) => ({
	...(await importOriginal<typeof import("@shared/store/model-catalog")>()),
	modelCatalog: { revalidate: vi.fn(async () => undefined) },
}));

vi.mock("@shared/components/ModelSelect/useModelOptions", () => {
	const option = (provider: string, modelId: string) => ({
		provider,
		modelId,
		displayName: modelId,
		key: `${provider}/${modelId}`,
	});
	const options = [
		option("cli-proxy-api.google", "gemini-3.8-flash-high"),
		option("cli-proxy-api.responses", "gpt-5.5"),
		option("cli-proxy-api.google", "gemini-3.1-flash-image"),
		option("openai", "gpt-image-2"),
		option("proxy", "text-embedding-3-large"),
		{ ...option("proxy", "route"), retrievalOnly: true },
		{ ...option("proxy", "relay/Nano Banana Pro/4K"), imageOnly: false },
		option("567api_image", "nano-banana-2.1"),
		option("567api_image", "seedream-v5.5"),
	];
	return {
		useModelOptions: () => ({
			options,
			nonChatKeys: new Set(["567api_image/nano-banana-2.1", "567api_image/seedream-v5.5"]),
			grouped: new Map([["cli-proxy-api.google", options]]),
			defaultKey: undefined,
			iconFor: () => undefined,
			labelFor: (provider: string) => provider,
		}),
	};
});

beforeEach(() => {
	localStorage.clear();
});

it("updates the current window model without persisting a cross-window preference", () => {
	const store = createStore();
	store.set(selectedModelAtom, "vetta-go/stale");
	const scope: ModelSelectorScope = {
		modelKey: "cli-proxy-api.responses/gpt-5.5",
		onModelSelect: vi.fn(),
		onReasoningSelect: vi.fn(),
	};
	const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
	const { result } = renderHook(() => useModelSelectorModel({ updateActiveSession: false, scope }), { wrapper });

	act(() => result.current.viewProps.onModelSelect("cli-proxy-api.google/gemini-3.8-flash-high"));

	expect(scope.onModelSelect).toHaveBeenCalledWith("cli-proxy-api.google/gemini-3.8-flash-high", undefined);
	expect(store.get(selectedModelAtom)).toBe("cli-proxy-api.google/gemini-3.8-flash-high");
	expect(localStorage.length).toBe(0);
});

it("hides pure image generation models from the conversation picker", () => {
	const store = createStore();
	const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
	const { result } = renderHook(() => useModelSelectorModel({ updateActiveSession: false }), { wrapper });

	expect(result.current.viewProps.groups.flatMap((group) => group.models.map((model) => model.modelId))).toEqual([
		"gemini-3.8-flash-high",
		"gpt-5.5",
	]);
	expect(isImageGenerationModel({ provider: "openai", modelId: "gpt-image-2", displayName: "GPT Image 2", key: "openai/gpt-image-2" })).toBe(true);
});


it.each(["567api_image/seedream-v5.5", "567api_image/legacy", "proxy/relay/Nano Banana Pro/4K"])("replaces saved drawing model %s with a conversational default", (key) => {
	const store = createStore();
	store.set(selectedModelAtom, key);
	const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
	renderHook(() => useModelSelectorModel({ updateActiveSession: false }), { wrapper });
	expect(store.get(selectedModelAtom)).toBe("cli-proxy-api.google/gemini-3.8-flash-high");
});
