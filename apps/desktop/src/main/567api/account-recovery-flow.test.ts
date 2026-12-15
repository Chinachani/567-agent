import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NewApiService } from "./newapi-service.js";

const network = vi.hoisted(() => ({
	calls: [] as string[],
	fixtures: new Map<string, unknown>(),
	hold: undefined as undefined | ((path: string, deliver: () => void) => boolean),
	home: "",
	refreshMessage: "Cookie 已过期",
	refreshStatus: 401,
	limitedPath: "",
	envelopeRejected: false,
	requireRefreshOrigin: false,
	loginRejected: true,
	loginDisplayName: "",
	offline: false,
	secureStorageAvailable: true,
	encryption: { enabled: false } as Record<string, unknown>,
	loginBodies: [] as Record<string, unknown>[],
}));

vi.mock("@567agent/action-rpc", () => ({ getAgent567HomePath: () => network.home }));

vi.mock("node:https", async () => {
	const { EventEmitter } = await import("node:events");
	const { PassThrough } = await import("node:stream");
	return {
		default: {
			request: (
				url: URL,
				options: { headers: Record<string, string> },
				receive: (response: IncomingMessage) => void,
			) => {
				const request = new EventEmitter();
				let body = "";
				return Object.assign(request, {
					write: (chunk: string) => {
						body += chunk;
					},
					destroy: (error: Error) => request.emit("error", error),
					end: () => {
						network.calls.push(url.pathname);
						if (url.pathname.endsWith("/login")) network.loginBodies.push(JSON.parse(body));
						if (network.offline) {
							queueMicrotask(() =>
								request.emit(
									"error",
									Object.assign(new Error("Network is unreachable"), { code: "ENETUNREACH" }),
								),
							);
							return;
						}
						if (url.pathname === network.limitedPath) {
							const response = Object.assign(new PassThrough(), {
								statusCode: 429,
								headers: { "retry-after": "180" },
							});
							queueMicrotask(() => {
								receive(response as unknown as IncomingMessage);
								response.end();
							});
							return;
						}
						const isRefresh = url.pathname.endsWith("/refresh");
						const isLogin = url.pathname.endsWith("/login");
						const unauthorized =
							url.pathname.endsWith("/self") && options.headers.Authorization === "Bearer expired";
						const forbiddenOrigin =
							isRefresh && network.requireRefreshOrigin && options.headers.Origin !== url.origin;
						const status = forbiddenOrigin
							? 403
							: isRefresh
								? network.refreshStatus
								: unauthorized && !network.envelopeRejected
									? 401
									: 200;
						const payload = url.pathname.endsWith("/encryption-key")
							? { success: true, data: network.encryption }
							: isRefresh
								? status === 200
									? { success: true, data: { access_token: "fresh" } }
									: { success: false, message: network.refreshMessage }
								: unauthorized
									? { success: false, message: "登录已过期，请重新登录" }
									: isLogin && network.loginRejected
										? { success: false, message: "password changed" }
										: isLogin
											? {
													success: true,
													data: {
														access_token: "fresh",
														user: {
															username: "user",
															display_name: network.loginDisplayName,
															quota: 500000,
														},
													},
												}
											: url.pathname.endsWith("/self")
												? { success: true, data: { quota: 500000 } }
												: { success: true, data: {} };
						const response = Object.assign(new PassThrough(), {
							statusCode: status,
							headers: isLogin ? { "set-cookie": ["session=fresh"] } : {},
						});
						const deliver = () => {
							receive(response as unknown as IncomingMessage);
							response.end(JSON.stringify(network.fixtures.get(url.pathname) ?? payload));
						};
						if (!network.hold?.(url.pathname, deliver)) queueMicrotask(deliver);
					},
				});
			},
		},
	};
});

vi.mock("electron", () => ({
	BrowserWindow: { getAllWindows: () => [] },
	safeStorage: {
		isEncryptionAvailable: () => network.secureStorageAvailable,
		getSelectedStorageBackend: () => "gnome_libsecret",
		encryptString: (value: string) => Buffer.from(value),
		decryptString: (value: Buffer) => value.toString(),
	},
}));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: () => {}, warn: () => {}, error: () => {} }) }));
// These flows exercise account/model persistence, without attaching to live agent runtimes.
vi.mock("../agent-runtime/host-services.js", () => ({ refreshSharedModelRouting: vi.fn() }));
vi.mock("../models/model-settings-host.js", () => ({
	getDesktopModelSettingsService: () => ({
		getConfig: async () => ({ providers: {} }),
		replaceConfig: async () => {},
	}),
}));

describe("account balance recovery through the desktop service", () => {
	let root: string;
	let service: NewApiService;
	beforeEach(async () => {
		vi.resetModules();
		vi.useFakeTimers();
		root = mkdtempSync(join(tmpdir(), "567-account-recovery-"));
		network.home = root;
		vi.stubEnv("AGENT567_HOME", root);
		network.calls = [];
		network.fixtures.clear();
		network.hold = undefined;
		network.refreshMessage = "Cookie 已过期";
		network.refreshStatus = 401;
		network.limitedPath = "";
		network.envelopeRejected = false;
		network.requireRefreshOrigin = false;
		network.loginRejected = true;
		network.loginDisplayName = "";
		network.offline = false;
		network.secureStorageAvailable = true;
		network.encryption = { enabled: false };
		network.loginBodies = [];
		const { encryptSecret } = await import("./security.js");
		writeFileSync(
			join(root, "567api-session.json"),
			JSON.stringify({
				isLoggedIn: true,
				authType: "account",
				username: "user",
				accessToken: encryptSecret("expired"),
				cookie: encryptSecret("expired-cookie"),
			}),
		);
		const { getDesktopCredentialVault } = await import("../credentials/desktop-credential-vault.js");
		const { saveAccountCredentials } = await import("./account-credentials.js");
		saveAccountCredentials(getDesktopCredentialVault(), { username: "user", password: "old" });
		const { initializeMainMessages } = await import("../i18n/messages.js");
		initializeMainMessages("zh");
		const module = await import("./newapi-service.js");
		service = module.NewApiService.getInstance();
	});
	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});

	it("shares rate reads across status subscribers and broadcasts a display change at the same unit price", async () => {
		network.refreshStatus = 200;
		const broadcast = vi.spyOn(service, "broadcastStatus");
		network.fixtures.set("/api/status", { success: true, data: { quota_per_unit: 500000 } });
		await Promise.all([service.getStatus(true), service.getStatus(true)]);
		await vi.advanceTimersByTimeAsync(1);
		expect((await service.getStatus()).billing).toEqual({ perUsd: 500000, symbol: "$", exchange: 1 });
		vi.setSystemTime(Date.now() + 15 * 60000);
		broadcast.mockClear();
		network.fixtures.set("/api/status", {
			success: true,
			data: { quota_per_unit: 500000, quota_display_type: "TOKENS" },
		});
		await service.getStatus(true);
		await vi.advanceTimersByTimeAsync(1);
		expect((await service.getStatus()).billing).toEqual({ perUsd: 500000 });
		expect(network.calls.filter((path) => path === "/api/status")).toHaveLength(2);
		expect(broadcast).toHaveBeenCalledTimes(1);
	});

	it("refreshes a purchased balance at the configured rate and submits the order once", async () => {
		network.refreshStatus = 200;
		network.fixtures.set("/api/user/self", { success: true, data: { id: 1, role: 1, quota: 5000000 } });
		network.fixtures.set("/api/status", {
			success: true,
			data: { quota_per_unit: 1000000, quota_display_type: "CNY", usd_exchange_rate: 7 },
		});
		network.fixtures.set("/api/subscription/plans", {
			success: true,
			data: [
				{
					plan: {
						id: 3,
						title: "Monthly",
						currency: "USD",
						duration_unit: "month",
						duration_value: 1,
						price_amount: 3.75,
						total_amount: 2000000,
						enabled: true,
						allow_balance_pay: true,
					},
				},
			],
		});
		network.fixtures.set("/api/subscription/balance/pay", { success: true, data: null });
		const generation = (await service.getStatus()).accountGeneration;
		const fetchPage = (section: string) =>
			service.accountCenter({ generation, query: { section, page: 1, keyword: "" } });
		expect(await fetchPage("profile")).toMatchObject({ status: "ready", billing: { perUsd: 1000000 } });
		expect(await service.getStatus()).toMatchObject({
			quota: 5000000,
			quotaUsd: 5,
			billing: { perUsd: 1000000, symbol: "¥", exchange: 7 },
		});
		const plans = await fetchPage("plans");
		if (plans.status !== "ready") throw Error(plans.status);
		network.fixtures.set("/api/user/self", { success: true, data: { id: 1, role: 1, quota: 1250000 } });
		const write = { generation, ticket: plans.ticket, action: plans.rows[0].actions?.[0] };
		expect(await service.accountCenter(write)).toMatchObject({ status: "saved" });
		await vi.advanceTimersByTimeAsync(1);
		expect(await service.getStatus()).toMatchObject({ quota: 1250000, quotaUsd: 1.25 });
		expect(await service.accountCenter(write)).toMatchObject({ status: "stale" });
		expect(network.calls.filter((path) => path === "/api/subscription/balance/pay")).toHaveLength(1);
		expect(network.calls.filter((path) => path === "/api/status")).toHaveLength(1);
	});
	it.each(["/api/user/login/encryption-key", "/api/user/login", "/api/user/auth/refresh"])(
		"shares an empty 429 from %s with login, credential reads and manual refresh until Retry-After",
		async (path) => {
			network.limitedPath = path;
			network.loginRejected = false;
			if (path.endsWith("/refresh")) {
				expect(await service.refreshQuota(true)).toEqual({ success: false });
				expect(network.loginBodies).toHaveLength(0);
			} else {
				expect(await service.loginWithPassword("user", "fixture")).toMatchObject({ success: false });
			}
			expect(network.calls.at(-1)).toBe(path);
			const before = [...network.calls];
			network.limitedPath = "";
			vi.setSystemTime(Date.now() + 120_001);
			expect(await service.loginWithPassword("user", "fixture")).toMatchObject({ success: false });
			expect(await service.loginWithAccessToken("fixture")).toMatchObject({
				success: false,
				message: expect.stringContaining("60 秒"),
			});
			await expect(service.getApiKey()).rejects.toThrow();
			await service.refreshQuota(true);
			expect(network.calls).toEqual(before);
			expect(service.getRawSession().isLoggedIn).toBe(true);
			vi.setSystemTime(Date.now() + 60_000);
			expect(await service.loginWithPassword("user", "fixture")).toEqual({ success: true });
		},
	);

	it.each(["/api/user/auth/refresh", "/api/user/login", "/api/user/self"])(
		"discards a late %s after logout",
		async (path) => {
			network.refreshStatus = path === "/api/user/login" ? 401 : 200;
			network.loginRejected = false;
			const blocked = new Promise<() => void>((resolve) => {
				network.hold = (url, deliver) => {
					if (url !== path || (path === "/api/user/self" && !network.calls.includes("/api/user/auth/refresh")))
						return false;
					resolve(deliver);
					return true;
				};
			});
			const pending = service.refreshQuota(true);
			const deliver = await blocked;
			await service.logout();
			const count = network.calls.length;
			deliver();
			expect(await pending).toEqual({ success: false });
			expect(service.getRawSession()).toEqual({ isLoggedIn: false });
			expect(network.calls).toHaveLength(count);
			expect(JSON.parse(readFileSync(join(root, "567api-session.json"), "utf8"))).toEqual({ isLoggedIn: false });
		},
	);

	it("renews an expired account token with the selected API origin and preserves the login", async () => {
		network.refreshStatus = 200;
		network.requireRefreshOrigin = true;
		expect(await service.refreshQuota(true)).toEqual({ success: true, quota: 500000, quotaUsd: 1 });
		expect(service.getRawSession()).toMatchObject({ isLoggedIn: true, username: "user", accessToken: "fresh" });
		expect(network.calls.some((path) => path.endsWith("/login"))).toBe(false);
	});

	it("renews an HTTP 200 rejected-login envelope without requiring logout", async () => {
		network.envelopeRejected = true;
		network.refreshStatus = 200;
		expect(await service.refreshQuota(true)).toEqual({ success: true, quota: 500000, quotaUsd: 1 });
		expect(service.getRawSession()).toMatchObject({ isLoggedIn: true, accessToken: "fresh" });
		expect(network.calls.filter((path) => path.endsWith("/refresh"))).toHaveLength(1);
	});

	it("clears login after explicit automatic credential rejection and allows manual recovery", async () => {
		expect(await service.refreshQuota(true)).toEqual({ success: false });
		expect(service.getRawSession()).toEqual({ isLoggedIn: false });
		expect(JSON.parse(readFileSync(join(root, "567api-session.json"), "utf8"))).toEqual({ isLoggedIn: false });
		expect(network.calls.filter((path) => path.endsWith("/login"))).toHaveLength(1);
		const callsAfterFailure = network.calls.length;
		for (let i = 0; i < 3; i++) expect(await service.refreshQuota(true)).toEqual({ success: false });
		expect(network.calls).toHaveLength(callsAfterFailure);
		network.loginRejected = false;
		expect(await service.loginWithPassword("user", "new")).toEqual({ success: true });
		expect(await service.refreshQuota(true)).toEqual({ success: true, quota: 500000, quotaUsd: 1 });
	});

	it("keeps the login username distinct from the display name for account initials", async () => {
		network.loginRejected = false;
		network.loginDisplayName = "Different Display Name";
		expect((await service.loginWithPassword("user", "new")).success).toBe(true);
		expect(await service.getStatus()).toMatchObject({ username: "Different Display Name", loginUsername: "user" });
		expect(JSON.parse(readFileSync(join(root, "567api-session.json"), "utf8"))).toMatchObject({
			loginUsername: "user",
		});
	});

	it("uses encryption for both automatic account recovery and manual login", async () => {
		const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
		const publicKey = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
		const kid = createHash("sha256")
			.update(pair.publicKey.export({ type: "spki", format: "der" }))
			.digest("hex")
			.slice(0, 32);
		network.encryption = { enabled: true, kid, public_key: publicKey };
		network.loginRejected = false;
		expect((await service.refreshQuota(true)).success).toBe(true);
		expect((await service.loginWithPassword("user", "new")).success).toBe(true);
		expect(network.loginBodies).toHaveLength(2);
		for (const body of network.loginBodies) {
			expect(body).not.toHaveProperty("password");
			expect(body.encryption_key_id).toBe(kid);
			expect(body.password_encrypted).toMatch(/^v2\./);
		}
	});

	it("preserves the login when a 403 refresh response may come from a network interceptor", async () => {
		network.refreshStatus = 403;
		network.refreshMessage = "Forbidden by upstream network policy";

		expect(await service.refreshQuota(true)).toEqual({ success: false });
		expect(service.getRawSession()).toMatchObject({ isLoggedIn: true, username: "user" });
		expect(JSON.parse(readFileSync(join(root, "567api-session.json"), "utf8"))).toMatchObject({ isLoggedIn: true });
		expect(network.calls.some((path) => path.endsWith("/login"))).toBe(false);
	});

	it("does not use a saved password for an invalid-parameter refresh response", async () => {
		network.refreshStatus = 400;
		network.refreshMessage = "参数无效，请重新登录后检查";
		expect(await service.refreshQuota(true)).toEqual({ success: false });
		expect(network.calls.some((path) => path.endsWith("/login"))).toBe(false);
	});

	it("preserves a saved cookie when startup refresh fails because the network is unreachable", async () => {
		const sessionPath = join(root, "567api-session.json");
		const saved = JSON.parse(readFileSync(sessionPath, "utf8")) as Record<string, unknown>;
		delete saved.accessToken;
		writeFileSync(sessionPath, JSON.stringify(saved));
		network.offline = true;
		vi.resetModules();
		const module = await import("./newapi-service.js");
		service = module.NewApiService.getInstance();
		for (let i = 0; i < 20; i++) await Promise.resolve();

		expect(service.getRawSession()).toMatchObject({ isLoggedIn: true, username: "user" });
		expect(JSON.parse(readFileSync(sessionPath, "utf8"))).toMatchObject({ isLoggedIn: true });
	});

	it("clears the persisted login when startup refresh is explicitly rejected", async () => {
		const sessionPath = join(root, "567api-session.json");
		const saved = JSON.parse(readFileSync(sessionPath, "utf8")) as Record<string, unknown>;
		delete saved.accessToken;
		writeFileSync(sessionPath, JSON.stringify(saved));
		vi.resetModules();
		const module = await import("./newapi-service.js");
		service = module.NewApiService.getInstance();
		await vi.advanceTimersByTimeAsync(0);
		for (let i = 0; i < 30; i++) await Promise.resolve();

		expect(service.getRawSession()).toEqual({ isLoggedIn: false });
		expect(JSON.parse(readFileSync(sessionPath, "utf8"))).toEqual({ isLoggedIn: false });
	});

	it("preserves encrypted session data when the OS keyring is temporarily unavailable", async () => {
		const path = join(root, "567api-session.json");
		const savedContents = readFileSync(path, "utf8");
		network.secureStorageAvailable = false;
		vi.resetModules();
		try {
			const module = await import("./newapi-service.js");
			const recoveredService = module.NewApiService.getInstance();
			expect(recoveredService.getRawSession().isLoggedIn).toBe(false);
			expect(readFileSync(path, "utf8")).toBe(savedContents);
		} finally {
			network.secureStorageAvailable = true;
			network.encryption = { enabled: false };
			network.loginBodies = [];
		}
	});

	it("does not let image preferences overwrite an encrypted session when keyring access is unavailable", async () => {
		vi.resetModules();
		network.secureStorageAvailable = true;
		network.encryption = { enabled: false };
		network.loginBodies = [];
		const { encryptSecret } = await import("./security.js");
		const sessionPath = join(root, "567api-session.json");
		writeFileSync(
			sessionPath,
			JSON.stringify({
				isLoggedIn: true,
				authType: "account",
				username: "user",
				accessToken: encryptSecret("still-valid-token"),
				cookie: encryptSecret("still-valid-cookie"),
			}),
		);
		const originalSession = readFileSync(sessionPath, "utf8");
		network.secureStorageAvailable = false;

		const { NewApiService: ReloadedNewApiService } = await import("./newapi-service.js");
		const recoveringService = ReloadedNewApiService.getInstance();
		expect(await recoveringService.setImageGroup("images")).toMatchObject({ success: false });
		expect(await recoveringService.setImageModel("image-model")).toMatchObject({ success: false });
		expect(readFileSync(sessionPath, "utf8")).toBe(originalSession);
	});
});
