// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initI18n } from "@shared/i18n";
import i18n from "i18next";
import { ModelContextSettings } from "./ModelContextSettings";
import type { ModelsConfigData } from "@preload/api-types/models";
const config: ModelsConfigData = {
	defaultModel: "custom/gemini",
	providers: {
		custom: {
			baseUrl: "https://example.test/v1",
			apiKey: "",
			models: [
				{ id: "gemini", contextWindow: 1048576 },
				{ id: "gpt-test", contextWindow: 128000 },
				{ id: "gpt-image-1", output: ["text", "image"] },
				{ id: "alias", modelId: "proxy/nano-banana" },
			],
		},
		"567api_image": { models: [{ id: "opaque" }] },
	},
};
afterEach(cleanup);
beforeAll(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
});
it("filters inside one selector as the user types, preserves selection on no matches and supports keyboard selection", async () => {
	const user = userEvent.setup();
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { models: { onChanged: () => () => {}, get: async () => config, setContextWindow: vi.fn() } },
	});
	render(<ModelContextSettings config={config} />);
	await user.click(screen.getByRole("button", { name: "模型" }));
	await user.type(screen.getByRole("combobox", { name: "查找模型" }), "gpt");
	expect(screen.getAllByRole("option")).toHaveLength(1);
	expect(screen.queryByRole("button", { name: "查找" })).toBeNull();
	expect(screen.getByText("1,048,576")).toBeDefined();
	await user.keyboard("{Enter}");
	await waitFor(() => expect(screen.getByText("128,000")).toBeDefined());
	expect(document.activeElement).toBe(screen.getByRole("button", { name: "模型" }));
	await user.click(screen.getByRole("button", { name: "模型" }));
	await user.type(screen.getByRole("combobox", { name: "查找模型" }), "missing");
	expect(screen.getByRole("status").textContent).toContain(i18n.t("settings:modelContext.noMatches"));
	expect(screen.getByText("128,000")).toBeDefined();
	await user.clear(screen.getByRole("combobox", { name: "查找模型" }));
	expect(screen.getAllByRole("option")).toHaveLength(2);
	await user.keyboard("{ArrowDown}{Enter}");
	expect(screen.queryByRole("combobox")).toBeNull();
});

it("distinguishes identical names from a single provider when choosing a context window", async () => {
	const user = userEvent.setup();
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { models: { onChanged: () => () => {} } },
	});
	const models = [
		{ id: "slow", name: "Writer", contextWindow: 32000 },
		{ id: "fast", name: "Writer", contextWindow: 64000 },
	];
	render(<ModelContextSettings config={{ providers: { local: { models } } }} />);
	await user.click(screen.getByRole("button", { name: "模型" }));
	await user.click(screen.getByRole("option", { name: /Writer.*fast/ }));
	expect(screen.getByRole("button", { name: "模型" }).textContent).toContain("fast");
	expect(screen.getByText("64,000")).toBeTruthy();
});

it("shows the automatic managed endpoint and native DeepSeek preset accurately", () => {
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { models: { onChanged: () => () => {} } },
	});
	for (const provider of [
		{ api: "openai-responses", models: [{ id: "alias", automaticApi: "openai-completions" }] },
		{ api: "openai-completions-deepseek", models: [{ id: "deepseek-chat" }] },
	]) {
		const view = render(<ModelContextSettings config={{ providers: { model: provider } }} />);
		expect(screen.getByText("自动模式当前使用：Chat Completions")).toBeDefined();
		view.unmount();
	}
	render(<ModelContextSettings config={{ providers: { custom: { api: "anthropic-messages", models: [{ id: "claude" }] } } }} />);
	expect(screen.queryByRole("button", { name: "调用协议" })).toBeNull();
});

it("saves the selected model's protocol, survives reopening and preserves it on a failed save", async () => {
	const user = userEvent.setup();
	let saved: ModelsConfigData = {
		defaultModel: "custom/codex",
		providers: {
			custom: {
				api: "openai-completions",
				models: [{ id: "codex", api: "openai-responses" }, { id: "gemini" }],
				modelOverrides: { codex: { contextWindow: 64000 } },
			},
		},
	};
	let fail = false;
	const setInferenceApi = vi.fn(async (provider: string, model: string, api: string | null) => {
		if (fail) throw new Error("fixture save failed");
		const next = structuredClone(saved);
		const overrides = (next.providers[provider].modelOverrides ??= {});
		const value = (overrides[model] ??= {});
		if (api === null) delete value.api;
		else value.api = api;
		saved = next;
	});
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: {
			models: {
				onChanged: () => () => {},
				get: async () => saved,
				setInferenceApi,
				setContextWindow: vi.fn(),
			},
		},
	});
	let view = render(<ModelContextSettings config={saved} />);
	expect(screen.getByRole("button", { name: "调用协议" }).textContent).toBe("自动");
	expect(screen.getByText("自动模式当前使用：Responses")).toBeDefined();
	await user.click(screen.getByRole("button", { name: "调用协议" }));
	await user.click(screen.getByRole("button", { name: "Chat Completions" }));
	await waitFor(() => expect(screen.getByRole("status").textContent).toContain("调用协议已保存"));
	expect(saved.providers.custom.modelOverrides?.codex).toEqual({ contextWindow: 64000, api: "openai-completions" });
	view.unmount();
	view = render(<ModelContextSettings config={saved} />);
	expect(screen.getByRole("button", { name: "调用协议" }).textContent).toBe("Chat Completions");
	fail = true;
	await user.click(screen.getByRole("button", { name: "调用协议" }));
	await user.click(screen.getByRole("button", { name: "Responses" }));
	await waitFor(() => expect(screen.getByRole("status").textContent).toContain("保存失败"));
	expect(screen.getByRole("button", { name: "调用协议" }).textContent).toBe("Chat Completions");
	fail = false;
	await user.click(screen.getByRole("button", { name: "调用协议" }));
	await user.click(screen.getByRole("button", { name: "自动" }));
	await waitFor(() => expect(saved.providers.custom.modelOverrides?.codex).toEqual({ contextWindow: 64000 }));
	expect(screen.getByRole("button", { name: "调用协议" }).textContent).toContain("自动");
	view.unmount();
});

it("enables manual reasoning metadata, chooses a default, reopens and restores automatic detection", async () => {
	const user = userEvent.setup();
	let saved: ModelsConfigData = {
		providers: {
			builtin: {
				models: [{ id: "m", reasoning: true, reasoningLevels: ["low", "high"], defaultReasoningLevel: "low" }],
			},
		},
	};
	const setReasoning = vi.fn(async (provider: string, id: string, value: unknown) => {
		const next = structuredClone(saved);
		next.providers[provider].modelOverrides = value === null ? {} : { [id]: value as Record<string, unknown> };
		saved = next;
	});
	Object.defineProperty(window, "agent567", { configurable: true, value: { models: {
		onChanged: () => () => {}, get: async () => saved, setReasoning,
	} } });
	let view = render(<ModelContextSettings config={saved} />);
	await user.click(screen.getByRole("button", { name: "思考能力与强度" }));
	await user.click(screen.getByRole("button", { name: "手动启用" }));
	expect(screen.getByRole("checkbox", { name: "low" }).getAttribute("aria-checked")).toBe("true");
	await user.click(screen.getByRole("checkbox", { name: "high" }));
	expect(screen.getByRole("checkbox", { name: "high" }).getAttribute("aria-checked")).toBe("false");
	await user.click(screen.getByRole("checkbox", { name: "high" }));
	await user.click(screen.getByRole("button", { name: "默认思考等级" }));
	await user.click(screen.getByRole("button", { name: "high" }));
	await user.click(screen.getByRole("button", { name: "保存思考设置" }));
	await screen.findByText("思考设置已保存");
	expect(setReasoning).toHaveBeenCalledWith("builtin", "m", { reasoning: true, reasoningLevels: ["low", "high"], defaultReasoningLevel: "high" });
	view.unmount();
	view = render(<ModelContextSettings config={saved} />);
	expect(screen.getByRole("checkbox", { name: "low" }).getAttribute("aria-checked")).toBe("true");
	expect(screen.getByRole("checkbox", { name: "high" }).getAttribute("aria-checked")).toBe("true");
	expect(screen.getByRole("button", { name: "默认思考等级" }).textContent).toBe("high");
	await user.click(screen.getByRole("button", { name: "思考能力与强度" }));
	await user.click(screen.getByRole("button", { name: "跟随模型元数据" }));
	await user.click(screen.getByRole("button", { name: "保存思考设置" }));
	await waitFor(() => expect(setReasoning).toHaveBeenLastCalledWith("builtin", "m", null));
});
