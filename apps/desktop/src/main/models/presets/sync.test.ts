import { beforeEach, expect, it, vi } from "vitest";
import type { ModelsConfig } from "../model-settings-service.js";

const external = vi.hoisted(() => ({ config: { providers: {} } as ModelsConfig, fetch: vi.fn(), apply: vi.fn() }));
vi.mock("electron", () => ({ net: { fetch: external.fetch }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("../../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));
vi.mock("../model-settings-host.js", () => ({
	getDesktopModelSettingsService: () => ({
		getConfig: async () => external.config,
		applyPresetModelLists: external.apply,
	}),
}));
vi.mock("../../567api/service-route-store.js", () => ({
	getApi567RouteStore: () => ({ origin: "https://api567.example" }),
}));

import { refreshPresetModels, syncAdoptedPresets } from "./sync.js";

beforeEach(() => {
	external.apply.mockClear();
	external.config = {
		providers: {
			magpie: { baseUrl: "http://127.0.0.1:4321/v1", apiKey: "local-proxy" },
			openai: { apiKey: "cloud-key" },
			"567api": { baseUrl: "https://api567.example/v1", apiKey: "route-key" },
		},
	};
	external.fetch
		.mockReset()
		.mockResolvedValue(
			new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } }),
		);
});
it("only fetches approved local Magpie addresses with the saved credential", async () => {
	expect((await refreshPresetModels("magpie", undefined, "https://remote.example/v1")).error?.code).toBe(
		"invalid-base-url",
	);
	expect((await refreshPresetModels("openai", undefined, "https://remote.example/v1")).error?.code).toBe(
		"invalid-base-url",
	);
	expect(external.fetch).not.toHaveBeenCalled();
	await refreshPresetModels("magpie", undefined, "http://127.0.0.1:5678/v1");
	expect(external.fetch).toHaveBeenCalledWith(
		"http://127.0.0.1:5678/v1/models",
		expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer local-proxy" }) }),
	);
	external.config.providers.magpie.baseUrl = "http://remote.example/v1";
	external.fetch.mockClear();
	expect((await refreshPresetModels("magpie")).error?.code).toBe("invalid-base-url");
	expect(external.fetch).not.toHaveBeenCalled();
});
it("revalidates Magpie only against its own port and credential, retaining good data on failure", async () => {
	const provider = external.config.providers.magpie;
	provider.modelOverrides = { local: { contextWindow: 64000 } };
	const modified = "Tue, 21 Jul 2026 12:00:00 GMT";
	external.fetch.mockResolvedValueOnce(
		Response.json(
			{ data: [{ id: "local" }] },
			{
				headers: { ETag: '"v1"', "Last-Modified": modified },
			},
		),
	);
	const first = await refreshPresetModels("magpie");
	expect(first.models).toMatchObject([{ id: "local" }]);
	provider.models = structuredClone(first.models);
	external.fetch.mockResolvedValueOnce(new Response(null, { status: 304 }));
	expect(await refreshPresetModels("magpie")).toEqual({ models: first.models, unchanged: true });
	expect(external.fetch.mock.calls[1][1].headers).toMatchObject({
		"If-None-Match": '"v1"',
		"If-Modified-Since": modified,
	});
	provider.models = [
		{ id: "local", contextWindowSource: "manual", contextWindow: 8192, api: "openai-responses", officeInput: true },
	];
	external.fetch.mockResolvedValueOnce(
		Response.json(
			{ data: [{ id: "local", context_length: 4096 }, { id: "new" }, { id: "new" }] },
			{ headers: { ETag: '"v2"' } },
		),
	);
	const changed = await refreshPresetModels("magpie");
	expect(changed.models).toMatchObject([
		{ id: "local", contextWindowSource: "manual", contextWindow: 8192, api: "openai-responses" },
		{ id: "new" },
	]);
	expect(changed.models[0].officeInput).toBeUndefined();
	external.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
	expect((await refreshPresetModels("magpie")).error?.code).toBe("http-status");
	expect(provider.modelOverrides).toEqual({ local: { contextWindow: 64000 } });
	await refreshPresetModels("magpie", "another-key");
	await refreshPresetModels("magpie", undefined, "http://127.0.0.1:8888/v1");
	for (const [, init] of external.fetch.mock.calls.slice(4)) {
		expect(init.headers["If-None-Match"]).toBeUndefined();
		expect(init.headers["If-Modified-Since"]).toBeUndefined();
	}
});

it("syncs a local-only catalog without fetching public metadata and shares concurrent requests", async () => {
	const provider = external.config.providers.magpie;
	provider.source = "template";
	provider.apiKey = "local-sync";
	external.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "chat" }] }, { headers: { ETag: '"list"' } }));
	const first = syncAdoptedPresets();
	expect(syncAdoptedPresets()).toBe(first);
	expect(await first).toEqual({ failed: [] });
	expect(external.fetch).toHaveBeenCalledOnce();
	expect(external.fetch.mock.calls[0][0]).toBe("http://127.0.0.1:4321/v1/models");
	const [list] = external.apply.mock.calls[0][1];
	expect(list).toMatchObject({ id: "magpie", models: [{ id: "chat" }] });
	provider.models = structuredClone(list.models);
	external.fetch.mockResolvedValueOnce(new Response(null, { status: 304 }));
	expect(await syncAdoptedPresets()).toEqual({ failed: [] });
	expect(external.apply).toHaveBeenLastCalledWith(external.config, []);
});

it("preserves the active 567 API route when refreshing its preset", async () => {
	await refreshPresetModels("567api", undefined, "https://api567.example/v1");
	expect(external.fetch).toHaveBeenCalledWith(
		"https://api567.example/v1/models",
		expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer route-key" }) }),
	);
});
