import { DOMAIN_MODEL_CAPABILITIES } from "@vetta-org/capability-sdk";
import { describe, expect, it, vi } from "vitest";
import { resolveModelContext } from "../../shared/model-context.js";
import type { ModelCredentialStore } from "./model-credential-store.js";
import { ModelSettingsService, type ModelsConfig } from "./model-settings-service.js";

function createConfig(): ModelsConfig {
	return {
		defaultModel: "openai/gpt-5",
		providers: {
			openai: {
				displayName: "OpenAI",
				credentialRef: "openai-credential",
				headers: { Authorization: "Bearer secret", "X-Region": "us" },
				models: [{ id: "gpt-5", reasoning: true }],
			},
		},
	};
}

function createCredentialStore(initial: Record<string, string> = {}): ModelCredentialStore & {
	values: Map<string, string>;
} {
	const values = new Map(Object.entries(initial));
	return {
		values,
		isAvailable: () => true,
		has: (credentialRef) => values.has(credentialRef),
		get: (credentialRef) => values.get(credentialRef),
		set: (credentialRef, value) => {
			values.set(credentialRef, value);
		},
		remove: (credentialRef) => {
			values.delete(credentialRef);
		},
	};
}

describe("ModelSettingsService", () => {
	it("duplicates local providers with independent vault entries and serializes colliding names", async () => {
		let config = createConfig();
		config.providers.openai.modelOverrides = { "gpt-5": { contextWindow: 64000 } };
		config.providers["OpenAI-copy"] = { models: [{ id: "existing" }] };
		const credentials = createCredentialStore({ "openai-credential": "original-secret" });
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials,
		});
		const [first, second] = await Promise.all([
			service.duplicateProvider("openai"),
			service.duplicateProvider("openai"),
		]);
		expect([first, second]).toEqual(["openai-copy-2", "openai-copy-3"]);
		expect(config.providers["OpenAI-copy"].models).toEqual([{ id: "existing" }]);
		expect(config.defaultModel).toBe("openai/gpt-5");
		const copied = config.providers[first];
		expect(copied.models).toEqual(config.providers.openai.models);
		expect(copied.modelOverrides).toEqual(config.providers.openai.modelOverrides);
		expect(copied.headers).toEqual(config.providers.openai.headers);
		expect(copied.credentialRef).not.toBe(config.providers.openai.credentialRef);
		expect((await service.getRendererConfig()).providers[first].apiKey).toBe("***");
		await service.removeProvider(first);
		expect(await service.getProviderApiKey(second)).toBe("original-secret");
		expect(await service.getProviderApiKey("openai")).toBe("original-secret");
		expect(credentials.values.size).toBe(2);
	});

	it("rolls back copied credentials when saving fails and rejects missing or preset providers", async () => {
		const config = createConfig();
		config.providers.preset = { source: "template" };
		const credentials = createCredentialStore({ "openai-credential": "original-secret" });
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async () => {
				throw new Error("read only");
			},
			refreshRegistry: async () => {},
			credentials,
		});
		await expect(service.duplicateProvider("openai")).rejects.toThrow("read only");
		await expect(service.duplicateProvider("preset")).rejects.toThrow(/local/);
		await expect(service.duplicateProvider("missing")).rejects.toThrow(/Unknown/);
		expect([...credentials.values]).toEqual([["openai-credential", "original-secret"]]);
	});

	it("persists manual reasoning across refresh and restart, then restores metadata without reviving stale overrides", async () => {
		let config = createConfig();
		config.providers.openai.models = [{ id: "gpt-5", reasoning: false }];
		config.providers.openai.modelOverrides = { "gpt-5": { contextWindow: 64000 } };
		const options = {
			readConfig: async () => config,
			writeConfig: async (next: ModelsConfig) => {
				config = next;
			},
			refreshRegistry: vi.fn(async () => {}),
			credentials: createCredentialStore(),
		};
		const service = new ModelSettingsService(options);
		const stale = await service.getRendererConfig();
		await service.setReasoning("openai", "gpt-5", {
			reasoning: true,
			reasoningLevels: ["low", "high"],
			defaultReasoningLevel: "high",
		});
		await service.replaceConfig(stale);
		const restarted = new ModelSettingsService(options);
		const saved = await restarted.getRendererConfig();
		expect(saved.providers.openai.modelOverrides?.["gpt-5"]).toEqual({
			contextWindow: 64000,
			reasoning: true,
			reasoningLevels: ["low", "high"],
			defaultReasoningLevel: "high",
		});
		await expect(
			restarted.setReasoning("openai", "gpt-5", {
				reasoning: true,
				reasoningLevels: [],
				defaultReasoningLevel: "high",
			}),
		).rejects.toThrow();
		await restarted.setReasoning("openai", "gpt-5", { reasoning: false, reasoningLevels: [] });
		expect(config.providers.openai.modelOverrides?.["gpt-5"]).toMatchObject({
			reasoning: false,
			reasoningLevels: [],
		});
		await restarted.setReasoning("openai", "gpt-5", null);
		await restarted.replaceConfig(saved);
		expect(config.providers.openai.modelOverrides?.["gpt-5"]).toEqual({ contextWindow: 64000 });
		expect(options.refreshRegistry).toHaveBeenCalled();
	});

	it("保存容量后保留凭据和其他覆盖值，刷新列表与恢复自动识别不会复活旧覆盖", async () => {
		let config = createConfig();
		config.providers.openai.models = [{ id: "gpt-5", contextWindow: 8192, contextWindowSource: "api" }];
		config.providers.openai.modelOverrides = { "gpt-5": { maxTokens: 1024 } };
		const credentials = createCredentialStore({ "openai-credential": "secret" });
		const options = {
			readConfig: async () => config,
			writeConfig: async (next: ModelsConfig) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials,
		};
		const service = new ModelSettingsService(options);
		const beforeSave = await service.getRendererConfig();
		await service.setContextWindow("openai", "gpt-5", 128000);
		await service.replaceConfig(beforeSave);
		const restarted = new ModelSettingsService(options);
		const saved = await restarted.getRendererConfig();
		expect(saved.providers.openai.modelOverrides?.["gpt-5"]).toEqual({ maxTokens: 1024, contextWindow: 128000 });
		expect(
			resolveModelContext(saved.providers.openai.models?.[0], saved.providers.openai.modelOverrides?.["gpt-5"]),
		).toEqual({ capacity: 128000, source: "manual", manual: 128000 });
		expect(credentials.values.get("openai-credential")).toBe("secret");
		expect(config.providers.openai.credentialRef).toBe("openai-credential");
		await restarted.setContextWindow("openai", "gpt-5", null);
		await restarted.replaceConfig(saved);
		const automatic = await restarted.getRendererConfig();
		expect(automatic.providers.openai.modelOverrides?.["gpt-5"]).toEqual({ maxTokens: 1024 });
		expect(
			resolveModelContext(
				automatic.providers.openai.models?.[0],
				automatic.providers.openai.modelOverrides?.["gpt-5"],
			),
		).toEqual({ capacity: 8192, source: "api" });
		await expect(service.setContextWindow("openai", "gpt-5", 100)).rejects.toThrow("Invalid context window");
		expect(config.providers.openai.modelOverrides?.["gpt-5"]).toEqual({ maxTokens: 1024 });
	});

	it("persists plugin reasoning and image inputs through capability parsing and model read-back", async () => {
		let config: ModelsConfig = { providers: {} };
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials: createCredentialStore(),
		});
		const models = ["gpt-5.6-sol", "gpt-6-astra"].map((id) => ({
			id,
			reasoning: true,
			reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
			defaultReasoningLevel: "medium",
			input: ["text", "image"],
		}));
		const input = DOMAIN_MODEL_CAPABILITIES.REPLACE_OWNED_PROVIDERS.parseInput({
			owner: "cli-proxy-api",
			providers: { responses: { api: "openai-responses", models } },
		});
		await service.replaceOwnedProviders(input.owner, input.providers);
		expect(config.providers["cli-proxy-api.responses"]?.models).toEqual(models);
		const snapshot = DOMAIN_MODEL_CAPABILITIES.GET_PROVIDER.parseOutput(
			await service.getSanitizedProvider("cli-proxy-api.responses"),
		);
		expect(snapshot.models).toEqual(models);
		const restored = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials: createCredentialStore(),
		});
		expect((await restored.getRendererConfig()).providers["cli-proxy-api.responses"]?.models).toEqual(models);
	});

	it("returns masked renderer config and sanitized capability data", async () => {
		const credentials = createCredentialStore({ "openai-credential": "secret" });
		const service = new ModelSettingsService({
			readConfig: async () => createConfig(),
			writeConfig: vi.fn(),
			refreshRegistry: vi.fn(),
			credentials,
		});

		await expect(service.getRendererConfig()).resolves.toMatchObject({
			providers: { openai: { apiKey: "***", credentialRef: "openai-credential" } },
		});
		await expect(service.getSanitizedConfig()).resolves.toEqual({
			defaultModel: "openai/gpt-5",
			providers: {
				openai: {
					displayName: "OpenAI",
					apiKey: "***",
					headers: { Authorization: "***", "X-Region": "us" },
					models: [{ id: "gpt-5", reasoning: true }],
				},
			},
		});
		await expect(service.getProviderApiKey("openai")).resolves.toBe("secret");
		await expect(service.getProviderApiKey("missing")).resolves.toBeUndefined();
	});

	it("keeps an encrypted key when renderer sends the mask", async () => {
		let config = createConfig();
		const credentials = createCredentialStore({ "openai-credential": "secret" });
		const writeConfig = vi.fn<(next: ModelsConfig) => Promise<void>>(async (next) => {
			config = next;
		});
		const refreshRegistry = vi.fn<() => Promise<void>>(async () => {});
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig,
			refreshRegistry,
			credentials,
		});

		const renderer = await service.getRendererConfig();
		renderer.providers.openai = {
			...renderer.providers.openai,
			displayName: "OpenAI Updated",
		};
		await service.replaceConfig(renderer);

		expect(config.providers.openai).toMatchObject({
			displayName: "OpenAI Updated",
			credentialRef: "openai-credential",
		});
		expect(config.providers.openai?.apiKey).toBeUndefined();
		expect(credentials.values.get("openai-credential")).toBe("secret");
		expect(refreshRegistry).toHaveBeenCalledOnce();
	});

	it("keeps an encrypted key when a capability updates provider metadata", async () => {
		let config = createConfig();
		const credentials = createCredentialStore({ "openai-credential": "secret" });
		const onProviderAccessChanged = vi.fn();
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials,
			onProviderAccessChanged,
		});

		await expect(
			service.upsertProvider("openai", {
				displayName: "OpenAI Updated",
				models: [{ id: "gpt-5.1", reasoning: true }],
			}),
		).resolves.toMatchObject({
			displayName: "OpenAI Updated",
			apiKey: "***",
			models: [{ id: "gpt-5.1", reasoning: true }],
		});
		expect(config.providers.openai?.credentialRef).toBe("openai-credential");
		expect(config.providers.openai?.apiKey).toBeUndefined();
		expect(credentials.values.get("openai-credential")).toBe("secret");
		expect(onProviderAccessChanged).not.toHaveBeenCalled();
	});

	it("atomically replaces only one plugin namespace and clears its default", async () => {
		let config: ModelsConfig = {
			defaultModel: "cli-proxy-api.google/gemini-test",
			providers: {
				"cli-proxy-api.google": { api: "google-generative-ai", models: [{ id: "old" }] },
				"cli-proxy-api.anthropic": { api: "anthropic-messages", models: [{ id: "stale" }] },
				openai: { api: "openai-responses", models: [{ id: "gpt-5" }] },
			},
		};
		const writeConfig = vi.fn<(next: ModelsConfig) => Promise<void>>(async (next) => {
			config = next;
		});
		const refreshRegistry = vi.fn<() => Promise<void>>(async () => {});
		const onConfigChanged = vi.fn();
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig,
			refreshRegistry,
			credentials: createCredentialStore(),
			onConfigChanged,
		});

		await service.replaceOwnedProviders("cli-proxy-api", {
			google: { api: "google-generative-ai", models: [{ id: "new" }] },
		});

		expect(config).toEqual({
			providers: {
				"cli-proxy-api.google": { api: "google-generative-ai", models: [{ id: "new" }] },
				openai: { api: "openai-responses", models: [{ id: "gpt-5" }] },
			},
		});
		expect(writeConfig).toHaveBeenCalledOnce();
		expect(refreshRegistry).toHaveBeenCalledOnce();
		expect(onConfigChanged).toHaveBeenCalledWith(expect.arrayContaining(["cli-proxy-api.google", "openai"]));
	});

	it("keeps the plugin-owned default model when the replacement still publishes it", async () => {
		let config: ModelsConfig = {
			defaultModel: "cli-proxy-api.google/gemini-test",
			providers: {
				"cli-proxy-api.google": { api: "google-generative-ai", models: [{ id: "gemini-test" }] },
			},
		};
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials: createCredentialStore(),
		});

		await service.replaceOwnedProviders("cli-proxy-api", {
			google: { api: "google-generative-ai", models: [{ id: "gemini-test" }, { id: "gemini-new" }] },
		});

		expect(config.defaultModel).toBe("cli-proxy-api.google/gemini-test");
	});

	it("reads back one plugin namespace by local id with credentials redacted", async () => {
		const config: ModelsConfig = {
			providers: {
				"cli-proxy-api.google": {
					api: "google-generative-ai",
					apiKey: "gateway-secret",
					headers: { Authorization: "Bearer gateway-secret" },
					models: [{ id: "gemini-test" }],
				},
				"other-plugin.google": { api: "google-generative-ai", models: [{ id: "not-mine" }] },
				openai: { api: "openai-responses", models: [{ id: "gpt-5" }] },
			},
		};
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: vi.fn(),
			refreshRegistry: vi.fn(),
			credentials: createCredentialStore(),
		});

		await expect(service.listOwnedProviders("cli-proxy-api")).resolves.toEqual({
			google: {
				api: "google-generative-ai",
				apiKey: "***",
				headers: { Authorization: "***" },
				models: [{ id: "gemini-test" }],
			},
		});
	});

	it("replaces and clears an encrypted key without writing plaintext", async () => {
		let config = createConfig();
		const credentials = createCredentialStore({ "openai-credential": "secret" });
		const onProviderAccessChanged = vi.fn();
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials,
			onProviderAccessChanged,
		});

		const replacement = await service.getRendererConfig();
		replacement.providers.openai.apiKey = "replacement-secret";
		await service.replaceConfig(replacement);

		expect(config.providers.openai?.apiKey).toBeUndefined();
		expect(credentials.values.get("openai-credential")).toBe("replacement-secret");

		const cleared = await service.getRendererConfig();
		delete cleared.providers.openai.apiKey;
		await service.replaceConfig(cleared);

		expect(config.providers.openai?.credentialRef).toBeUndefined();
		expect(credentials.values.has("openai-credential")).toBe(false);
		expect(onProviderAccessChanged).toHaveBeenNthCalledWith(1, ["openai"]);
		expect(onProviderAccessChanged).toHaveBeenNthCalledWith(2, ["openai"]);
	});

	it("keeps an encrypted key when its provider is renamed", async () => {
		let config = createConfig();
		const credentials = createCredentialStore({ "openai-credential": "secret" });
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials,
		});

		const renderer = await service.getRendererConfig();
		renderer.providers.customOpenai = renderer.providers.openai;
		delete renderer.providers.openai;
		await service.replaceConfig(renderer);

		expect(config.providers.customOpenai).toMatchObject({ credentialRef: "openai-credential" });
		expect(credentials.values.get("openai-credential")).toBe("secret");
	});

	it("moves a legacy literal key into the credential store before removing plaintext", async () => {
		let config: ModelsConfig = {
			providers: { openai: { apiKey: "sk-legacy", models: [{ id: "gpt-5" }] } },
		};
		const credentials = createCredentialStore();
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials,
		});

		const renderer = await service.getRendererConfig();
		const credentialRef = config.providers.openai?.credentialRef;

		expect(credentialRef).toBeTypeOf("string");
		expect(config.providers.openai?.apiKey).toBeUndefined();
		expect(credentials.values.get(credentialRef as string)).toBe("sk-legacy");
		expect(renderer.providers.openai?.apiKey).toBe("***");
		await expect(service.getConfig()).resolves.toMatchObject({
			providers: { openai: { apiKey: "sk-legacy" } },
		});
	});

	it("clears the encrypted credential with a removed provider", async () => {
		let config = createConfig();
		const credentials = createCredentialStore({ "openai-credential": "secret" });
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			refreshRegistry: async () => {},
			credentials,
		});

		await service.removeProvider("openai");

		expect(config).toEqual({ providers: {} });
		expect(credentials.values.has("openai-credential")).toBe(false);
	});

	it("treats removing an absent provider as an idempotent no-op", async () => {
		const config: ModelsConfig = { providers: {} };
		const writeConfig = vi.fn<(next: ModelsConfig) => Promise<void>>(async () => {});
		const refreshRegistry = vi.fn<() => Promise<void>>(async () => {});
		const credentials = createCredentialStore();
		const service = new ModelSettingsService({
			readConfig: async () => config,
			writeConfig,
			refreshRegistry,
			credentials,
		});

		await expect(service.removeProvider("cli-proxy-api.google")).resolves.toBeUndefined();

		expect(writeConfig).not.toHaveBeenCalled();
		expect(refreshRegistry).not.toHaveBeenCalled();
		expect(credentials.values).toEqual(new Map());
	});
});

it("does not restore withdrawn Office support on a stale settings save", async () => {
	let config: ModelsConfig = {
		providers: { local: { source: "template", models: [{ id: "chat", officeInput: true }] } },
	};
	const service = new ModelSettingsService({
		readConfig: async () => config,
		writeConfig: async (next) => {
			config = next;
		},
		refreshRegistry: async () => {},
		credentials: createCredentialStore(),
	});
	const stale = await service.getRendererConfig();
	await service.applyPresetModelLists(stale, [{ id: "local", models: [{ id: "chat" }] }]);
	await service.replaceConfig(stale);
	expect(config.providers.local.models?.[0].officeInput).toBeUndefined();
});

it("drops Office declarations when a provider changes its endpoint or model mapping", async () => {
	let config: ModelsConfig = {
		providers: {
			local: { baseUrl: "https://a.test/v1", models: [{ id: "chat", officeInput: true }] },
			group: { models: [{ id: "chat", modelId: "old", officeInput: true }] },
		},
	};
	const service = new ModelSettingsService({
		readConfig: async () => config,
		writeConfig: async (next) => {
			config = next;
		},
		refreshRegistry: async () => {},
		credentials: createCredentialStore(),
	});
	const next = await service.getRendererConfig();
	next.providers.local.baseUrl = "https://b.test/v1";
	next.providers.group.models![0].modelId = "new";
	await service.replaceConfig(next);
	expect(config.providers.local.models?.[0].officeInput).toBeUndefined();
	expect(config.providers.group.models?.[0].officeInput).toBeUndefined();
});

it("retains disabled provider credentials and rejects a Magpie remote address before persistence", async () => {
	let config: ModelsConfig = { providers: {} };
	const credentials = createCredentialStore();
	const service = new ModelSettingsService({
		readConfig: async () => config,
		writeConfig: async (next) => {
			config = next;
		},
		refreshRegistry: async () => {},
		credentials,
	});
	await service.replaceConfig({
		providers: {
			magpie: {
				source: "template",
				templateId: "magpie",
				baseUrl: "http://127.0.0.1:3425/v1",
				apiKey: "magpie",
				models: [{ id: "local" }],
			},
		},
	});
	const saved = await service.getRendererConfig();
	await service.replaceConfig({ ...saved, providers: { magpie: { ...saved.providers.magpie, disabled: true } } });
	expect((await service.getConfig()).providers.magpie.apiKey).toBe("magpie");
	expect(config.providers.magpie.disabled).toBe(true);
	const before = structuredClone(config);
	await expect(
		service.replaceConfig({ providers: { magpie: { ...saved.providers.magpie, baseUrl: "http://remote.test/v1" } } }),
	).rejects.toThrow("Magpie");
	expect(config).toEqual(before);
});

it("keeps the saved default while paused but rejects new selection, then restores it on enable", async () => {
	let config = createConfig();
	const credentials = createCredentialStore({ "openai-credential": "secret" });
	const service = new ModelSettingsService({
		readConfig: async () => config,
		writeConfig: async (next) => {
			config = next;
		},
		refreshRegistry: async () => {},
		credentials,
	});
	const active = await service.getRendererConfig();
	await service.replaceConfig({ ...active, providers: { openai: { ...active.providers.openai, disabled: true } } });
	expect(await service.list()).toMatchObject({ defaultModel: null, providers: [] });
	await expect(service.setDefault("openai/gpt-5")).rejects.toThrow("disabled");
	await expect(service.validateModelKey("openai/gpt-5")).rejects.toThrow("disabled");
	expect(config.defaultModel).toBe("openai/gpt-5");
	expect(credentials.values.get("openai-credential")).toBe("secret");
	await service.replaceConfig(active);
	expect(await service.list()).toMatchObject({ defaultModel: "openai/gpt-5", providers: [{ id: "openai" }] });
	await expect(service.setDefault("openai/gpt-5")).resolves.toEqual({ defaultModel: "openai/gpt-5" });
});

it("skips unchanged and stale Magpie lists while preserving local overrides on a fresh update", async () => {
	const overrides = { chat: { contextWindow: 64000 } };
	let config: ModelsConfig = {
		providers: {
			magpie: {
				source: "template",
				templateId: "magpie",
				baseUrl: "http://127.0.0.1:3425/v1",
				credentialRef: "local-key",
				models: [{ id: "chat" }],
				modelOverrides: overrides,
			},
		},
	};
	const writeConfig = vi.fn(async (next: ModelsConfig) => {
		config = next;
	});
	const refreshRegistry = vi.fn(async () => {});
	const service = new ModelSettingsService({
		readConfig: async () => config,
		writeConfig,
		refreshRegistry,
		credentials: createCredentialStore({ "local-key": "local-proxy" }),
	});
	const snapshot = await service.getConfig();
	await service.applyPresetModelLists(snapshot, [{ id: "magpie", models: [{ id: "chat" }] }]);
	config.providers.magpie.models = [{ id: "chat", api: "openai-responses" }];
	const update = [{ id: "magpie", models: [{ id: "chat", api: "openai-responses" }, { id: "new" }] }];
	await service.applyPresetModelLists(snapshot, update);
	expect(writeConfig).not.toHaveBeenCalled();
	expect(refreshRegistry).not.toHaveBeenCalled();
	await service.applyPresetModelLists(await service.getConfig(), update);
	expect(writeConfig).toHaveBeenCalledOnce();
	expect(refreshRegistry).toHaveBeenCalledOnce();
	expect(config.providers.magpie).toMatchObject({ models: update[0].models, modelOverrides: overrides });
});

it("refreshes only matching enabled presets and preserves concurrent settings and credentials", async () => {
	let config = createConfig();
	config.providers.openai.source = "template";
	const credentials = createCredentialStore({ "openai-credential": "first-key" });
	const service = new ModelSettingsService({
		readConfig: async () => config,
		writeConfig: async (next) => {
			config = next;
		},
		refreshRegistry: async () => {},
		credentials,
	});
	const snapshot = await service.getConfig();
	const list = [{ id: "openai", models: [{ id: "new-model" }] }];
	config.providers.openai.displayName = "Updated while loading";
	credentials.set("openai-credential", "second-key");
	await service.applyPresetModelLists(snapshot, list);
	expect(config.providers.openai.models?.[0].id).toBe("gpt-5");
	const second = await service.getConfig();
	config.providers.openai.disabled = true;
	await service.applyPresetModelLists(second, list);
	expect(config.providers.openai.models?.[0].id).toBe("gpt-5");
	config.providers.openai.disabled = false;
	await service.applyPresetModelLists(second, list);
	expect(config.providers.openai).toMatchObject({
		displayName: "Updated while loading",
		models: [{ id: "new-model" }],
		credentialRef: "openai-credential",
	});
	expect(credentials.get("openai-credential")).toBe("second-key");
});

describe("ModelSettingsService.reloadAfterExternalChange", () => {
	it("refreshes runtime and notifies only changed providers without writing config", async () => {
		const refreshRegistry = vi.fn(async () => {});
		const writeConfig = vi.fn(async () => {});
		const onConfigChanged = vi.fn();
		const onProviderAccessChanged = vi.fn();
		const service = new ModelSettingsService({
			readConfig: async () => ({ providers: {} }),
			writeConfig,
			refreshRegistry,
			credentials: createCredentialStore(),
			onConfigChanged,
			onProviderAccessChanged,
		});

		await service.reloadAfterExternalChange(["magpie"]);

		expect(refreshRegistry).toHaveBeenCalledOnce();
		expect(onConfigChanged).toHaveBeenCalledWith(["magpie"]);
		expect(onProviderAccessChanged).toHaveBeenCalledWith(["magpie"]);
		expect(writeConfig).not.toHaveBeenCalled();
	});
});
