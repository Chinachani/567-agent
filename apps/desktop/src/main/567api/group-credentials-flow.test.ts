import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RawNewApiToken } from "./newapi-service.js";

const fixture = vi.hoisted(() => ({
	home: "",
	tokens: [] as RawNewApiToken[],
	groups: {} as Record<string, { ratio: number }>,
	pageSize: 100,
	brokenList: false,
	limitKey: false,
	scopedLimit: false,
	beforeModels: undefined as (() => void) | undefined,
	rejectModels: false,
	writes: 0,
	calls: [] as Array<{ at: number; method: string; path: string; body: Record<string, unknown> }>,
	quotaStatus: 200,
	limitModels: false,
	failDirectory: false,
	limitedModelNumber: 0,
	limitBilling: false,
	quota: 500000,
	quotaCached: true,
	listFails: false,
	maskedFails: false,
}));
vi.mock("@567agent/action-rpc", () => ({ getAgent567HomePath: () => fixture.home }));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info() {}, warn() {}, error() {} }) }));
vi.mock("../agent-runtime/host-services.js", () => ({ refreshSharedModelRouting() {} }));
vi.mock("../models/api567-model-metadata.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../models/api567-model-metadata.js")>()),
	loadApi567ModelCatalog: async () => ({ catalog: new Map(), success: false }),
}));
vi.mock("../models/model-settings-host.js", () => ({
	getDesktopModelSettingsService: () => ({
		getConfig: async () => JSON.parse(readFileSync(join(fixture.home, "models.json"), "utf8")),
		replaceConfig: async (value: unknown) => {
			fixture.writes++;
			writeFileSync(join(fixture.home, "models.json"), JSON.stringify(value));
		},
	}),
}));
vi.mock("electron", () => ({
	BrowserWindow: { getAllWindows: () => [] },
	safeStorage: {
		isEncryptionAvailable: () => true,
		getSelectedStorageBackend: () => "gnome_libsecret",
		encryptString: (s: string) => Buffer.from(s),
		decryptString: (b: Buffer) => b.toString(),
	},
}));
vi.mock("node:https", async () => {
	const { EventEmitter } = await import("node:events");
	const { PassThrough } = await import("node:stream");
	return {
		default: {
			request: (url: URL, options: { method: string }, receive: (response: unknown) => void) => {
				const req = new EventEmitter();
				let payload = "";
				return Object.assign(req, {
					write: (s: string) => {
						payload += s;
					},
					destroy: (error: Error) => req.emit("error", error),
					end: () => {
						const body = payload ? JSON.parse(payload) : {};
						const method = options.method;
						fixture.calls.push({ at: Date.now(), method, path: url.pathname, body });
						let status = 200;
						let data: unknown;
						if (
							(url.pathname === "/v1/models" &&
								fixture.calls.filter((c) => c.path === "/v1/models").length === fixture.limitedModelNumber) ||
							(fixture.limitModels && url.pathname === "/api/user/models") ||
							(fixture.limitBilling && url.pathname === "/api/log/self/stat")
						) {
							status = 429;
							data = { success: false, message: "Too many requests" };
						} else if (url.pathname === "/api/user/self") {
							status = fixture.quotaStatus;
							data = { success: status === 200, data: { quota: fixture.quota } };
						} else if (url.pathname === "/api/user/self/groups") {
							status = fixture.failDirectory ? 503 : 200;
							data = { success: status === 200, data: fixture.groups };
						} else if (url.pathname === "/api/token/" && method === "POST") {
							const id = fixture.tokens.length + 1;
							fixture.tokens.push({
								id,
								status: 1,
								name: body.name,
								group: body.group || "default",
								key: `sk-fixture-token-${id}-long-enough`,
							});
							data = { success: true };
						} else if (url.pathname === "/api/token/") {
							status = fixture.listFails ? 503 : 200;
							const page = Number(url.searchParams.get("p")) || 1;
							const size = fixture.pageSize;
							const items = fixture.tokens.slice((page - 1) * size, page * size);
							data = {
								success: status === 200,
								data: fixture.brokenList ? {} : { page, page_size: size, total: fixture.tokens.length, items },
							};
						} else if (url.pathname === "/api/token/batch/keys") {
							status = fixture.limitKey ? 429 : 200;
							const keys = Object.fromEntries(
								body.ids.map((id: number) => [id, `fixture-resolved-token-${id}`]),
							);
							data = { success: status === 200, data: { keys } };
						} else if (url.pathname.endsWith("/key")) {
							const id = Number(url.pathname.split("/")[3]);
							status = fixture.limitKey ? 429 : fixture.maskedFails ? 503 : 200;
							data = { success: status === 200, data: { key: `fixture-resolved-token-${id}` } };
						} else data = { success: true, data: [{ id: "fixture-chat", context_window: 64000 }] };
						if (url.pathname === "/v1/models") {
							fixture.beforeModels?.();
							if (fixture.rejectModels) status = 401;
						}
						const headers = fixture.scopedLimit
							? { "x-567-ratelimit-scope": "token-key", "retry-after": "236" }
							: {};
						const res = Object.assign(new PassThrough(), { statusCode: status, headers });
						queueMicrotask(() => {
							receive(res);
							res.end(JSON.stringify(data));
						});
					},
				});
			},
		},
	};
});

async function loadService() {
	const { initializeMainMessages } = await import("../i18n/messages.js");
	initializeMainMessages("zh");
	return (await import("./newapi-service.js")).NewApiService.getInstance();
}

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-10-24T00:00:00Z"));
	fixture.home = mkdtempSync(join(tmpdir(), "567-group-credentials-"));
	fixture.tokens = [];
	fixture.groups = {};
	fixture.pageSize = 100;
	fixture.brokenList = false;
	fixture.limitKey = false;
	fixture.scopedLimit = false;
	fixture.beforeModels = undefined;
	fixture.rejectModels = false;
	fixture.calls = [];
	fixture.writes = 0;
	fixture.quotaStatus = 200;
	fixture.limitModels = false;
	fixture.failDirectory = false;
	fixture.limitedModelNumber = 0;
	fixture.limitBilling = false;
	fixture.quota = 500000;
	fixture.quotaCached = true;
	fixture.listFails = false;
	fixture.maskedFails = false;
	writeFileSync(
		join(fixture.home, "567api-session.json"),
		JSON.stringify({
			isLoggedIn: true,
			accessToken: "fixture-account",
			username: "fixture",
			quota: 500000,
			quotaUsd: 1,
			lastUpdated: new Date().toISOString(),
		}),
	);
	writeFileSync(join(fixture.home, "models.json"), JSON.stringify({ providers: {} }));
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	rmSync(fixture.home, { recursive: true, force: true });
});

it("connects image then default groups with distinct credentials and persists only stable group headers", async () => {
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	expect(await service.syncSingleGroup("画图")).toMatchObject({ success: true });
	expect(await service.syncSingleGroup("")).toMatchObject({ success: true });
	const saved = JSON.parse(readFileSync(join(fixture.home, "models.json"), "utf8"));
	expect(saved.providers["567api"].apiKey).not.toBe(saved.providers["567api_image"].apiKey);
	expect(saved.providers["567api"].headers).toEqual({ "X-567-Group": "default" });
	expect(fixture.tokens.map((t) => [t.name, t.group])).toEqual([
		["567 Agent [画图]", "画图"],
		["567 Agent", "default"],
	]);
});

function siteToken(id: number, group: string, overrides: Partial<RawNewApiToken> = {}): RawNewApiToken {
	return { id, group, name: `Other app ${id}`, key: "abcd****1234", status: 1, ...overrides };
}

it("imports existing tokens on startup, respects local removal across restart and allows manual reconnection", async () => {
	fixture.groups = { chat: { ratio: 1 }, 画图: { ratio: 2 }, missing: { ratio: 1 } };
	fixture.tokens = [siteToken(7, "private"), siteToken(6, "chat", { name: "567 Agent backup" }), siteToken(5, "画图")];
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	await service.refreshGroupsAndModelsInBackground({ startup: true });
	const config = () => JSON.parse(readFileSync(join(fixture.home, "models.json"), "utf8"));
	expect(config().providers["567api_chat"]?.apiKey).toBe("sk-fixture-resolved-token-6");
	expect(config().providers["567api_image"]?.apiKey).toBe("sk-fixture-resolved-token-5");
	expect(Object.keys(config().providers)).toHaveLength(2);
	expect(fixture.calls.filter((c) => c.path === "/api/token/")).toHaveLength(1);
	expect(fixture.calls.find((c) => c.path === "/api/token/batch/keys")?.body.ids).toEqual([6, 5]);
	expect(fixture.calls.some((c) => c.path === "/api/user/models")).toBe(false);
	expect((await service.removeGroup("chat")).success).toBe(true);
	vi.resetModules();
	const restarted = await loadService();
	await restarted.refreshGroupsAndModelsInBackground({ startup: true });
	await restarted.refreshSyncedGroups();
	expect(config().providers["567api_chat"]).toBeUndefined();
	expect((await restarted.syncSingleGroup("chat")).success).toBe(true);
	expect(config().providers["567api_chat"].apiKey).toBe("sk-fixture-resolved-token-6");
	expect(
		fixture.calls.filter(
			(c) => c.method === "DELETE" || c.method === "PUT" || (c.path === "/api/token/" && c.method === "POST"),
		),
	).toEqual([]);
});

it("reuses exact group credentials across restart, repeated model refreshes and image submissions", async () => {
	fixture.groups = { chat: { ratio: 1 }, 画图: { ratio: 2 } };
	fixture.tokens = [siteToken(6, "chat"), siteToken(7, "画图")];
	const service = await loadService();
	await service.refreshSyncedGroups();
	vi.resetModules();
	const restarted = await loadService();
	fixture.calls = [];
	fixture.limitKey = true;
	for (let i = 0; i < 20; i++) {
		expect((await restarted.syncSingleGroup("chat")).success).toBe(true);
		expect(await restarted.getApiKey("画图")).toBe("sk-fixture-resolved-token-7");
	}
	expect(fixture.calls.map((call) => call.path)).toEqual(Array(20).fill("/v1/models"));
	fixture.rejectModels = true;
	expect(await restarted.syncSingleGroup("chat")).toMatchObject({
		success: false,
		message: expect.stringContaining("重新接入"),
	});
	expect(fixture.calls.filter((c) => c.path.startsWith("/api/token/"))).toHaveLength(0);
});

it("does not restore a stale key or overwrite a provider with a colliding group slug", async () => {
	fixture.tokens = [siteToken(6, "chat"), siteToken(7, "chat专用")];
	const service = await loadService();
	expect((await service.syncSingleGroup("chat")).success).toBe(true);
	expect((await service.syncSingleGroup("chat专用")).success).toBe(false);
	const file = join(fixture.home, "models.json");
	fixture.beforeModels = () => {
		const config = JSON.parse(readFileSync(file, "utf8"));
		config.providers["567api_chat"].apiKey = "sk-replaced-fixture-key";
		writeFileSync(file, JSON.stringify(config));
	};
	expect((await service.syncSingleGroup("chat")).success).toBe(false);
	expect(await service.getApiKey("chat")).toBe("sk-replaced-fixture-key");
});

it("persists a scoped key limit without blocking account login, while an unscoped response blocks both", async () => {
	fixture.scopedLimit = true;
	fixture.limitKey = true;
	fixture.tokens = [siteToken(3, "chat")];
	const service = await loadService();
	expect(await service.syncSingleGroup("chat")).toMatchObject({
		success: false,
		message: expect.stringContaining("236 秒"),
	});
	vi.resetModules();
	const restarted = await loadService();
	expect((await restarted.syncSingleGroup("chat")).success).toBe(false);
	expect(fixture.calls.map((call) => call.path)).toEqual(["/api/token/", "/api/token/3/key"]);
	expect((await restarted.loginWithAccessToken("fixture-account")).success).toBe(true);
	await restarted.refreshGroupsAndModelsInBackground();
	vi.setSystemTime(Date.now() + 236_000);
	fixture.scopedLimit = false;
	expect((await restarted.syncSingleGroup("chat")).success).toBe(false);
	expect(fixture.calls.filter((c) => c.path.endsWith("/key"))).toHaveLength(2);
	expect((await restarted.loginWithAccessToken("fixture-account")).success).toBe(false);
});

it("uses an eligible default token from a later page at the token cap, including other clients' names", async () => {
	fixture.pageSize = 5;
	fixture.tokens = [
		siteToken(1, "画图", { name: "567 Agent" }),
		siteToken(2, "default", { status: 2 }),
		siteToken(3, "", { expired_time: 123 }),
		siteToken(4, "default", { unlimited_quota: false, remain_quota: 0 }),
		siteToken(5, "auto"),
		siteToken(6, "", { unlimited_quota: true, remain_quota: 0 }),
		...Array.from({ length: 4 }, (_, i) => siteToken(i + 7, "private")),
	];
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	expect((await service.syncSingleGroup("默认分组")).success).toBe(true);
	const config = JSON.parse(readFileSync(join(fixture.home, "models.json"), "utf8"));
	expect(config.providers["567api"].apiKey).toBe("sk-fixture-resolved-token-6");
	expect(fixture.calls.filter((c) => c.path.endsWith("/key")).map((c) => c.path)).toEqual(["/api/token/6/key"]);
});

it("uses the exact app token first and never creates a token on a malformed response", async () => {
	fixture.tokens = [siteToken(9, "chat"), siteToken(3, "chat", { name: "567 Agent [chat]" })];
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	expect(await service.getApiKey("chat")).toBe("sk-fixture-resolved-token-3");
	fixture.brokenList = true;
	await expect(service.getApiKey("another")).rejects.toThrow();
	expect(fixture.calls.some((c) => c.path === "/api/token/" && c.method === "POST")).toBe(false);
});

it("discovers new groups on manual refresh, stops after a limited key read and retries only after cooldown", async () => {
	fixture.groups = { chat: { ratio: 1 }, other: { ratio: 1 } };
	fixture.tokens = [siteToken(1, "chat"), siteToken(2, "other")];
	fixture.limitKey = true;
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	await service.refreshSyncedGroups();
	expect(fixture.calls.filter((c) => c.path.endsWith("/batch/keys"))).toHaveLength(1);
	const calls = fixture.calls.length;
	await service.refreshSyncedGroups();
	expect(fixture.calls).toHaveLength(calls);
	expect((await service.getStatus()).isLoggedIn).toBe(true);
	fixture.limitKey = false;
	vi.setSystemTime(Date.now() + 120001);
	await service.refreshSyncedGroups();
	expect((await service.getStatus()).groups?.map((g) => g.name).sort()).toEqual(["chat", "other"]);
});

it("coalesces concurrent requests for the same new group", async () => {
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	const [first, second] = await Promise.all([service.getApiKey("chat"), service.getApiKey("chat")]);
	expect(first).toBe(second);
	expect(fixture.tokens).toHaveLength(1);
});

it("never borrows another group's or a user's token when the token limit is reached", async () => {
	fixture.tokens = Array.from({ length: 10 }, (_, i) => ({
		id: i + 1,
		status: 1,
		name: i === 0 ? "567 Agent [画图]" : `User ${i}`,
		group: "画图",
		key: `sk-fixture-art-token-${i}-long-enough`,
	}));
	const { NewApiService } = await import("./newapi-service.js");
	await expect(NewApiService.getInstance().getApiKey()).rejects.toThrow();
	expect(fixture.calls.some((c) => c.method === "PUT" || c.method === "POST")).toBe(false);
});

it("stops after a failed token list or unmask instead of creating duplicate credentials", async () => {
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	fixture.listFails = true;
	await expect(service.getApiKey()).rejects.toThrow();
	expect(fixture.calls.some((c) => c.method === "POST" && c.path === "/api/token/")).toBe(false);
	fixture.listFails = false;
	fixture.maskedFails = true;
	fixture.tokens = [{ id: 1, status: 1, name: "567 Agent", group: "default", key: "********" }];
	await expect(service.getApiKey()).rejects.toThrow();
	expect(fixture.calls.some((c) => c.method === "POST" && c.path === "/api/token/")).toBe(false);
});

it.each([true, false])(
	"force refresh honors 429 cooldown with cached quota=%s and resumes after expiry",
	async (cached) => {
		if (!cached)
			writeFileSync(
				join(fixture.home, "567api-session.json"),
				JSON.stringify({ isLoggedIn: true, accessToken: "fixture-account" }),
			);
		const { NewApiService } = await import("./newapi-service.js");
		const service = NewApiService.getInstance();
		fixture.quotaStatus = 429;
		expect(await service.refreshQuota(true)).toMatchObject({ success: false });
		const before = fixture.calls.filter((c) => c.path === "/api/user/self").length;
		for (let i = 0; i < 4; i++) await service.refreshQuota(true);
		expect(fixture.calls.filter((c) => c.path === "/api/user/self")).toHaveLength(before);
		fixture.quotaStatus = 200;
		fixture.quota = 1000000;
		vi.setSystemTime(Date.now() + 120001);
		const result = await Promise.all([service.refreshQuota(true), service.refreshQuota(true)]);
		expect(result).toEqual([
			{ success: true, quota: 1000000, quotaUsd: 2 },
			{ success: true, quota: 1000000, quotaUsd: 2 },
		]);
		expect(fixture.calls.filter((c) => c.path === "/api/user/self")).toHaveLength(before + 1);
	},
);

it("stops group sync on a rate-limited catalog and avoids repeated token reads until cooldown ends", async () => {
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	fixture.limitModels = true;
	fixture.tokens = [{ id: 1, status: 1, name: "567 Agent [chat]", group: "chat", key: "sk-fixture-test-long-key" }];
	expect(await service.syncSingleGroup("chat")).toMatchObject({ success: false });
	expect(fixture.calls.map((call) => call.path)).toEqual(["/api/token/", "/api/user/models"]);
	fixture.limitModels = false;
	vi.setSystemTime(Date.now() + 119_999);
	expect(await service.syncSingleGroup("chat")).toMatchObject({ success: false });
	expect(fixture.calls).toHaveLength(2);
	vi.setSystemTime(Date.now() + 1);
	expect(await service.syncSingleGroup("chat")).toMatchObject({ success: true });
});

it("shares a billing cooldown with account requests while keeping cached quota", async () => {
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	fixture.limitBilling = true;
	expect(await service.readBilledUsage()).toMatchObject({ status: "unavailable" });
	expect(await service.refreshQuota(true)).toMatchObject({ success: true, quota: 500000 });
	expect(fixture.calls.map((call) => call.path)).toEqual(["/api/log/self/stat"]);
	vi.setSystemTime(Date.now() + 120_001);
	expect(await service.refreshQuota(true)).toMatchObject({ success: true });
	expect(fixture.calls.map((call) => call.path)).toEqual(["/api/log/self/stat", "/api/user/self"]);
});

it("protects a manually configured provider and only imports the missing group on refresh", async () => {
	const file = join(fixture.home, "models.json");
	const manual = {
		apiKey: "sk-fixture-private-configuration",
		baseUrl: "https://example.org/v1",
		models: [{ id: "mine" }],
		disabled: true,
	};
	writeFileSync(file, JSON.stringify({ providers: { "567api_chat": manual }, defaultModel: "567api_chat/mine" }));
	fixture.groups = { chat: { ratio: 1 }, other: { ratio: 2 } };
	fixture.tokens = [siteToken(3, "chat"), siteToken(4, "other")];
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	await service.refreshSyncedGroups();
	const saved = JSON.parse(readFileSync(file, "utf8"));
	expect(saved.providers["567api_chat"]).toEqual(manual);
	expect(saved.defaultModel).toBe("567api_chat/mine");
	expect(saved.providers["567api_other"].apiKey).toBe("sk-fixture-resolved-token-4");
	expect(fixture.calls.filter((c) => c.path.endsWith("/key")).map((c) => c.path)).toEqual(["/api/token/4/key"]);
});

it("paces a ten-group import, then serves settings, local removals and the picker without another sync", async () => {
	fixture.tokens = Array.from({ length: 10 }, (_, i) => siteToken(i + 1, `group${i}`));
	fixture.groups = Object.fromEntries(fixture.tokens.map((token) => [token.group, { ratio: 1 }]));
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	const started = Date.now();
	const startup = service.refreshGroupsAndModelsInBackground({ startup: true });
	await vi.advanceTimersByTimeAsync(12000);
	expect(await startup).toMatchObject({ success: true });
	const models = fixture.calls.filter((call) => call.path === "/v1/models");
	expect(models).toHaveLength(10);
	expect(fixture.calls).toHaveLength(13);
	const writes = fixture.writes;
	await service.refreshGroupsAndModelsInBackground();
	for (const name of ["group0", "group1"]) {
		expect(await service.removeGroup(name)).toEqual({ success: true });
		await service.getStatus();
		await service.refreshGroupsAndModelsInBackground();
	}
	await service.refreshGroupsAndModelsInBackground();
	expect((await service.getStatus()).groups).toHaveLength(8);
	expect(fixture.calls).toHaveLength(13);
	expect(writes).toBe(1);
	expect(models.filter((c) => c.at - started < 2000).length).toBeLessThanOrEqual(3);
	expect(models[9].at - started).toBeGreaterThanOrEqual(8000);
	vi.resetModules();
	const restarted = await loadService();
	await restarted.refreshGroupsAndModelsInBackground({ startup: true });
	expect(fixture.calls).toHaveLength(13);
	expect((await restarted.getStatus()).groups).toHaveLength(8);
});

it("discovers existing groups even when the picker starts refreshing ahead of startup", async () => {
	fixture.groups = { chat: { ratio: 1 } };
	fixture.tokens = [siteToken(5, "chat")];
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	await Promise.all([
		service.refreshGroupsAndModelsInBackground(),
		service.refreshGroupsAndModelsInBackground({ startup: true }),
	]);
	expect((await service.getStatus()).groups?.map((g) => g.name)).toEqual(["chat"]);
	expect(fixture.calls.filter((c) => c.path === "/api/user/self/groups")).toHaveLength(1);
	const before = fixture.calls.length;
	await service.refreshGroupsAndModelsInBackground({ startup: true });
	expect(fixture.calls).toHaveLength(before);
	fixture.groups.other = { ratio: 1 };
	fixture.tokens.push(siteToken(6, "other"));
	await service.refreshSyncedGroups();
	expect((await service.getStatus()).groups).toHaveLength(2);
	const after = fixture.calls.length;
	await service.refreshSyncedGroups();
	expect(fixture.calls).toHaveLength(after);
	vi.setSystemTime(Date.now() + 600001);
	await service.refreshGroupsAndModelsInBackground();
	expect(fixture.calls.slice(after).map((c) => c.path)).toEqual(["/api/user/self/groups", "/v1/models", "/v1/models"]);
});

it("preserves the origin cooldown across a restart without losing the signed-in session", async () => {
	fixture.quotaStatus = 429;
	const { NewApiService } = await import("./newapi-service.js");
	await NewApiService.getInstance().refreshQuota(true);
	fixture.quotaStatus = 200;
	vi.resetModules();
	const restarted = await loadService();
	await restarted.refreshSyncedGroups();
	await restarted.refreshQuota(true);
	expect((await restarted.getStatus()).isLoggedIn).toBe(true);
	expect(fixture.calls.map((c) => c.path)).toEqual(["/api/user/self"]);
	vi.setSystemTime(Date.now() + 120001);
	await restarted.refreshQuota(true);
	expect(fixture.calls).toHaveLength(2);
});

it("opens a signed-in session before a large import and cancels queued reads on logout", async () => {
	fixture.groups = { first: { ratio: 1 }, second: { ratio: 1 }, third: { ratio: 1 } };
	fixture.tokens = Object.keys(fixture.groups).map((name, i) => siteToken(i + 1, name));
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	expect(await service.loginWithAccessToken("local-test")).toEqual({ success: true });
	expect((await service.getStatus()).isLoggedIn).toBe(true);
	const startup = service.refreshGroupsAndModelsInBackground({ startup: true });
	await vi.advanceTimersByTimeAsync(100);
	expect(fixture.calls.filter((c) => c.path === "/v1/models")).toHaveLength(2);
	await service.logout();
	const count = fixture.calls.length;
	await vi.advanceTimersByTimeAsync(5000);
	expect(await startup).toMatchObject({ success: false });
	expect(fixture.calls).toHaveLength(count);
	expect((await service.getStatus()).isLoggedIn).toBe(false);
	expect(JSON.parse(readFileSync(join(fixture.home, "models.json"), "utf8")).providers).toEqual({});
});

it("honors a disconnection during a paced batch", async () => {
	fixture.groups = { first: { ratio: 1 }, second: { ratio: 1 }, third: { ratio: 1 } };
	fixture.tokens = Object.keys(fixture.groups).map((name, i) => siteToken(i + 1, name));
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	const startup = service.refreshGroupsAndModelsInBackground({ startup: true });
	await vi.advanceTimersByTimeAsync(100);
	await service.removeGroup("first");
	await vi.advanceTimersByTimeAsync(2000);
	expect(await startup).toMatchObject({ success: true });
	expect((await service.getStatus()).groups?.map((g) => g.name)).toEqual(["second", "third"]);
	expect(
		JSON.parse(readFileSync(join(fixture.home, "models.json"), "utf8")).providers["567api_first"],
	).toBeUndefined();
});

it("stops at a 429 in a model list without committing a partial import", async () => {
	fixture.groups = { first: { ratio: 1 }, second: { ratio: 1 }, third: { ratio: 1 } };
	fixture.tokens = Object.keys(fixture.groups).map((name, i) => siteToken(i + 1, name));
	fixture.limitedModelNumber = 2;
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	expect(await service.refreshSyncedGroups()).toMatchObject({ success: false });
	await vi.advanceTimersByTimeAsync(5000);
	expect(await service.refreshSyncedGroups()).toMatchObject({ success: false });
	expect(fixture.calls.filter((c) => c.path === "/v1/models")).toHaveLength(2);
	expect(fixture.writes).toBe(0);
});

it("does not retry a failed directory on every hook mount and allows manual recovery", async () => {
	fixture.failDirectory = true;
	const { NewApiService } = await import("./newapi-service.js");
	const service = NewApiService.getInstance();
	for (let i = 0; i < 4; i++) await expect(service.getAvailableGroups()).rejects.toThrow();
	expect(fixture.calls).toHaveLength(1);
	fixture.failDirectory = false;
	fixture.groups = { chat: { ratio: 1 } };
	expect(await service.getAvailableGroups(true)).toHaveProperty("chat");
	expect(fixture.calls).toHaveLength(2);
});

it("keeps only origin deadlines in the cooldown cache and isolates route and cache cleanup", async () => {
	const { AccountRequestLimits } = await import("./account-request-limits.js");
	const { getApplicationCacheService } = await import("../cache/application-cache-service.js");
	const cache = getApplicationCacheService().namespace("api567-rate-limits");
	const other = getApplicationCacheService().namespace("service-routes");
	await other.ensure();
	writeFileSync(other.path("other.json"), "{}");
	const limits = new AccountRequestLimits();
	const origin = "https://api.567.wiki";
	const until = Date.now() + 180000;
	await limits.record(origin, new Date(until).toUTCString());
	await limits.record(origin, "10");
	const restarted = new AccountRequestLimits();
	expect(restarted.get(origin)).toBe(until);
	expect(restarted.get("https://a.567.wiki")).toBe(0);
	expect(JSON.parse(readFileSync(cache.path("origins.json"), "utf8"))).toEqual({
		schemaVersion: 1,
		deadlines: { [origin]: until },
	});
	expect(() => cache.path("..", "service-routes", "other.json")).toThrow();
	vi.setSystemTime(until);
	expect(new AccountRequestLimits().get(origin)).toBe(0);
	await cache.clear();
	expect(readFileSync(other.path("other.json"), "utf8")).toBe("{}");
});

it("does not restore administrator operations from cached session data", async () => {
	const file = join(fixture.home, "567api-session.json");
	writeFileSync(
		file,
		JSON.stringify({
			...JSON.parse(readFileSync(file, "utf8")),
			role: 100,
			userId: 2,
			channelRead: true,
			channelOperate: true,
		}),
	);
	const service = await loadService();
	const status = await service.getStatus();
	expect(status.role).toBeUndefined();
	expect(
		await service.accountCenter({
			generation: status.accountGeneration,
			query: { section: "channels", page: 1, keyword: "" },
		}),
	).toEqual({ status: "restricted" });
	expect(fixture.calls.some((call) => call.path.startsWith("/api/channel"))).toBe(false);
});
