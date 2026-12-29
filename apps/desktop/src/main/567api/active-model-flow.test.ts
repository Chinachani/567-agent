import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModelReasoningPreset } from "@567agent/ai/reasoning-presets";
import { createCodingAgentAuthRuntime } from "@567agent/coding-agent/host-services";
import { NodeTransactionalTextStorage } from "@567agent/runtime-node/host";
import type { IpcRenderer, WebContents } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Api567Api } from "../../preload/api-types/567api.js";

const state = vi.hoisted(() => ({
	home: "",
	listedModels: [] as unknown[],
	compatibleModels: [] as unknown[],
	compatibleHeaders: [] as Record<string, string>[],
	compatibleStatus: 200,
	catalogUnavailable: false,
	vendorFeedUnavailable: false,
	catalogLevels: ["low", "high"],
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));
vi.mock("node:https", async () => {
	const { EventEmitter } = await import("node:events");
	const { PassThrough } = await import("node:stream");
	return {
		default: {
			request: (url: URL, options: { headers: Record<string, string> }, receive: (response: unknown) => void) => {
				const request = new EventEmitter();
				return Object.assign(request, {
					write() {},
					destroy(error: Error) {
						request.emit("error", error);
					},
					end() {
						const group = url.searchParams.get("group");
						let status = 200;
						let data: unknown;
						if (url.pathname === "/api/user/self/groups") {
							data = { 反重力Gemini: { ratio: 1 }, "chat GPT pro": { ratio: 1 } };
						} else if (url.pathname === "/v1/models") {
							state.compatibleHeaders.push(options.headers);
							status = state.compatibleStatus;
							data = state.compatibleModels;
						} else if (url.pathname.startsWith("/api/token")) {
							data = {
								items: [
									{
										id: 1,
										status: 1,
										name: "567 Agent [反重力Gemini]",
										group: "反重力Gemini",
										key: "sk-fixture-model-key-long-enough",
									},
									{
										id: 2,
										status: 1,
										name: "567 Agent [画图]",
										group: "画图",
										key: "sk-fixture-image-key-long-enough",
									},
								],
							};
						} else if (group === "画图") {
							data = ["fixture-image", "nano-banana-2.1", "seedream-v5.5"];
						} else {
							data = group === "chat GPT pro" ? ["gpt-test"] : state.listedModels;
						}
						const response = Object.assign(new PassThrough(), { statusCode: status, headers: {} });
						queueMicrotask(() => {
							receive(response);
							response.end(JSON.stringify({ success: true, data }));
						});
					},
				});
			},
		},
	};
});
vi.mock("@567agent/action-rpc", () => ({ getAgent567HomePath: () => state.home }));
vi.mock("electron", () => ({
	net: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) },
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
	BrowserWindow: { getAllWindows: () => [] },
	safeStorage: {
		isEncryptionAvailable: () => true,
		getSelectedStorageBackend: () => "gnome_libsecret",
		encryptString: (value: string) => Buffer.from(value),
		decryptString: (value: Buffer) => value.toString(),
	},
}));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info() {}, warn() {}, error() {} }) }));
// These flows exercise account/model persistence, without attaching to live agent runtimes.
vi.mock("../agent-runtime/host-services.js", () => ({ refreshSharedModelRouting: vi.fn() }));
vi.mock("../models/model-settings-host.js", () => ({
	getDesktopModelSettingsService: () => ({
		getConfig: async () => JSON.parse(readFileSync(join(state.home, "models.json"), "utf8")),
		replaceConfig: async (config: unknown) => writeFileSync(join(state.home, "models.json"), JSON.stringify(config)),
	}),
}));

let api: Api567Api;
const publicCatalogFetch = vi.fn(async (url: string, _options?: RequestInit) => {
	if (state.catalogUnavailable) return new Response(null, { status: 503 });
	if (url.endsWith("/vendors.json")) {
		if (state.vendorFeedUnavailable) return new Response(null, { status: 503 });
		return Response.json({ success: true, data: [{ name: "Google", icon: "Gemini.Color", status: 1 }] });
	}
	if (url.endsWith("/newapi/models.json")) {
		return Response.json({
			success: true,
			data: [{ model_name: "from-catalog", vendor_name: "Google", status: 1, name_rule: 0, tags: "推理" }],
		});
	}
	if (!url.endsWith("/all.json")) throw new Error(`Unexpected public catalog URL: ${url}`);
	return Response.json({
		google: {
			name: "Google",
			models: {
				"from-catalog": {
					limit: { context: 128000, output: 8192 },
					modalities: { input: ["text", "image", "pdf"], output: ["text"] },
					reasoning_options: [{ type: "effort", values: state.catalogLevels }],
				},
			},
		},
		other: {
			name: "Other gateway",
			models: { "from-catalog": { reasoning_levels: ["medium"], limit: { context: 32000 } } },
		},
	});
});

beforeEach(async () => {
	vi.resetModules();
	vi.useFakeTimers();
	state.home = mkdtempSync(join(tmpdir(), "567-active-model-"));
	state.handlers.clear();
	state.listedModels = ["gemini-3.8-flash-high", "gemini-3-flash"];
	state.compatibleModels = [];
	state.compatibleHeaders = [];
	state.compatibleStatus = 200;
	state.catalogUnavailable = false;
	state.vendorFeedUnavailable = false;
	state.catalogLevels = ["low", "high"];
	publicCatalogFetch.mockClear();
	vi.stubGlobal("fetch", publicCatalogFetch);
	writeFileSync(
		join(state.home, "567api-session.json"),
		JSON.stringify({
			isLoggedIn: true,
			accessToken: "fixture-account",
			username: "fixture-user",
			groups: [
				{ name: "反重力Gemini", ratio: 1 },
				{ name: "chat GPT pro", ratio: 1 },
			],
		}),
	);
	writeFileSync(
		join(state.home, "models.json"),
		JSON.stringify({
			defaultModel: "567api_gpt_pro/gpt-test",
			providers: {
				"567api_gpt_pro": { apiKey: "fixture-gpt", models: [{ id: "gpt-test" }] },
				"567api_gemini_sale": {
					apiKey: "fixture-gemini",
					modelOverrides: { "gemini-3-flash": { contextWindow: 64000, api: "openai-responses" } },
					models: [{ id: "gemini-3.8-flash-high" }, { id: "gemini-3-flash" }],
				},
			},
		}),
	);
	const { register567ApiIpc } = await import("./ipc.js");
	const { create567Api } = await import("../../preload/apis/567api.js");
	const mainFrame = {};
	const owner = { mainFrame, isDestroyed: () => false } as unknown as WebContents;
	register567ApiIpc(owner);
	api = create567Api({
		invoke: async (channel: string, ...args: unknown[]) =>
			state.handlers.get(channel)!({ sender: owner, senderFrame: mainFrame }, ...args),
	} as IpcRenderer).api567;
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	rmSync(state.home, { recursive: true, force: true });
});

it("denies unknown call details and protects the content channel from untrusted frames", async () => {
	await expect(api.getLocalUsageCallDetail("unlisted-call")).resolves.toBeNull();
	const detail = state.handlers.get("agent567:usage:local-detail")!;
	await expect(detail({ sender: {}, senderFrame: {} }, "unlisted-call")).rejects.toThrow("Untrusted renderer");
});

it("syncs public and group-only model metadata through the public desktop command", async () => {
	state.listedModels = [
		"from-catalog",
		{ id: "gateway-only", context_window: 64000 },
		{ id: "gateway-denied", modelId: "from-catalog", reasoning: false },
		"gateway-unknown",
	];
	state.compatibleModels = [
		{
			id: "gateway-only",
			capabilities: { input: { office: true } },
			context_window: 50000,
			max_output_tokens: 10240,
			reasoning_levels: ["high", "max"],
			default_reasoning_level: "max",
		},
		{ id: "gateway-denied", reasoning_levels: ["high"] },
		"gateway-unknown",
		"outside-this-group",
	];
	const syncHandler = state.handlers.get("vetta:567api:sync-latest-models")!;
	expect(() => syncHandler({})).toThrow("Untrusted renderer");
	expect(await api.syncLatestModels()).toEqual({ catalogSynced: true, groups: "synced" });
	expect(publicCatalogFetch).toHaveBeenCalledTimes(3);
	for (const [, options] of publicCatalogFetch.mock.calls) {
		expect(options).toMatchObject({ credentials: "omit", headers: { Accept: "application/json" } });
		expect(new Headers(options?.headers).has("authorization")).toBe(false);
	}
	expect(state.compatibleHeaders).toContainEqual(
		expect.objectContaining({
			Authorization: "Bearer fixture-gemini",
			"X-567-Group": encodeURIComponent("反重力Gemini"),
		}),
	);
	const saved = JSON.parse(readFileSync(join(state.home, "models.json"), "utf8"));
	const models = saved.providers["567api_gemini_sale"].models;
	expect(models.map((model: { id: string }) => model.id)).toEqual([
		"from-catalog",
		"gateway-only",
		"gateway-denied",
		"gateway-unknown",
	]);
	expect(models[0]).toMatchObject({ contextWindow: 128000, contextWindowSource: "catalog", input: ["text", "image"] });
	expect(getModelReasoningPreset(models[0])).toEqual({ levels: ["low", "high"], default: "low" });
	expect(models[1]).toMatchObject({ contextWindow: 64000, contextWindowSource: "api", maxTokens: 10240 });
	expect(getModelReasoningPreset(models[1])).toEqual({ levels: ["high", "max"], default: "max" });
	expect(models[2].reasoning).toBe(false);
	expect(getModelReasoningPreset(models[2])).toBeUndefined();
	expect(models[3].reasoning).toBeUndefined();
	const { createDesktopModelRuntime } = await import("../models/desktop-model-runtime.js");
	const auth = createCodingAgentAuthRuntime(new NodeTransactionalTextStorage(join(state.home, "auth.json")));
	const runtime = createDesktopModelRuntime(auth, join(state.home, "models.json"));
	expect(runtime.find("567api_gemini_sale", "gateway-only")).toMatchObject({
		officeInput: true,
		reasoning: true,
		reasoningLevels: ["high", "max"],
		defaultReasoningLevel: "max",
	});
	expect(saved.defaultModel).toBe("567api_gpt_pro/gpt-test");
	expect(saved.providers["567api_gemini_sale"].modelOverrides["gemini-3-flash"]).toEqual({
		contextWindow: 64000,
		api: "openai-responses",
	});

	state.catalogLevels = ["minimal", "max"];
	expect(await api.syncLatestModels()).toEqual({ catalogSynced: true, groups: "synced" });
	expect(
		JSON.parse(readFileSync(join(state.home, "models.json"), "utf8")).providers["567api_gemini_sale"].models[0]
			.reasoningLevels,
	).toEqual(["minimal", "max"]);
	expect(publicCatalogFetch).toHaveBeenCalledTimes(6);
	vi.resetModules();
	const catalog = await import("../models/api567-model-metadata.js");
	const reloaded = await catalog.loadApi567ModelCatalog();
	expect(catalog.enrichApi567Model({ id: "from-catalog" }, reloaded.catalog).reasoningLevels).toEqual([
		"minimal",
		"max",
	]);
	expect(publicCatalogFetch).toHaveBeenCalledTimes(6);
});

it("discovers and withdraws Office input via /models even for a complete group listing", async () => {
	state.listedModels = [
		{
			id: "complete",
			context_window: 64000,
			max_output_tokens: 10240,
			input: ["text"],
			output: ["text"],
			reasoning: false,
		},
	];
	state.compatibleModels = [{ id: "complete", magpie_chat_office: true }];
	const readModel = () =>
		JSON.parse(readFileSync(join(state.home, "models.json"), "utf8")).providers["567api_gemini_sale"].models[0];
	await api.syncLatestModels();
	expect(readModel().officeInput).toBe(true);
	state.compatibleModels = ["complete"];
	await api.syncLatestModels();
	expect(readModel().officeInput).toBeUndefined();
});

it("keeps the last model catalog when public updates fail and honors explicitly empty groups", async () => {
	state.listedModels = ["from-catalog"];
	expect(await api.syncLatestModels()).toEqual({ catalogSynced: true, groups: "synced" });
	state.catalogUnavailable = true;
	state.compatibleStatus = 503;
	expect(await api.syncLatestModels()).toEqual({ catalogSynced: false, groups: "synced" });
	const configPath = join(state.home, "models.json");
	expect(
		JSON.parse(readFileSync(configPath, "utf8")).providers["567api_gemini_sale"].models[0].reasoningLevels,
	).toEqual(["low", "high"]);
	state.listedModels = [];
	state.compatibleModels = ["outside-this-group"];
	expect(await api.syncLatestModels()).toEqual({ catalogSynced: false, groups: "synced" });
	expect(JSON.parse(readFileSync(configPath, "utf8")).providers["567api_gemini_sale"].models).toEqual([]);
});

it("installs catalog model capabilities without the optional vendor icon feed", async () => {
	state.vendorFeedUnavailable = true;
	state.listedModels = ["from-catalog"];
	expect(await api.syncLatestModels()).toEqual({ catalogSynced: true, groups: "synced" });
	const config = JSON.parse(readFileSync(join(state.home, "models.json"), "utf8"));
	expect(config.providers["567api_gemini_sale"].models[0]).toMatchObject({
		contextWindow: 128000,
		reasoningLevels: ["low", "high"],
	});
	vi.resetModules();
	const metadata = await import("../models/api567-model-metadata.js");
	const result = await metadata.loadApi567ModelCatalog();
	expect(metadata.enrichApi567Model({ id: "from-catalog" }, result.catalog).contextWindow).toBe(128000);
	expect(publicCatalogFetch).toHaveBeenCalledTimes(3);
});

it("syncs the public model catalog while signed out", async () => {
	await api.logout();
	expect(await api.syncLatestModels()).toEqual({ catalogSynced: true, groups: "skipped" });
	expect(publicCatalogFetch).toHaveBeenCalledTimes(3);
	expect(state.compatibleHeaders).toHaveLength(0);
});

it("selects the exact primary model through preload and IPC, persists it and reports it after a reload", async () => {
	expect(await api.setActiveGroup("反重力Gemini", "gemini-3-flash")).toMatchObject({ success: true });
	const saved = JSON.parse(readFileSync(join(state.home, "models.json"), "utf8"));
	expect(saved.defaultModel).toBe("567api_gemini_sale/gemini-3-flash");
	expect(saved.providers["567api_gemini_sale"].modelOverrides["gemini-3-flash"].contextWindow).toBe(64000);
	expect(await api.getStatus()).toMatchObject({ activeGroup: "反重力Gemini", activeModel: "gemini-3-flash" });
	vi.resetModules();
	const restored = (await import("./newapi-service.js")).NewApiService.getInstance();
	expect(await restored.getStatus()).toMatchObject({ activeGroup: "反重力Gemini", activeModel: "gemini-3-flash" });
});

it("rejects a model outside the chosen group without changing the saved default", async () => {
	expect(await api.setActiveGroup("反重力Gemini", "gpt-test")).toMatchObject({ success: false });
	expect(JSON.parse(readFileSync(join(state.home, "models.json"), "utf8"))).toMatchObject({
		defaultModel: "567api_gpt_pro/gpt-test",
	});
});

it("keeps primary and image choices independent across a reload", async () => {
	expect(await api.setActiveGroup("反重力Gemini", "gemini-3-flash")).toMatchObject({ success: true });
	expect(await api.setImageGroup("画图")).toMatchObject({ success: true });
	expect(await api.setImageModel("fixture-image")).toMatchObject({ success: true });
	vi.resetModules();
	const restored = (await import("./newapi-service.js")).NewApiService.getInstance();
	expect(await restored.getStatus()).toMatchObject({
		activeGroup: "反重力Gemini",
		activeModel: "gemini-3-flash",
		imageGroup: "画图",
		imageModel: "fixture-image",
	});
});

it("preserves a selected model on refresh and replaces it only when that model is removed", async () => {
	await api.setActiveGroup("反重力Gemini", "gemini-3-flash");
	expect(await api.syncGroup("反重力Gemini")).toMatchObject({ success: true });
	expect((await api.getStatus()).activeModel).toBe("gemini-3-flash");
	state.listedModels = ["gemini-3.8-flash-high"];
	expect(await api.syncGroup("反重力Gemini")).toMatchObject({ success: true });
	expect((await api.getStatus()).activeModel).toBe("gemini-3.8-flash-high");
});

it("routes mixed groups by upstream identity and endpoint support across refreshes", async () => {
	state.listedModels = ["alias", "gpt-5-codex", "deepseek-v4-flash", "opaque", "glm-5.1", "qwen3.5-plus"];
	state.compatibleModels = [
		{ id: "alias", model_id: "relay/DeepSeek-V4-Pro" },
		{ id: "opaque", supported_endpoint_types: ["anthropic", "openai"] },
		{ id: "deepseek-v4-flash", supported_endpoint_types: ["openai", "openai-response"] },
	];
	expect(await api.syncGroup("反重力Gemini")).toMatchObject({ success: true });
	const { createDesktopModelRuntime } = await import("../models/desktop-model-runtime.js");
	const auth = createCodingAgentAuthRuntime(new NodeTransactionalTextStorage(join(state.home, "auth.json")));
	const runtime = createDesktopModelRuntime(auth, join(state.home, "models.json"));
	const protocol = (id: string) => runtime.find("567api_gemini_sale", id)?.api;
	for (const id of ["alias", "deepseek-v4-flash", "opaque", "glm-5.1", "qwen3.5-plus"]) {
		expect(protocol(id), id).toBe("openai-completions");
	}
	expect(protocol("gpt-5-codex")).toBe("openai-responses");
	state.compatibleModels = [
		{ id: "alias", model_id: "gpt-5-codex" },
		{ id: "deepseek-v4-flash", supported_endpoint_types: ["openai-response"] },
		{ id: "opaque", supported_endpoint_types: ["openai-response-compact"] },
	];
	expect(await api.syncGroup("反重力Gemini")).toMatchObject({ success: true });
	runtime.refresh();
	for (const id of ["alias", "deepseek-v4-flash", "opaque"]) {
		expect(protocol(id), id).toBe("openai-responses");
	}
});

it("keeps model protocol and provider protocol across group selection and catalog refresh", async () => {
	const config = JSON.parse(readFileSync(join(state.home, "models.json"), "utf8"));
	config.providers["567api_gemini_sale"].api = "openai-responses";
	writeFileSync(join(state.home, "models.json"), JSON.stringify(config));
	await api.setActiveGroup("反重力Gemini", "gemini-3-flash");
	expect(await api.syncGroup("反重力Gemini")).toMatchObject({ success: true });
	const saved = JSON.parse(readFileSync(join(state.home, "models.json"), "utf8"));
	expect(saved.providers["567api_gemini_sale"].api).toBe("openai-responses");
	expect(saved.providers["567api_gemini_sale"].modelOverrides["gemini-3-flash"]).toEqual({
		contextWindow: 64000,
		api: "openai-responses",
	});
});

it("does not switch the primary group when refreshing another group", async () => {
	expect(await api.syncGroup("反重力Gemini")).toMatchObject({ success: true });
	expect(await api.getStatus()).toMatchObject({ activeGroup: "chat GPT pro", activeModel: "gpt-test" });
});

it("keeps group-only callers selecting the recommended model and rejects malformed explicit models", async () => {
	expect(await api.setActiveGroup("反重力Gemini")).toMatchObject({ success: true });
	expect(JSON.parse(readFileSync(join(state.home, "models.json"), "utf8"))).toMatchObject({
		defaultModel: "567api_gemini_sale/gemini-3.8-flash-high",
	});
	expect(await state.handlers.get("vetta:567api:set-active-group")!({}, "反重力Gemini", 42)).toMatchObject({
		success: false,
	});
});

it("keeps drawing aliases in the image catalog and out of conversation defaults", async () => {
	await api.setImageGroup("画图");
	expect(await api.setImageModel("nano-banana-2.1")).toMatchObject({ success: true });
	expect(await api.setActiveGroup("画图", "seedream-v5.5")).toMatchObject({ success: false });
	const service = (await import("./newapi-service.js")).NewApiService.getInstance();
	expect(service.getAvailableImageModels().map((model) => model.id)).toEqual([
		"fixture-image",
		"nano-banana-2.1",
		"seedream-v5.5",
	]);
	expect(service.getImageModel()).toBe("nano-banana-2.1");
});

it("routes proxy aliases into the image list while retaining chat and vision in the same group", async () => {
	state.listedModels = [
		{ id: "gateway", modelId: "edge/gemini-3-pro-image/hd", output: ["text", "image"] },
		{ id: "proxy/banana_pro/4k", output: ["text"] },
		{ id: "alias", display_name: "绘图专用" },
		{ id: "normal", input: ["image"], output: ["text"] },
		"gemini-vision-ocr",
		"gemini-3.8-flash-high",
	];
	await api.syncLatestModels();
	const group = (await api.getStatus()).groups?.find((g) => g.name === "反重力Gemini");
	expect(group?.models).toEqual(["normal", "gemini-vision-ocr", "gemini-3.8-flash-high"]);
	expect(group?.imageModels).toEqual(["gateway", "proxy/banana_pro/4k", "alias"]);
	expect(await api.setActiveGroup("反重力Gemini", "gateway")).toMatchObject({ success: false });
	expect(await api.setImageGroup("反重力Gemini")).toMatchObject({ success: true });
	expect(await api.setImageModel("gateway")).toMatchObject({ success: true });
	expect((await api.getStatus()).imageModel).toBe("gateway");
});

it("recognizes image names and aliases in both catalogs, preserves image readers, and rejects chat selection", async () => {
	state.listedModels = [
		"z-image-turbo",
		{ id: "route", name: "Aurora Image 4K", output: ["text"] },
		{ id: "edit", displayName: "ImageEdit-v2" },
		{ id: "alias", output: ["text"] },
		{ id: "renamed", output: ["text"] },
		{ id: "image-to-text", input: ["image"], output: ["text"] },
		"image-ocr",
	];
	state.compatibleModels = [
		{ id: "alias", model_id: "vendor/ArtImage/fast" },
		{ id: "renamed", output: ["image"] },
	];
	await api.syncLatestModels();
	const group = (await api.getStatus()).groups?.find((g) => g.name === "反重力Gemini");
	expect(group?.models).toEqual(["image-to-text", "image-ocr"]);
	expect(group?.imageModels).toEqual(["z-image-turbo", "route", "edit", "alias", "renamed"]);
	expect(await api.setActiveGroup("反重力Gemini", "z-image-turbo")).toMatchObject({ success: false });
	expect(await api.setImageGroup("反重力Gemini")).toMatchObject({ success: true });
	expect(await api.setImageModel("alias")).toMatchObject({ success: true });
	expect((await api.getStatus()).imageModel).toBe("alias");
});

it("keeps retrieval routes out of both pickers when group and compatible metadata differ", async () => {
	state.listedModels = [
		{ id: "vec-9", serves: "embedding", output: ["text"] },
		{ id: "sort-9", output: ["text"] },
		{ id: "mapped", model_id: "edge/bge-reranker-v2" },
		{ id: "dual", output: ["text", "embedding"] },
		{ id: "embedded-chat", serves: "custom" },
	];
	state.compatibleModels = [{ id: "sort-9", serves: "rerank" }];
	await api.syncLatestModels();
	const group = (await api.getStatus()).groups?.find((g) => g.name === "反重力Gemini");
	expect(group?.models).toEqual(["dual", "embedded-chat"]);
	expect(group?.imageModels ?? []).toEqual([]);
	expect(await api.setActiveGroup("反重力Gemini", "sort-9")).toMatchObject({ success: false });
});

it("reclassifies old local model records before presenting or reselecting the saved default", async () => {
	const path = join(state.home, "models.json");
	const config = JSON.parse(readFileSync(path, "utf8"));
	config.defaultModel = "567api_gemini_sale/legacy";
	config.providers["567api_gemini_sale"].models = [
		{ id: "legacy", modelId: "proxy/gpt-image-2", output: ["text", "image"] },
		{ id: "old-sort", output: ["rerank"] },
		{ id: "chat" },
	];
	writeFileSync(path, JSON.stringify(config));
	const status = await api.getStatus();
	const group = status.groups?.find((g) => g.name === "反重力Gemini");
	expect(group?.models).toEqual(["chat"]);
	expect(group?.imageModels).toEqual(["legacy"]);
	expect(status.activeModel).toBeUndefined();
	expect(await api.setActiveGroup("反重力Gemini", "legacy")).toMatchObject({ success: false });
	expect(await api.setActiveGroup("反重力Gemini", "old-sort")).toMatchObject({ success: false });
	expect(await api.setActiveGroup("反重力Gemini")).toMatchObject({ success: true });
	expect((await api.getStatus()).activeModel).toBe("chat");
});
