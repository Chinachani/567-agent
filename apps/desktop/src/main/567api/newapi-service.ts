import type { Api567ModelSyncResult } from "../../preload/api-types/567api.js";
import type { CenterAccess, CenterResult } from "../../shared/account-center.js";
import { getProviderIconForGroup } from "../../shared/api567/group-display.js";
import { isPaymentUnavailable } from "../../shared/api567/payment-failure.js";
import { type BillingRate, billingFromStatus } from "../../shared/billing-rate.js";
import type { DeviceGrantRequest, DeviceGrantState } from "../../shared/device-grant.js";
import type { Api567BilledSnapshot, Api567SiteUsage } from "../../shared/local-usage-log.js";
import { DEFAULT_CHAT_INFERENCE_API } from "../../shared/model-inference-api.js";
import { isImageOnlyGroup, supportsConversation } from "../../shared/model-output-kind.js";
import { isRevokedSessionWindow, revokeSessionWindow, sessionWindowTargets } from "../session-window-target.js";
import { isAccountResponseRejected } from "./access-token-refresh.js";
import { AccountCenter, centerAccess } from "./account-center.js";
import { DeviceNotes } from "./account-details.js";
import { AccountRequestLimits } from "./account-request-limits.js";
import { BilledUsageReader, retryAfter } from "./billed-usage.js";
import { DeviceGrantService } from "./device-grant.js";
import {
	fullTokenKey,
	parseTokenPage,
	type RawNewApiToken,
	selectGroupToken,
	tokenGroup,
	tokenName,
} from "./group-tokens.js";
import { siteUsagePage, siteUsageQuery } from "./site-usage.js";

export type { RawNewApiToken } from "./group-tokens.js";

function getModelScore(id: string): number {
	const lower = id.toLowerCase();
	if (lower === "gemini-3.8-flash-high") return 120;
	if (lower.includes("3.8")) return 100;
	if (lower.includes("3.7")) return 95;
	if (lower.includes("3.5")) return 90;
	if (lower.includes("3-") || lower.includes("3.")) return 85;
	if (lower.includes("2.5")) return 80;
	if (lower.includes("2.0") || lower.includes("2-")) return 75;
	if (lower.includes("4o")) return 70;
	if (lower.includes("r1") || lower.includes("reasoner")) return 65;
	if (lower.includes("deepseek")) return 60;
	return 10;
}

function pickBestModel(models: ModelDefinition[]): ModelDefinition | undefined {
	if (!models || models.length === 0) return undefined;
	const sorted = models
		.filter((model) => supportsConversation(model.id, model))
		.sort((a, b) => getModelScore(b.id) - getModelScore(a.id));
	return sorted[0];
}

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { dirname, join } from "node:path";
import { getAgent567HomePath } from "@567agent/action-rpc";
import { BrowserWindow } from "electron";
import {
	API567_DISCOVERY_ORIGIN,
	API567_ROUTES,
	type Api567RouteCatalog,
	type Api567RouteId,
	type Api567RouteProbe,
	parseApi567RouteList,
} from "../../shared/service-routes.js";
import { refreshSharedModelRouting } from "../agent-runtime/host-services.js";
import { getDesktopCredentialVault } from "../credentials/desktop-credential-vault.js";
import { mainT } from "../i18n/index.js";
import { getAppLogger } from "../logger.js";
import { api567CatalogGroupIcon, enrichApi567Model, loadApi567ModelCatalog } from "../models/api567-model-metadata.js";
import { combineListedModel, parseModelList } from "../models/model-context-metadata.js";
import { getDesktopModelSettingsService } from "../models/model-settings-host.js";
import type { ModelDefinition, ModelsConfig } from "../models/model-settings-service.js";
import {
	AccessTokenRefreshCoordinator,
	AccountLoginRejectedError,
	isRefreshCookieRejected,
	RefreshCookieRejectedError,
	refreshWithAccountRecovery,
} from "./access-token-refresh.js";
import { loadAccountCredentials, removeAccountCredentials, saveAccountCredentials } from "./account-credentials.js";
import {
	DEFAULT_IMAGE_MODEL,
	getAccountIdentityKey,
	getProviderIdForGroup,
	isGroupAvailable,
	isManaged567Provider,
	isValidModelKeyInConfig,
	mergeGroupModelsPreservingManualEdits,
	partitionGroupModels,
	providerIdForGroupName,
} from "./group-selection.js";
import { PasswordLoginEncryptionError, preparePasswordLogin } from "./password-login.js";
import {
	containsNonAscii,
	decryptSecret,
	encryptSecret,
	getSecurityHeaders,
	isSecureCredentialStorageAvailable,
} from "./security.js";
import { getApi567RouteStore } from "./service-route-store.js";

const log = getAppLogger("567api");

const DEFAULT_QUOTA_PER_USD = 500_000;
const OFFICIAL_BILLING: BillingRate = { perUsd: DEFAULT_QUOTA_PER_USD, symbol: "$", exchange: 1 };
const AVAILABLE_GROUPS_CACHE_TTL_MS = 10 * 60 * 1000;
const MANUAL_REFRESH_DEDUP_MS = 5_000;
const BACKGROUND_REFRESH_ERROR_COOLDOWN_MS = 15 * 1000;

function isExplicitAuthenticationFailure(error: unknown): boolean {
	if (error instanceof AccountLoginRejectedError) return true;
	if (error instanceof RefreshCookieRejectedError) return error.status !== 403;
	if (typeof error !== "object" || error === null) return false;
	const candidate = error as { status?: unknown; statusCode?: unknown; code?: unknown; cause?: unknown };
	const status = Number(candidate.status ?? candidate.statusCode);
	if (status === 403 || Number(candidate.code) === 403) return false;
	if (status === 401) return true;
	if (
		typeof candidate.code === "string" &&
		/^(?:401|UNAUTHORIZED|AUTHENTICATION_FAILED|INVALID_CREDENTIALS)$/i.test(candidate.code)
	) {
		return true;
	}
	return (
		candidate.cause !== undefined && candidate.cause !== error && isExplicitAuthenticationFailure(candidate.cause)
	);
}

export interface Api567GroupInfo {
	name: string;
	desc: string;
	ratio: number;
	enabled: boolean;
	modelsCount?: number;
	models?: string[];
	imageModels?: string[];
}

export interface Api567Session extends CenterAccess {
	/** Local disconnects remain explicit until the user reconnects the group. */
	disconnectedGroups?: string[];
	tokenScopedGroups?: string[];
	groupsOrigin?: string;
	groupSyncCompletedAt?: number;
	isLoggedIn: boolean;
	authType?: "access_token" | "account";
	username?: string;
	loginUsername?: string;
	accessToken?: string;
	apiKey?: string;
	quota?: number;
	quotaUsd?: number;
	cookie?: string;
	activeGroup?: string;
	imageGroup?: string;
	imageModel?: string;
	groups?: Api567GroupInfo[];
	availableGroups?: Record<string, { desc: string; ratio: number }>;
	lastUpdated?: string;
	groupsUpdated?: string;
	modelsCount?: number;
}

export interface Api567Status extends CenterAccess {
	billing?: BillingRate;
	accountGeneration?: number;
	serviceRouteError?: boolean;
	serviceRoute?: Api567RouteId;
	serviceRoutes?: Api567RouteCatalog;
	isLoggedIn: boolean;
	authType?: "access_token" | "account";
	username?: string;
	loginUsername?: string;
	apiKeyMasked?: string;
	quota?: number;
	quotaUsd?: number;
	activeGroup?: string;
	activeModel?: string;
	imageGroup?: string;
	imageModel?: string;
	groups?: Api567GroupInfo[];
	availableGroups?: Record<string, { desc: string; ratio: number }>;
	lastUpdated?: string;
	groupsUpdated?: string;
	availableGroupsState?: "idle" | "loaded" | "error";
	modelsRefreshState?: "idle" | "loaded" | "error";
	confirmedProviderIds?: string[];
	failedProviderIds?: string[];
	removedProviderIds?: string[];
	availableProviderIds?: string[];
	modelsCount?: number;
}

// The first two groups can populate small accounts immediately. Larger accounts
// share this budget across already connected groups and newly discovered tokens.
function createGroupPacer() {
	let count = 0;
	let nextAt = 0;
	return async () => {
		const delay = nextAt - Date.now();
		if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
		count++;
		if (count >= 2) nextAt = Date.now() + 1000;
	};
}

interface GroupCredential {
	key: string;
	tokenScoped: boolean;
	fromConfig?: boolean;
}

interface GroupConnection extends GroupCredential {
	name: string;
	ratio: number;
	desc: string;
	icon: string;
	modelDefs: ModelDefinition[];
	imageModelIds: string[];
}

interface HttpResponse<T = unknown> {
	status: number;
	headers: Record<string, string | string[] | undefined>;
	data: T;
}

function request<T = unknown>(
	urlStr: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: unknown;
		timeoutMs?: number;
		signal?: AbortSignal;
		maxBytes?: number;
	} = {},
): Promise<HttpResponse<T>> {
	return new Promise((resolve, reject) => {
		const url = new URL(urlStr);
		const client = url.protocol === "http:" ? http : https;
		const postBody = options.body
			? typeof options.body === "string"
				? options.body
				: JSON.stringify(options.body)
			: null;

		const headers: Record<string, string> = {
			"User-Agent": "567-Agent-Desktop/1.0",
			...getSecurityHeaders(),
			...(postBody
				? {
						"Content-Type": "application/json",
						"Content-Length": String(Buffer.byteLength(postBody)),
					}
				: {}),
			...options.headers,
		};

		const req = client.request(
			url,
			{
				method: options.method || "GET",
				headers,
				timeout: options.timeoutMs ?? 15000,
				signal: options.signal,
			},
			(res) => {
				let raw = "";
				res.setEncoding("utf8");
				res.on("error", reject);
				res.on("data", (chunk) => {
					raw += chunk;
					if (options.maxBytes && Buffer.byteLength(raw) > options.maxBytes)
						req.destroy(new Error("Response too large"));
				});
				res.on("end", () => {
					let parsed: T;
					try {
						parsed = JSON.parse(raw) as T;
					} catch {
						parsed = raw as unknown as T;
					}
					resolve({
						status: res.statusCode || 0,
						headers: res.headers,
						data: parsed,
					});
				});
			},
		);

		req.on("timeout", () => {
			req.destroy(new Error("请求超时，请检查网络或 567 API 服务状态"));
		});

		req.on("error", reject);

		if (postBody) {
			req.write(postBody);
		}
		req.end();
	});
}

export { getProviderIconForGroup, getProviderIdForGroup };

function fetchPageHtml(urlStr: string, redirectCount = 0): Promise<{ html: string; url: string; status: number }> {
	return new Promise((resolve, reject) => {
		const u = new URL(urlStr);
		const client = u.protocol === "http:" ? http : https;
		const req = client.get(
			u,
			{
				headers: {
					"User-Agent":
						"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
					Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
				},
				timeout: 8000,
			},
			(res) => {
				if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
					res.resume();
					if (redirectCount >= 10) {
						return reject(new Error("Too many redirects while fetching payment page"));
					}
					return resolve(fetchPageHtml(new URL(res.headers.location, u).href, redirectCount + 1));
				}
				let raw = "";
				res.setEncoding("utf8");
				res.on("data", (c) => {
					raw += c;
				});
				res.on("end", () => resolve({ html: raw, url: urlStr, status: res.statusCode ?? 0 }));
			},
		);
		req.on("error", reject);
		req.on("timeout", () => req.destroy(new Error("Request timeout")));
	});
}

class AccountRateLimitError extends Error {
	constructor(until: number) {
		const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
		super(mainT("api567.rateLimited", { seconds }));
		this.name = "AccountRateLimitError";
	}
}

export class NewApiService {
	private routeChangePending = false;
	private routeDiscovery: Promise<Api567RouteCatalog> | undefined;
	private routeDiscoveryRetryAt = 0;
	public async refreshServiceRoutes(force = false): Promise<Api567RouteCatalog> {
		const store = getApi567RouteStore();
		if (this.routeDiscovery) return this.routeDiscovery;
		const cached = store.catalog;
		if (
			!force &&
			((cached.updatedAt && Date.now() - cached.updatedAt < 5 * 60_000) || Date.now() < this.routeDiscoveryRetryAt)
		)
			return cached;
		this.routeDiscovery = (async () => {
			try {
				const response = await this.accountRequest<unknown>(`${API567_DISCOVERY_ORIGIN}/api/status`, {
					signal: AbortSignal.timeout(8000),
					maxBytes: 128 * 1024,
				});
				const root = response.data;
				if (
					response.status !== 200 ||
					!root ||
					typeof root !== "object" ||
					!("success" in root) ||
					root.success !== true ||
					!("data" in root) ||
					!root.data ||
					typeof root.data !== "object" ||
					!("api_info" in root.data) ||
					("api_info_enabled" in root.data && root.data.api_info_enabled === false)
				)
					throw new Error("Invalid service route response");
				await store.saveCatalog(parseApi567RouteList(root.data.api_info));
				this.routeDiscoveryRetryAt = 0;
				return { ...store.catalog, source: "live" as const };
			} catch {
				this.routeDiscoveryRetryAt = Date.now() + 60_000;
				return { ...store.catalog, refreshFailed: true };
			} finally {
				this.routeDiscovery = undefined;
			}
		})();
		return this.routeDiscovery;
	}
	public getServiceOrigin(): string {
		return getApi567RouteStore().origin;
	}
	private get baseServer(): string {
		return this.getServiceOrigin();
	}
	private get baseV1(): string {
		return `${this.baseServer}/v1`;
	}

	public async probeServiceRoute(route: Api567RouteId, signal?: AbortSignal): Promise<Api567RouteProbe> {
		const target = getApi567RouteStore().resolve(route);
		if (!target) return { route, ok: false, error: "unavailable" };
		const start = performance.now();
		try {
			const response = await this.accountRequest<{ success?: boolean }>(`${target.origin}/api/status`, {
				signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
				maxBytes: 64 * 1024,
			});
			if (response.status !== 200 || response.data?.success !== true)
				return { route, ok: false, error: "invalid-response" };
			return { route, ok: true, elapsedMs: Math.round(performance.now() - start) };
		} catch {
			return { route, ok: false, error: "unreachable" };
		}
	}

	public async selectServiceRoute(route: Api567RouteId, signal?: AbortSignal): Promise<Api567RouteProbe> {
		if (this.routeChangePending) return { route, ok: false, error: "unavailable" };
		this.routeChangePending = true;
		try {
			const target = getApi567RouteStore().resolve(route);
			if (!target) return { route, ok: false, error: "unavailable" };
			const token = this.currentSession.accessToken;
			const cookie = this.currentSession.cookie;
			const loggedIn = this.currentSession.isLoggedIn;
			const probe = await this.probeServiceRoute(route, signal);
			if (!probe.ok) return probe;
			if (this.preservedEncryptedSession || (loggedIn && !token)) return { route, ok: false, error: "unavailable" };
			if (loggedIn) {
				const response = await this.accountRequest<{ success?: boolean }>(`${target.origin}/api/user/self`, {
					headers: { Authorization: `Bearer ${token}` },
					signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
					maxBytes: 128 * 1024,
				});
				if (response.status !== 200 || response.data?.success !== true)
					return { route, ok: false, error: "account-rejected" };
			}
			if (signal?.aborted) return { route, ok: false, error: "unavailable" };
			if (
				this.currentSession.accessToken !== token ||
				this.currentSession.cookie !== cookie ||
				this.currentSession.isLoggedIn !== loggedIn
			) {
				return { route, ok: false, error: "account-changed" };
			}
			await getApi567RouteStore().select(route);
			Object.assign(this.currentSession, {
				role: undefined,
				channelRead: false,
				channelOperate: false,
				channelWrite: false,
				auditRead: false,
			});
			this.resetAccountRuntimeState();
			try {
				refreshSharedModelRouting();
				await this.broadcastStatus();
			} catch (error) {
				// The route is already durable. Future catalog reads also refresh it;
				// a UI notification failure must not claim the configuration was kept.
				log.warn("Service route saved; immediate notification failed", error);
			}
			return probe;
		} catch (error) {
			log.warn("Service route switch failed; keeping current configuration", error);
			return { route, ok: false, error: "unreachable" };
		} finally {
			this.routeChangePending = false;
		}
	}
	private static instance: NewApiService;
	private readonly sessionFile = join(getAgent567HomePath(), "567api-session.json");
	private currentSession: Api567Session = { isLoggedIn: false };
	private preservedEncryptedSession = false;
	private readonly accountLimits = new AccountRequestLimits();
	private readonly keyReadLimits = new AccountRequestLimits("token-key");

	private get rateLimitedUntil(): number {
		return this.accountLimits.get(this.baseServer);
	}

	private async requestWithCooldown<T = unknown>(
		url: string,
		options?: Parameters<typeof request>[1],
	): Promise<HttpResponse<T>> {
		const { origin, pathname } = new URL(url);
		const keyRead = options?.method === "POST" && /^\/api\/token\/(?:\d+\/key|batch\/keys)$/.test(pathname);
		const blockedUntil = Math.max(this.accountLimits.get(origin), keyRead ? this.keyReadLimits.get(origin) : 0);
		if (blockedUntil > Date.now()) throw new AccountRateLimitError(blockedUntil);
		const response = await request<T>(url, options);
		if (response.status !== 429) return response;

		const now = Date.now();
		// Older sites share a single critical limit for login, renewal and key reads.
		const scoped = keyRead && response.headers["x-567-ratelimit-scope"] === "token-key";
		const limits = scoped ? this.keyReadLimits : this.accountLimits;
		const until = await limits.record(origin, response.headers["retry-after"]);
		const endpoint = pathname.replace(/\/token\/\d+\/key$/, "/token/:id/key");
		log.warn("567 API rate limit", { endpoint, scoped, waitSeconds: Math.ceil((until - now) / 1000) });
		if (scoped) throw new AccountRateLimitError(until);
		return response;
	}

	private async accountRequest<T = unknown>(
		url: string,
		options?: Parameters<typeof request>[1],
	): Promise<HttpResponse<T>> {
		const response = await this.requestWithCooldown<T>(url, options);
		if (response.status === 429) {
			throw new AccountRateLimitError(this.accountLimits.get(new URL(url).origin));
		}
		return response;
	}

	private readonly accessTokenRefresh = new AccessTokenRefreshCoordinator();
	private refreshQuotaPromise: Promise<{ success: boolean; quota?: number; quotaUsd?: number }> | null = null;
	private accountGeneration = 0;
	private center = new AccountCenter();
	private readonly grants = new DeviceGrantService({
		directory: join(getAgent567HomePath(), "device-grants"),
		session: () => {
			const { isLoggedIn, authType, userId, accessToken } = this.currentSession;
			if (!isLoggedIn || authType !== "account" || !userId || !accessToken) return;
			return { origin: this.baseServer, userId, accessToken, generation: this.accountGeneration };
		},
		request: (url, options) => this.accountRequest(url, options),
	});
	private getAccountAccess(): CenterAccess {
		const { isLoggedIn, userId, role, channelRead, channelOperate, channelWrite, auditRead } = this.currentSession;
		return isLoggedIn ? { userId, role, channelRead, channelOperate, channelWrite, auditRead } : {};
	}
	private applyProfile(profile: unknown) {
		const access = centerAccess(profile);
		if (!access.userId) {
			if (this.currentSession.role !== undefined)
				Object.assign(this.currentSession, {
					role: undefined,
					channelRead: false,
					channelOperate: false,
					channelWrite: false,
					auditRead: false,
				});
			return;
		}
		if (this.currentSession.userId && this.currentSession.userId !== access.userId)
			throw new Error("Account changed");
		Object.assign(this.currentSession, access);
	}
	public async deviceGrant(input: DeviceGrantRequest): Promise<DeviceGrantState> {
		if (this.currentSession.authType !== "account" || !this.currentSession.isLoggedIn)
			return { status: "error", error: "session" };
		const generation = this.accountGeneration;
		try {
			if (input?.action === "prepare" || input?.action === "refresh") {
				const profile = await this.requestWithAuth<{ success: boolean; data?: { user?: unknown } }>(
					`${this.baseServer}/api/user/self`,
					{ maxBytes: 131072, signal: AbortSignal.timeout(10000) },
					false,
				);
				this.assertCurrentAccount(generation);
				if (!profile.data?.success) return { status: "error", error: "session" };
				this.applyProfile(profile.data.data?.user ?? profile.data.data);
				this.saveSession(this.currentSession);
			}
			return await this.grants.handle(input);
		} catch (error) {
			return { status: "error", error: error instanceof AccountRateLimitError ? "limited" : "failed" };
		}
	}
	public async accountCenter(input: unknown): Promise<CenterResult> {
		const generation = this.accountGeneration;
		const server = this.baseServer;
		const access = this.getAccountAccess();
		const current = () =>
			generation === this.accountGeneration &&
			server === this.baseServer &&
			this.currentSession.isLoggedIn &&
			(access.role === undefined ||
				(access.role === this.currentSession.role &&
					access.channelRead === this.currentSession.channelRead &&
					access.channelOperate === this.currentSession.channelOperate &&
					access.channelWrite === this.currentSession.channelWrite &&
					access.auditRead === this.currentSession.auditRead));
		return this.center.run(input, {
			generation,
			access,
			accountLogin: this.currentSession.authType === "account",
			billing: () => this.readBillingRate(),
			notes: () =>
				access.userId
					? new DeviceNotes(join(getAgent567HomePath(), "device-notes"), server, access.userId)
					: undefined,
			logout: async () => {
				await this.logout();
				await this.broadcastStatus();
			},
			current,
			request: async (path, options) => {
				const url = server + path;
				const limits = {
					maxBytes: (path === "/api/pricing" ? 8 : 2) * 1024 * 1024,
					signal: AbortSignal.timeout(12000),
				};
				if (!options) return this.requestWithAuth(url, limits);
				const token = await this.ensureValidAccessToken();
				this.assertCurrentAccount(generation);
				if (!current()) throw new Error("Account changed");
				return this.accountRequest(url, { ...limits, ...options, headers: { Authorization: `Bearer ${token}` } });
			},
			onBalanceChanged: async () => {
				// A read started before payment may still carry the old balance. Let it finish first.
				if (this.refreshQuotaPromise) await this.refreshQuotaPromise;
				if (current()) await this.refreshQuota(true);
			},
			onProfile: (data) => {
				this.applyProfile(data);
				if (
					data &&
					typeof data === "object" &&
					"quota" in data &&
					typeof data.quota === "number" &&
					Number.isSafeInteger(data.quota)
				) {
					this.currentSession.quota = data.quota;
					this.currentSession.quotaUsd = this.quotaDollars(data.quota);
				}
				this.saveSession(this.currentSession);
			},
			limitedUntil: () => this.rateLimitedUntil,
		});
	}
	private readonly pendingGroupKeys = new Map<string, Promise<GroupCredential>>();
	private billedUsage = new BilledUsageReader();
	private siteUsageRequests = new Map<string, Promise<Api567SiteUsage>>();
	private billingRate?: {
		value?: BillingRate;
		until: number;
		limitedUntil?: number;
		pending?: Promise<BillingRate | undefined>;
	};
	private lastGroupsFetchError: { at: number; error: unknown } | undefined;
	private availableGroupsInFlight: {
		gen: number;
		force: boolean;
		promise: Promise<Record<string, { desc: string; ratio: number }>>;
	} | null = null;
	private backgroundRefreshInFlight: {
		gen: number;
		discover: boolean;
		promise: Promise<{ refreshed: boolean; success: boolean }>;
	} | null = null;
	private lastManualRefreshAt = 0;
	private initialDiscoveryPending = true;
	private lastBackgroundRefreshErrorAt = 0;
	private readonly confirmedModelProviderIds = new Set<string>();
	private readonly failedModelProviderIds = new Set<string>();
	private readonly removedModelProviderIds = new Set<string>();

	private constructor() {
		this.loadSession();
		setInterval(
			() => {
				if (this.currentSession.isLoggedIn) {
					void this.refreshQuota(false);
				}
			},
			5 * 60 * 1000,
		);
	}

	public static getInstance(): NewApiService {
		if (!NewApiService.instance) {
			NewApiService.instance = new NewApiService();
		}
		return NewApiService.instance;
	}

	private getTrustedOrigins(): string[] {
		try {
			return getApi567RouteStore().trustedOrigins;
		} catch {
			return [];
		}
	}

	private async mutateModelConfig(
		mutate: (current: ModelsConfig) => ModelsConfig | null | Promise<ModelsConfig | null>,
	): Promise<boolean> {
		const service = getDesktopModelSettingsService() as {
			getConfig: () => Promise<ModelsConfig>;
			replaceConfig: (config: ModelsConfig) => Promise<void>;
			updateConfig?: (
				fn: (current: ModelsConfig) => ModelsConfig | null | Promise<ModelsConfig | null>,
			) => Promise<boolean>;
		};
		if (typeof service.updateConfig === "function") {
			return service.updateConfig(mutate);
		}
		const current = await service.getConfig();
		const next = await mutate(current);
		if (!next) return false;
		await service.replaceConfig(next);
		return true;
	}

	private resetAccountRuntimeState(): void {
		this.accountGeneration += 1;
		this.center = new AccountCenter();
		this.refreshQuotaPromise = null;
		this.accessTokenRefresh.reset();
		this.pendingGroupKeys.clear();
		this.billedUsage = new BilledUsageReader();
		this.siteUsageRequests.clear();
		this.billingRate = undefined;
		this.lastGroupsFetchError = undefined;
		this.availableGroupsInFlight = null;
		this.backgroundRefreshInFlight = null;
		this.lastManualRefreshAt = 0;
		this.initialDiscoveryPending = true;
		this.lastBackgroundRefreshErrorAt = 0;
		this.confirmedModelProviderIds.clear();
		this.failedModelProviderIds.clear();
		this.removedModelProviderIds.clear();
	}

	private getModelsRefreshState(): "idle" | "loaded" | "error" {
		if (!this.currentSession.isLoggedIn) return "idle";
		if (this.lastGroupsFetchError || this.failedModelProviderIds.size > 0 || this.lastBackgroundRefreshErrorAt > 0) {
			return "error";
		}
		if (
			this.confirmedModelProviderIds.size > 0 ||
			this.removedModelProviderIds.size > 0 ||
			this.hasConfirmedAvailableGroups()
		) {
			return "loaded";
		}
		return "idle";
	}

	private hasConfirmedAvailableGroups(): boolean {
		return this.currentSession.groupsUpdated !== undefined && this.currentSession.availableGroups !== undefined;
	}

	private getAvailableGroupsState(): "idle" | "loaded" | "error" {
		if (!this.currentSession.isLoggedIn) return "idle";
		if (this.lastGroupsFetchError) return "error";
		if (
			this.hasConfirmedAvailableGroups() ||
			(this.currentSession.availableGroups !== undefined &&
				Object.keys(this.currentSession.availableGroups).length > 0)
		) {
			return "loaded";
		}
		return "idle";
	}

	private async clearManagedProvidersFromConfig(): Promise<void> {
		const trustedOrigins = this.getTrustedOrigins();
		await this.mutateModelConfig((config) => {
			const deletedIds = new Set<string>();
			for (const id of Object.keys(config.providers)) {
				if (isManaged567Provider(id, config.providers[id], trustedOrigins)) {
					delete config.providers[id];
					deletedIds.add(id);
				}
			}
			if (deletedIds.size === 0) return null;
			if (config.defaultModel) {
				const slash = config.defaultModel.indexOf("/");
				const defaultProviderId = slash > 0 ? config.defaultModel.slice(0, slash) : undefined;
				if (defaultProviderId && deletedIds.has(defaultProviderId)) {
					delete config.defaultModel;
				}
			}
			return config;
		});
	}

	public canViewSessionHistory(): boolean {
		return !!getApi567RouteStore().selectedRoute && this.currentSession.isLoggedIn;
	}

	public async getStatus(includeBilling = false): Promise<Api567Status> {
		const routes = getApi567RouteStore();
		if (!routes.selectedRoute) return { isLoggedIn: false, serviceRouteError: true, serviceRoutes: routes.catalog };
		// Keep the first paint independent of the public status endpoint. Broadcast the rate once it arrives.
		if (includeBilling && this.currentSession.isLoggedIn) void this.readBillingRate();
		const activeModel = await this.reconcileWithModelConfig();
		const availableGroupsState = this.getAvailableGroupsState();
		const modelsRefreshState = this.getModelsRefreshState();
		const availableProviderIds = this.hasConfirmedAvailableGroups()
			? Array.from(
					new Set(
						Object.keys(this.currentSession.availableGroups ?? {}).map((name) => providerIdForGroupName(name)),
					),
				)
			: undefined;
		return {
			serviceRoute: getApi567RouteStore().route,
			serviceRoutes: getApi567RouteStore().catalog,
			isLoggedIn: this.currentSession.isLoggedIn,
			accountGeneration: this.accountGeneration,
			...this.getAccountAccess(),
			authType: this.currentSession.authType,
			username: this.currentSession.username,
			loginUsername: this.currentSession.loginUsername,
			apiKeyMasked: this.currentSession.apiKey
				? `${this.currentSession.apiKey.slice(0, 7)}...${this.currentSession.apiKey.slice(-4)}`
				: undefined,
			quota: this.currentSession.quota,
			quotaUsd: this.currentSession.quotaUsd,
			billing: this.currentSession.isLoggedIn ? this.currentBilling() : undefined,
			activeGroup: this.currentSession.activeGroup,
			activeModel,
			imageGroup: this.getImageGroup(),
			imageModel: this.getImageModel(),
			groups: this.currentSession.groups,
			availableGroups: this.currentSession.availableGroups,
			lastUpdated: this.currentSession.lastUpdated,
			groupsUpdated: this.currentSession.groupsUpdated,
			availableGroupsState,
			modelsRefreshState,
			confirmedProviderIds: Array.from(this.confirmedModelProviderIds),
			failedProviderIds: Array.from(this.failedModelProviderIds),
			removedProviderIds: Array.from(this.removedModelProviderIds),
			...(availableProviderIds ? { availableProviderIds } : {}),
			modelsCount: this.currentSession.modelsCount,
		};
	}

	public getImageGroup(): string | undefined {
		const available = this.currentSession.availableGroups || {};
		const confirmedAvailable = this.hasConfirmedAvailableGroups();
		if (this.currentSession.imageGroup) {
			if (!confirmedAvailable || isGroupAvailable(available, this.currentSession.imageGroup)) {
				return this.currentSession.imageGroup;
			}
		}
		return undefined;
	}

	public getImageModel(): string | undefined {
		const currentImgGroup = this.getImageGroup();
		if (!currentImgGroup) return undefined;
		const matchedGroup = this.currentSession.groups?.find((g) => g.name === currentImgGroup);
		if (matchedGroup?.imageModels !== undefined) {
			if (matchedGroup.imageModels.length === 0) {
				return undefined;
			}
			if (this.currentSession.imageModel && matchedGroup.imageModels.includes(this.currentSession.imageModel)) {
				return this.currentSession.imageModel;
			}
			if (matchedGroup.imageModels.includes(DEFAULT_IMAGE_MODEL)) {
				return DEFAULT_IMAGE_MODEL;
			}
			return matchedGroup.imageModels[0];
		}
		if (this.currentSession.imageModel) {
			return this.currentSession.imageModel;
		}
		return currentImgGroup ? DEFAULT_IMAGE_MODEL : undefined;
	}

	public async setImageGroup(groupName: string): Promise<{ success: boolean; message?: string }> {
		if (this.preservedEncryptedSession && !this.currentSession.accessToken) {
			return { success: false, message: "凭据暂时无法解密，图像设置未保存；请恢复系统密钥环后重启应用" };
		}
		const generation = this.accountGeneration;
		if (
			!this.currentSession.isLoggedIn ||
			(this.hasConfirmedAvailableGroups() && !isGroupAvailable(this.currentSession.availableGroups ?? {}, groupName))
		)
			return { success: false, message: mainT("api567Model.groupUnavailable") };
		if (!this.currentSession.groups?.some((g) => g.name === groupName)) {
			const result = await this.syncSingleGroup(groupName);
			if (!result.success || generation !== this.accountGeneration)
				return { success: false, message: result.message ?? mainT("api567Model.groupUnavailable") };
		}
		if (this.currentSession.imageGroup !== groupName) this.currentSession.imageModel = undefined;
		this.currentSession.imageGroup = groupName;
		this.saveSession(this.currentSession);
		log.info(`567api image group set to: ${groupName}`);
		return { success: true };
	}

	public async setImageModel(modelName: string): Promise<{ success: boolean; message?: string }> {
		if (this.preservedEncryptedSession && !this.currentSession.accessToken) {
			return { success: false, message: "凭据暂时无法解密，图像设置未保存；请恢复系统密钥环后重启应用" };
		}
		this.currentSession.imageModel = modelName;
		this.saveSession(this.currentSession);
		log.info(`567api image model set to: ${modelName}`);
		return { success: true };
	}

	public getAvailableImageModels(): Array<{
		id: string;
		displayName: string;
		modes: ("text-to-image" | "image-to-image")[];
	}> {
		const result = new Map<
			string,
			{ id: string; displayName: string; modes: ("text-to-image" | "image-to-image")[] }
		>();

		// 1. 如果有配置画图专属分组，优先注入该分组里的所有生图模型
		const currentImgGroup = this.getImageGroup();
		const matchedGroup = this.currentSession.groups?.find((g) => g.name === currentImgGroup);
		if (matchedGroup?.imageModels && matchedGroup.imageModels.length > 0) {
			for (const mId of matchedGroup.imageModels) {
				result.set(mId, {
					id: mId,
					displayName: `${mId} · ${matchedGroup.name}`,
					modes: ["text-to-image", "image-to-image"],
				});
			}
		}

		return Array.from(result.values());
	}

	public async refreshSyncedGroups(): Promise<{ success: boolean }> {
		const result = await this.refreshGroupsAndModelsInBackground({ force: true });
		return { success: result.success };
	}

	public async syncLatestModels(): Promise<Api567ModelSyncResult> {
		const gen = this.accountGeneration;
		const { success: catalogSynced } = await loadApi567ModelCatalog(true);
		if (this.accountGeneration !== gen || !this.currentSession.isLoggedIn || !this.currentSession.groups?.length) {
			return { catalogSynced, groups: "skipped" };
		}
		try {
			// A refresh that started before the manual sync can still hold the previous catalog.
			await this.backgroundRefreshInFlight?.promise.catch(() => undefined);
			if (this.accountGeneration !== gen) return { catalogSynced, groups: "skipped" };
			// The metadata catalog just changed, so the previous group result is stale.
			const { success } = await this.refreshGroupsAndModelsInBackground({ force: true, catalogChanged: true });
			return { catalogSynced, groups: success ? "synced" : "failed" };
		} catch (error) {
			log.warn("Could not update 567 API group models", error);
			return { catalogSynced, groups: "failed" };
		}
	}

	/**
	 * 后台安全刷新可用分组与已接入分组的模型列表（不创建或删除远端 Token，保护手动编辑与其他服务商）。
	 */
	public async refreshGroupsAndModelsInBackground(
		options: { force?: boolean; startup?: boolean; catalogChanged?: boolean } = {},
	): Promise<{ refreshed: boolean; success: boolean }> {
		if (!this.currentSession.isLoggedIn || (this.preservedEncryptedSession && !this.currentSession.accessToken)) {
			return { refreshed: false, success: false };
		}
		const gen = this.accountGeneration;
		if (this.backgroundRefreshInFlight && this.backgroundRefreshInFlight.gen === gen) {
			if (options.force) this.backgroundRefreshInFlight.discover = true;
			return this.backgroundRefreshInFlight.promise;
		}
		if (Date.now() < this.rateLimitedUntil) {
			return { refreshed: false, success: false };
		}
		const now = Date.now();
		const completed = this.currentSession.groupSyncCompletedAt;
		const fresh =
			this.currentSession.groupsOrigin === this.baseServer &&
			typeof completed === "number" &&
			now >= completed &&
			now - completed < AVAILABLE_GROUPS_CACHE_TTL_MS;
		if (!options.force) {
			if (
				this.lastBackgroundRefreshErrorAt &&
				now - this.lastBackgroundRefreshErrorAt < BACKGROUND_REFRESH_ERROR_COOLDOWN_MS
			) {
				return { refreshed: false, success: false };
			}
			if (fresh && !this.lastBackgroundRefreshErrorAt && !this.lastGroupsFetchError) {
				this.initialDiscoveryPending = false;
				return { refreshed: false, success: true };
			}
		} else if (
			!options.catalogChanged &&
			this.lastManualRefreshAt &&
			now >= this.lastManualRefreshAt &&
			now - this.lastManualRefreshAt < MANUAL_REFRESH_DEDUP_MS
		) {
			return { refreshed: false, success: true };
		}
		// The picker and settings can mount before the renderer's startup notification.
		const discover = this.initialDiscoveryPending || options.force === true;
		const pace = createGroupPacer();

		const promise = (async (): Promise<{ refreshed: boolean; success: boolean }> => {
			const initialGroupNames = new Set(this.currentSession.groups?.map((group) => group.name));
			let available: Record<string, { desc: string; ratio: number }> = {};
			let groupsOk = false;
			try {
				available = await this.getAvailableGroups(options.force);
				groupsOk = true;
			} catch (err) {
				if (err instanceof AccountRateLimitError) return { refreshed: false, success: false };
				log.warn("Background refresh failed to fetch available groups:", err);
			}
			if (this.accountGeneration !== gen || !this.currentSession.isLoggedIn) {
				return { refreshed: false, success: false };
			}

			const trustedOrigins = this.getTrustedOrigins();
			const currentGroups = [...(this.currentSession.groups ?? [])];
			const isGroupStillAvailable = (groupName: string): boolean =>
				!initialGroupNames.has(groupName) || !groupsOk || isGroupAvailable(available, groupName);
			const initialDeletedGroupNames = new Set(
				currentGroups.filter((g) => !isGroupStillAvailable(g.name)).map((g) => g.name),
			);
			const initialRemainingGroups = currentGroups.filter((g) => !initialDeletedGroupNames.has(g.name));

			const snapshot = await getDesktopModelSettingsService().getConfig();
			if (this.accountGeneration !== gen || !this.currentSession.isLoggedIn) {
				return { refreshed: false, success: false };
			}

			const refreshedModels = new Map<
				string,
				{ providerId: string; modelDefs: ModelDefinition[]; imageModelIds: string[]; icon: string }
			>();
			let anyModelError = false;
			const failedInRun = new Set<string>();
			for (const g of initialRemainingGroups) {
				const providerId = providerIdForGroupName(g.name);
				const provider = snapshot.providers[providerId];
				if (!provider?.apiKey || !this.matchesGroupProvider(g.name, snapshot)) {
					continue;
				}
				await pace();
				if (gen !== this.accountGeneration || this.rateLimitedUntil > Date.now())
					return { refreshed: false, success: false };
				if (!this.currentSession.groups?.some((group) => group.name === g.name)) continue;
				const rawName = g.name === "默认分组" ? "" : g.name;
				const res = await this.fetchGroupModelsResult(
					rawName,
					provider.apiKey,
					this.currentSession.tokenScopedGroups?.includes(tokenGroup(rawName)),
					options.force === true ||
						provider.api === "openai-completions" ||
						provider.models?.some(
							(model) => model.officeInput || model.gatewayApi || model.api === "openai-completions",
						) ||
						Object.values(provider.modelOverrides ?? {}).some(
							(override) => override.api === "openai-completions",
						),
				);
				if (this.accountGeneration !== gen || !this.currentSession.isLoggedIn) {
					return { refreshed: false, success: false };
				}
				if (this.rateLimitedUntil > Date.now()) return { refreshed: false, success: false };
				if (!res.ok) {
					anyModelError = true;
					failedInRun.add(providerId);
					log.warn(`Background refresh skipped updating models for group ${g.name}: ${res.error}`);
					continue;
				}
				refreshedModels.set(g.name, {
					providerId,
					modelDefs: res.modelDefs,
					imageModelIds: res.imageModelIds,
					icon: res.icon,
				});
			}

			const preMutateGroups = [...(this.currentSession.groups ?? [])];
			const preMutateDeletedNames = new Set(
				preMutateGroups.filter((g) => !isGroupStillAvailable(g.name)).map((g) => g.name),
			);
			const preMutateSurvivingPids = new Set(
				preMutateGroups
					.filter((g) => !preMutateDeletedNames.has(g.name))
					.map((g) => providerIdForGroupName(g.name)),
			);
			const deletedProviderIds = new Set(
				Array.from(preMutateDeletedNames, (name) => providerIdForGroupName(name)).filter(
					(pid) => !preMutateSurvivingPids.has(pid),
				),
			);
			const appliedGroupNames = new Set<string>();
			const appliedDeletedProviderIds = new Set<string>();
			const appliedRefreshedProviderIds = new Set<string>();
			if (deletedProviderIds.size > 0 || refreshedModels.size > 0) {
				await this.mutateModelConfig((config) => {
					if (this.accountGeneration !== gen || !this.currentSession.isLoggedIn) return null;
					appliedGroupNames.clear();
					appliedDeletedProviderIds.clear();
					appliedRefreshedProviderIds.clear();
					let changed = false;
					const latestSessionGroups = this.currentSession.groups ?? [];
					const currentDeletedNames = new Set(
						latestSessionGroups.filter((g) => !isGroupStillAvailable(g.name)).map((g) => g.name),
					);
					const currentSurvivingGroups = latestSessionGroups.filter((g) => !currentDeletedNames.has(g.name));
					const currentSurvivingGroupMap = new Map(currentSurvivingGroups.map((g) => [g.name, g]));
					const currentSurvivingPids = new Set(currentSurvivingGroups.map((g) => providerIdForGroupName(g.name)));
					const currentDeletedPids = new Set(
						Array.from(currentDeletedNames, (name) => providerIdForGroupName(name)).filter(
							(pid) => !currentSurvivingPids.has(pid),
						),
					);
					const actuallyDeletedProviderIds = new Set<string>();
					for (const pid of currentDeletedPids) {
						if (isManaged567Provider(pid, config.providers[pid], trustedOrigins)) {
							delete config.providers[pid];
							actuallyDeletedProviderIds.add(pid);
							appliedDeletedProviderIds.add(pid);
							changed = true;
						}
					}
					const refreshedProviderIds = new Set<string>();
					for (const [groupName, update] of refreshedModels) {
						const groupMeta = currentSurvivingGroupMap.get(groupName);
						if (!groupMeta) continue;
						const existing = config.providers[update.providerId];
						if (
							!existing?.apiKey ||
							existing.apiKey !== snapshot.providers[update.providerId]?.apiKey ||
							!this.matchesGroupProvider(groupName, config)
						) {
							continue;
						}
						refreshedProviderIds.add(update.providerId);
						appliedRefreshedProviderIds.add(update.providerId);
						appliedGroupNames.add(groupName);
						const mergedModels = mergeGroupModelsPreservingManualEdits(update.modelDefs, existing.models);
						// A previous sync can supply an upstream modelId absent from this response.
						const partition = partitionGroupModels(groupName, mergedModels, update.imageModelIds);
						update.modelDefs = partition.modelDefs;
						update.imageModelIds = partition.imageModelIds;
						const meta = available[groupName] ?? this.currentSession.availableGroups?.[groupName];
						const ratio = meta?.ratio !== undefined ? meta.ratio : (groupMeta?.ratio ?? 1);
						const rawName = groupName === "默认分组" ? "" : groupName;
						const displayName = rawName ? `567 · ${rawName} (${ratio}x)` : "567 API";
						config.providers[update.providerId] = {
							...existing,
							baseUrl: existing.baseUrl ?? this.baseV1,
							displayName,
							icon: existing.icon === "agent567" ? update.icon : (existing.icon ?? update.icon),
							headers: {
								...existing.headers,
								"X-567-Group": encodeURIComponent(rawName || "default"),
							},
							modelsSyncedAt: new Date().toISOString(),
							models: update.modelDefs,
						};
						changed = true;
					}

					if (config.defaultModel) {
						const slash = config.defaultModel.indexOf("/");
						const defaultProviderId = slash > 0 ? config.defaultModel.slice(0, slash) : undefined;
						const defaultAffected =
							defaultProviderId !== undefined &&
							(actuallyDeletedProviderIds.has(defaultProviderId) || refreshedProviderIds.has(defaultProviderId));
						if (defaultAffected && !isValidModelKeyInConfig(config, config.defaultModel)) {
							const currentProvider = defaultProviderId ? config.providers[defaultProviderId] : undefined;
							const currentCandidate =
								currentProvider && !currentProvider.disabled && currentProvider.models?.length
									? pickBestModel(currentProvider.models)
									: undefined;
							if (currentCandidate && defaultProviderId) {
								config.defaultModel = `${defaultProviderId}/${currentCandidate.id}`;
							} else {
								delete config.defaultModel;
							}
							changed = true;
						}
					}
					return changed ? config : null;
				});
			}

			if (this.accountGeneration !== gen || !this.currentSession.isLoggedIn) {
				return { refreshed: false, success: false };
			}

			const latestSessionGroups = this.currentSession.groups ?? [];
			const finalDeletedGroupNames = new Set(
				latestSessionGroups.filter((g) => !isGroupStillAvailable(g.name)).map((g) => g.name),
			);
			this.currentSession.groups = latestSessionGroups
				.filter((g) => !finalDeletedGroupNames.has(g.name))
				.map((g) => {
					const meta = groupsOk ? available[g.name] : this.currentSession.availableGroups?.[g.name];
					if (!appliedGroupNames.has(g.name)) {
						return meta ? { ...g, desc: meta.desc, ratio: meta.ratio } : g;
					}
					const update = refreshedModels.get(g.name);
					if (!update) {
						return meta ? { ...g, desc: meta.desc, ratio: meta.ratio } : g;
					}
					const modelIds = update.modelDefs.map((m) => m.id);
					return {
						...g,
						desc: meta?.desc ?? g.desc,
						ratio: meta?.ratio ?? g.ratio,
						modelsCount: modelIds.length,
						models: modelIds,
						imageModels: update.imageModelIds,
					};
				});
			if (groupsOk) {
				if (this.currentSession.activeGroup && finalDeletedGroupNames.has(this.currentSession.activeGroup)) {
					this.currentSession.activeGroup = undefined;
				}
				if (this.currentSession.imageGroup && !isGroupAvailable(available, this.currentSession.imageGroup)) {
					this.currentSession.imageGroup = undefined;
					this.currentSession.imageModel = undefined;
				}
			}
			const matchedImageGroup = this.currentSession.groups.find((g) => g.name === this.getImageGroup());
			if (matchedImageGroup?.imageModels !== undefined) {
				if (matchedImageGroup.imageModels.length === 0) {
					this.currentSession.imageModel = undefined;
				} else if (
					!this.currentSession.imageModel ||
					!matchedImageGroup.imageModels.includes(this.currentSession.imageModel)
				) {
					this.currentSession.imageModel = matchedImageGroup.imageModels.includes(DEFAULT_IMAGE_MODEL)
						? DEFAULT_IMAGE_MODEL
						: matchedImageGroup.imageModels[0];
				}
			}

			await this.reconcileWithModelConfig();
			if (this.accountGeneration !== gen || !this.currentSession.isLoggedIn) {
				return { refreshed: false, success: false };
			}
			if (groupsOk && this.rateLimitedUntil <= Date.now() && this.backgroundRefreshInFlight?.discover) {
				try {
					const imported = await this.importExistingGroupTokens(available, snapshot, gen, pace);
					if (!imported) anyModelError = true;
				} catch (error) {
					anyModelError = true;
					log.warn("Could not discover existing group tokens", {
						limited: error instanceof AccountRateLimitError,
					});
				}
				if (this.accountGeneration !== gen || !this.currentSession.isLoggedIn)
					return { refreshed: false, success: false };
			}
			const ok = groupsOk && !anyModelError && this.rateLimitedUntil <= Date.now();
			if (groupsOk) {
				for (const name of Object.keys(available)) {
					this.removedModelProviderIds.delete(providerIdForGroupName(name));
				}
				for (const pid of appliedDeletedProviderIds) {
					this.removedModelProviderIds.add(pid);
					this.confirmedModelProviderIds.delete(pid);
					this.failedModelProviderIds.delete(pid);
				}
			}
			for (const pid of appliedRefreshedProviderIds) {
				this.confirmedModelProviderIds.add(pid);
				this.failedModelProviderIds.delete(pid);
				this.removedModelProviderIds.delete(pid);
			}
			for (const pid of failedInRun) {
				this.failedModelProviderIds.add(pid);
				this.confirmedModelProviderIds.delete(pid);
			}
			if (ok) {
				this.initialDiscoveryPending = false;
				this.currentSession.groupSyncCompletedAt = Date.now();
				if (options.force && !options.catalogChanged) this.lastManualRefreshAt = Date.now();
				this.lastBackgroundRefreshErrorAt = 0;
			} else {
				delete this.currentSession.groupSyncCompletedAt;
				this.lastManualRefreshAt = 0;
				this.lastBackgroundRefreshErrorAt = Date.now();
			}
			this.saveSession(this.currentSession);
			return { refreshed: true, success: ok };
		})().finally(() => {
			if (this.backgroundRefreshInFlight?.gen === gen) {
				this.backgroundRefreshInFlight = null;
			}
		});

		this.backgroundRefreshInFlight = { gen, discover, promise };
		return promise;
	}

	/**
	 * 发送邮箱验证码
	 */
	public async sendVerificationCode(email: string): Promise<{ success: boolean; message?: string }> {
		const cleanEmail = email.trim();
		if (!cleanEmail) {
			return { success: false, message: "请输入有效的邮箱地址" };
		}
		try {
			log.info("Requesting email verification code");
			const res = await this.accountRequest<{ success: boolean; message?: string }>(
				`${this.baseServer}/api/verification?email=${encodeURIComponent(cleanEmail)}`,
			);
			return {
				success: res.data?.success ?? false,
				message: res.data?.message || (res.data?.success ? "验证码已发送至您的邮箱" : "发送失败，请稍后重试"),
			};
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			log.warn("Failed to send verification code:", err);
			return { success: false, message: msg };
		}
	}

	/**
	 * 用户账号注册，并在注册成功后自动完成登录
	 */
	public async register(params: {
		username: string;
		password: string;
		email: string;
		verification_code: string;
		aff_code?: string;
	}): Promise<{ success: boolean; message?: string }> {
		const username = params.username.trim();
		const password = params.password.trim();
		const email = params.email.trim();
		const verification_code = params.verification_code.trim();
		const aff_code = params.aff_code?.trim() || undefined;

		if (!username || !password || !email || !verification_code) {
			return { success: false, message: "请完整填写用户名、密码、邮箱及验证码" };
		}

		try {
			log.info("Starting 567 API registration");
			const res = await this.accountRequest<{ success: boolean; message?: string }>(
				`${this.baseServer}/api/user/register`,
				{
					method: "POST",
					body: {
						username,
						password,
						email,
						verification_code,
						...(aff_code ? { aff_code } : {}),
					},
				},
			);

			if (!res.data?.success) {
				return {
					success: false,
					message: res.data?.message || "注册失败，请检查填写的信息后重试",
				};
			}

			log.info("Registration succeeded, signing in");
			return await this.loginWithPassword(username, password);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			log.warn("Registration failed with error:", err);
			return { success: false, message: msg };
		}
	}

	/**
	 * 卡密兑换充值 (CDKEY)
	 */
	public async topupWithKey(key: string): Promise<{ success: boolean; message?: string }> {
		const cleanKey = key.trim();
		if (!cleanKey) {
			return { success: false, message: "请输入有效的充值兑换码" };
		}
		if (!this.currentSession.isLoggedIn) {
			return { success: false, message: "请先登录 567 API 账户后再进行充值" };
		}
		try {
			log.info("Redeeming topup key...");
			const res = await this.requestWithAuth<{ success: boolean; message?: string }>(
				`${this.baseServer}/api/user/topup`,
				{
					method: "POST",
					body: { key: cleanKey },
				},
			);
			if (res.data?.success) {
				await this.refreshQuota(true);
				return { success: true, message: res.data?.message || "兑换成功！额度已到账" };
			}
			return { success: false, message: res.data?.message || "兑换失败，请检查卡密是否正确" };
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			log.warn("Topup with key failed:", err);
			return { success: false, message: msg };
		}
	}

	/**
	 * 易支付在线充值创建订单
	 */
	/**
	 * 从收银台页面提取二维码链接或图片 (使用 Node.js 原生 https 避免 Electron fetch 挂起)
	 */
	public async extractQrCode(payUrl: string): Promise<string | undefined> {
		try {
			log.info("Attempting to extract QR code from payUrl in background using https...");
			const page1 = await fetchPageHtml(payUrl);
			log.info(`Page 1 fetched, status: ${page1.status}, len: ${page1.html.length}`);

			const repMatch =
				page1.html.match(/window\.location\.replace\(['"]([^'"]+)['"]\)/i) ||
				page1.html.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]\)/i);
			let targetHtml = page1.html;
			let currentUrl = page1.url;
			if (repMatch?.[1]) {
				const nextUrl = new URL(repMatch[1], currentUrl).href;
				log.info(`Following JS redirect to: ${nextUrl}`);
				const page2 = await fetchPageHtml(nextUrl);
				log.info(`Page 2 fetched, status: ${page2.status}, len: ${page2.html.length}`);
				targetHtml = page2.html;
				currentUrl = page2.url;
			}

			// 1. 匹配 code_url 变量：如 var code_url = 'https://q.lakala.com/r/0000?...'
			const codeUrlMatch = targetHtml.match(/(?:var|let|const)?\s*code_url\s*=\s*['"]([^'"]+)['"]/i);
			if (codeUrlMatch?.[1]) {
				log.info(`Successfully extracted code_url from pay page: ${codeUrlMatch[1].slice(0, 50)}...`);
				return codeUrlMatch[1].trim();
			}

			// 2. 匹配 url_scheme 或 pay_url
			const schemeMatch = targetHtml.match(
				/(?:var|let|const)?\s*(?:url_scheme|pay_url|qrcode_url)\s*=\s*['"]([^'"]+)['"]/i,
			);
			if (schemeMatch?.[1] && !schemeMatch[1].startsWith("javascript:")) {
				log.info("Successfully extracted url_scheme from pay page");
				return schemeMatch[1].trim();
			}

			// 3. 匹配 base64 图片二维码
			const base64Match = targetHtml.match(/src=['"](data:image\/[a-zA-Z]+;base64,[A-Za-z0-9+/=]+)['"]/i);
			if (base64Match?.[1]) {
				log.info("Successfully extracted base64 qr image from pay page");
				return base64Match[1].trim();
			}

			// 4. 匹配二维码 img 标签
			const imgMatch =
				targetHtml.match(/<img[^>]+id=['"]qrcode['"][^>]+src=['"]([^'"]+)['"]/i) ||
				targetHtml.match(/<img[^>]+src=['"]([^\x27"]*qrcode[^\x27"]*)['"]/i);
			if (imgMatch?.[1]) {
				log.info("Successfully extracted img qr url from pay page");
				return new URL(imgMatch[1], currentUrl).href;
			}
		} catch (err) {
			log.warn("Failed to extract qr code from pay url:", err);
		}
		return undefined;
	}

	/**
	 * 易支付在线充值创建订单
	 */
	public async createPayOrder(
		amount: number,
		paymentMethod: "alipay" | "wxpay",
	): Promise<{
		success: boolean;
		payUrl?: string;
		qrCode?: string;
		message?: string;
		errorCode?: "payment_unavailable";
	}> {
		if (amount < 1) {
			return { success: false, message: "充值金额不能少于 1 元" };
		}
		if (!this.currentSession.isLoggedIn) {
			return { success: false, message: "请先登录 567 API 账户后再进行充值" };
		}
		try {
			log.info(`Creating pay order: amount=${amount}, method=${paymentMethod}`);
			const res = await this.requestWithAuth<{
				message?: string;
				url?: string;
				data?: Record<string, string | number>;
			}>(`${this.baseServer}/api/user/pay`, {
				method: "POST",
				body: {
					amount: Math.floor(amount),
					payment_method: paymentMethod,
				},
			});

			if (res.data?.url && res.data?.data) {
				const params = new URLSearchParams();
				for (const [k, v] of Object.entries(res.data.data)) {
					params.set(k, String(v));
				}
				const payUrl = `${res.data.url}?${params.toString()}`;
				const qrCode = await this.extractQrCode(payUrl);
				return { success: true, payUrl, qrCode };
			}
			const message = res.data?.message || "创建支付订单失败，请稍后重试";
			return {
				success: false,
				message,
				...(isPaymentUnavailable(message) ? { errorCode: "payment_unavailable" as const } : {}),
			};
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			log.warn("Create pay order failed:", err);
			return {
				success: false,
				message: msg,
				...(isPaymentUnavailable(msg) ? { errorCode: "payment_unavailable" as const } : {}),
			};
		}
	}

	public getRawSession(): Api567Session {
		return { ...this.currentSession };
	}

	private loadSession(): void {
		this.preservedEncryptedSession = false;
		try {
			const path = this.sessionFile;
			if (existsSync(path)) {
				const content = readFileSync(path, "utf8");
				const raw = JSON.parse(content);
				const encrypted = [raw.accessToken, raw.apiKey, raw.cookie].map(
					(value) => typeof value === "string" && value.startsWith("enc:"),
				);
				if (encrypted.some(Boolean) && !isSecureCredentialStorageAvailable()) {
					// Keep the on-disk session intact while the OS keyring is temporarily
					// unavailable. A later launch can decrypt it without forcing logout.
					this.currentSession = {
						...raw,
						isLoggedIn: false,
						accessToken: undefined,
						apiKey: undefined,
						cookie: undefined,
					};
					this.preservedEncryptedSession = true;
					log.warn("OS credential storage is unavailable; preserving the saved 567 API session");
					return;
				}
				const decrypted = {
					accessToken: decryptSecret(raw.accessToken),
					apiKey: decryptSecret(raw.apiKey),
					cookie: decryptSecret(raw.cookie),
				};
				const decryptionFailed =
					(encrypted[0] && !decrypted.accessToken) ||
					(encrypted[1] && !decrypted.apiKey) ||
					(encrypted[2] && !decrypted.cookie);
				if (decryptionFailed) {
					this.currentSession = {
						...raw,
						isLoggedIn: false,
						accessToken: undefined,
						apiKey: undefined,
						cookie: undefined,
					};
					this.preservedEncryptedSession = true;
					log.warn("Saved 567 API credentials could not be decrypted; preserving the session file for recovery");
					return;
				}
				this.currentSession = {
					...raw,
					...decrypted,
					// Administrative capabilities must come from the current site, never a saved session.
					role: undefined,
					channelRead: false,
					channelOperate: false,
					channelWrite: false,
					auditRead: false,
				};
				if (this.currentSession.isLoggedIn && !this.currentSession.accessToken) {
					const generation = this.accountGeneration;
					void this.ensureValidAccessToken().catch((err) => {
						if (generation !== this.accountGeneration) return;
						if (isExplicitAuthenticationFailure(err)) {
							this.resetAccountRuntimeState();
							this.saveSession({ isLoggedIn: false });
							log.warn("The saved 567 API session was rejected; cleared its local session:", err);
							return;
						}
						// Network and service failures are not proof that credentials were
						// revoked. Keep the saved session so a later online request can retry.
						log.warn("Could not refresh the saved 567 API session; preserving it for retry:", err);
					});
				}
			}
		} catch (err) {
			log.warn("Failed to load 567api session:", err);
			this.currentSession = { isLoggedIn: false };
		}
	}

	private saveSession(session: Api567Session): void {
		this.currentSession = session;
		try {
			const path = this.sessionFile;
			const toSave = {
				...session,
				accessToken: encryptSecret(session.accessToken),
				apiKey: encryptSecret(session.apiKey),
				cookie: encryptSecret(session.cookie),
			};
			const temporaryPath = `${path}.${process.pid}.${Date.now()}.tmp`;
			mkdirSync(dirname(path), { recursive: true });
			try {
				writeFileSync(temporaryPath, JSON.stringify(toSave, null, 2), { encoding: "utf8", mode: 0o600 });
				renameSync(temporaryPath, path);
				this.preservedEncryptedSession = false;
			} catch (error) {
				rmSync(temporaryPath, { force: true });
				throw error;
			}
			void this.broadcastStatus();
		} catch (err) {
			log.error("Failed to save 567api session:", err);
		}
	}

	public async broadcastStatus(): Promise<void> {
		const status = await this.getStatus();
		try {
			for (const win of BrowserWindow.getAllWindows?.() ?? []) {
				if (win.isDestroyed() || isRevokedSessionWindow(win.webContents)) continue;
				if (sessionWindowTargets.get(win.webContents)?.mode === "viewer") {
					win.webContents.send("vetta:567api:status-changed", { isLoggedIn: status.isLoggedIn });
					if (!status.isLoggedIn) {
						revokeSessionWindow(win.webContents);
						win.close();
					}
				} else {
					win.webContents.send("vetta:567api:status-changed", status);
				}
			}
		} catch {
			// Electron BrowserWindow context not available in headless tests
		}
	}

	/**
	 * 与本地 models.json 对齐状态，确保当用户在模型设置里删除服务商/Key后，状态能够立即感知并重置
	 * 返回当前配置中真实生效的主力模型，避免界面仅凭模型顺序推断。
	 */
	public async reconcileWithModelConfig(): Promise<string | undefined> {
		if (!this.currentSession.isLoggedIn) return;
		const generation = this.accountGeneration;
		try {
			const config = await getDesktopModelSettingsService().getConfig();
			if (generation !== this.accountGeneration) return;
			const trustedOrigins = this.getTrustedOrigins();

			const validGroups: Api567GroupInfo[] = [];
			const enabledGroups: Api567GroupInfo[] = [];
			let totalModels = 0;
			let configChanged = false;

			for (const g of this.currentSession.groups ?? []) {
				const providerId = providerIdForGroupName(g.name);
				const provider = config.providers[providerId];
				if (
					provider?.apiKey &&
					Array.isArray(provider.models) &&
					isManaged567Provider(providerId, provider, trustedOrigins)
				) {
					const meta = this.currentSession.availableGroups?.[g.name];
					const expectedRatio = meta?.ratio !== undefined ? meta.ratio : (g.ratio ?? 1);
					const expectedDisplayName = g.name === "默认分组" ? "567 API" : `567 · ${g.name} (${expectedRatio}x)`;
					if (provider.displayName !== expectedDisplayName) {
						configChanged = true;
					}
					if (provider.headers) {
						for (const v of Object.values(provider.headers)) {
							if (typeof v === "string" && containsNonAscii(v)) configChanged = true;
						}
					}
					const { modelDefs, imageModelIds } = partitionGroupModels(g.name, provider.models, g.imageModels);
					const modelIds = modelDefs.map((m) => m.id);
					const groupInfo: Api567GroupInfo = {
						...g,
						ratio: expectedRatio,
						enabled: !provider.disabled,
						modelsCount: modelIds.length,
						models: modelIds,
						imageModels: imageModelIds.length || g.imageModels ? imageModelIds : undefined,
					};
					validGroups.push(groupInfo);
					if (!provider.disabled && modelIds.length) enabledGroups.push(groupInfo);
					totalModels += modelIds.length;
				}
			}
			for (const [pId, p] of Object.entries(config.providers || {})) {
				if (isManaged567Provider(pId, p, trustedOrigins) && p.headers) {
					for (const v of Object.values(p.headers)) {
						if (typeof v === "string" && containsNonAscii(v)) configChanged = true;
					}
				}
			}
			if (configChanged) {
				await this.mutateModelConfig((latest) => {
					if (generation !== this.accountGeneration) return null;
					let changed = false;
					for (const g of validGroups) {
						const pid = providerIdForGroupName(g.name);
						const provider = latest.providers[pid];
						if (!provider || !isManaged567Provider(pid, provider, trustedOrigins)) continue;
						const expectedDisplayName = g.name === "默认分组" ? "567 API" : `567 · ${g.name} (${g.ratio}x)`;
						if (provider.displayName !== expectedDisplayName) {
							provider.displayName = expectedDisplayName;
							changed = true;
						}
					}
					for (const [pId, p] of Object.entries(latest.providers || {})) {
						if (!isManaged567Provider(pId, p, trustedOrigins) || !p.headers) continue;
						for (const [k, v] of Object.entries(p.headers)) {
							if (typeof v === "string" && containsNonAscii(v)) {
								p.headers[k] = encodeURIComponent(v);
								changed = true;
							}
						}
					}
					return changed ? latest : null;
				});
			}

			if (generation !== this.accountGeneration) return;
			this.currentSession.groups = validGroups;
			this.currentSession.modelsCount = totalModels;

			const defaultKey = config.defaultModel ?? "";
			const slash = defaultKey.indexOf("/");
			const defaultProviderId = slash > 0 ? defaultKey.slice(0, slash) : undefined;
			const defaultModelId = slash > 0 ? defaultKey.slice(slash + 1) : undefined;
			const matchedFromDefault = defaultProviderId
				? enabledGroups.find((g) => providerIdForGroupName(g.name) === defaultProviderId)
				: undefined;
			if (matchedFromDefault && defaultModelId && matchedFromDefault.models?.includes(defaultModelId)) {
				this.currentSession.activeGroup = matchedFromDefault.name;
				return defaultModelId;
			}
			if (!enabledGroups.some((g) => g.name === this.currentSession.activeGroup)) {
				this.currentSession.activeGroup = undefined;
			}
			return undefined;
		} catch (err) {
			log.warn("Failed to reconcile 567api with models.json:", err);
		}
	}

	/**
	 * 确保当前具备有效的 accessToken
	 */
	private async ensureValidAccessToken(): Promise<string> {
		if (this.currentSession.accessToken) {
			return this.currentSession.accessToken;
		}

		if (this.currentSession.cookie) {
			log.info("Refreshing access token via session refresh cookie...");
			const generation = this.accountGeneration;
			return this.accessTokenRefresh.run(() => this.refreshAccountSession(generation));
		}

		throw new Error("567 API 会话已过期，请重新登录");
	}

	private async refreshAccessTokenWithCookie(generation: number): Promise<string> {
		this.assertCurrentAccount(generation);
		try {
			const refreshRes = await this.accountRequest<{
				success: boolean;
				message?: string;
				code?: number | string;
				data?: {
					access_token?: string;
					user?: { quota?: number; username?: string; display_name?: string };
				};
			}>(`${this.baseServer}/api/user/auth/refresh`, {
				method: "POST",
				headers: { Cookie: this.currentSession.cookie ?? "", Origin: new URL(this.baseServer).origin },
			});

			this.assertCurrentAccount(generation);
			const rawCookies = refreshRes.headers["set-cookie"];
			let rotatedCookie = false;
			if (rawCookies && refreshRes.status >= 200 && refreshRes.status < 400) {
				const cookieHeader = (Array.isArray(rawCookies) ? rawCookies : [rawCookies])
					.map((cookie) => cookie.split(";")[0]?.trim() ?? "")
					.filter((cookie) => cookie && cookie.slice(cookie.indexOf("=") + 1).length > 0)
					.join("; ");
				if (cookieHeader) {
					this.currentSession.cookie = cookieHeader;
					rotatedCookie = true;
				}
			}

			if (refreshRes.data?.success && refreshRes.data.data?.access_token) {
				this.currentSession.accessToken = refreshRes.data.data.access_token;
				const userData = refreshRes.data.data.user;
				this.applyProfile(userData);
				if (typeof userData?.quota === "number") {
					this.currentSession.quota = userData.quota;
					this.currentSession.quotaUsd = this.quotaDollars(userData.quota);
				}
				if (userData?.display_name || userData?.username) {
					this.currentSession.username = userData.display_name || userData.username;
					this.currentSession.loginUsername = userData.username || this.currentSession.loginUsername;
				}
				this.saveSession(this.currentSession);
				return this.currentSession.accessToken;
			}

			if (rotatedCookie) this.saveSession(this.currentSession);
			const message = typeof refreshRes.data?.message === "string" ? refreshRes.data.message.slice(0, 200) : "";
			log.warn("567api access-token refresh rejected", {
				status: refreshRes.status,
				code: refreshRes.data?.code,
				message,
			});
			const code = Number(refreshRes.data?.code);
			if (isRefreshCookieRejected({ status: refreshRes.status, code, message })) {
				const status = refreshRes.status === 403 || code === 403 ? 403 : 401;
				throw new RefreshCookieRejectedError("567 API refresh cookie was rejected", status);
			}
		} catch (error) {
			if (error instanceof RefreshCookieRejectedError || error instanceof AccountRateLimitError) throw error;
			log.warn("Failed to refresh access token:", error);
		}
		throw new Error("567 API 会话续期失败，请稍后重试");
	}

	private refreshAccountSession(generation: number): Promise<string> {
		return refreshWithAccountRecovery(
			() => this.refreshAccessTokenWithCookie(generation),
			() => {
				try {
					this.assertCurrentAccount(generation);
					return loadAccountCredentials(getDesktopCredentialVault());
				} catch (error) {
					log.warn("Could not read saved 567 API account credentials:", error);
					return undefined;
				}
			},
			(credentials) => this.loginSilentlyWithPassword(credentials.username, credentials.password, generation),
		);
	}

	private async loginSilentlyWithPassword(username: string, password: string, generation: number): Promise<string> {
		this.assertCurrentAccount(generation);
		const baseServer = this.baseServer;
		const body = preparePasswordLogin(
			username,
			password,
			await this.accountRequest(`${baseServer}/api/user/login/encryption-key`, { maxBytes: 32768, timeoutMs: 8000 }),
		);
		this.assertCurrentAccount(generation);
		const loginRes = await this.accountRequest<{
			success: boolean;
			message?: string;
			data?: {
				access_token?: string;
				user?: { quota?: number; username?: string; display_name?: string };
				username?: string;
				display_name?: string;
				quota?: number;
			};
		}>(`${baseServer}/api/user/login`, { method: "POST", body });
		this.assertCurrentAccount(generation);
		if (!loginRes.data?.success) {
			const message = loginRes.data?.message || "567 API 账户自动登录失败，请重新登录";
			if (loginRes.status < 500 && loginRes.status !== 429) throw new AccountLoginRejectedError(message);
			throw new Error(message);
		}
		const cookies = loginRes.headers["set-cookie"] || [];
		const cookie = (Array.isArray(cookies) ? cookies : [cookies])
			.map((value) => value.split(";")[0]?.trim() ?? "")
			.filter((value) => value && value.slice(value.indexOf("=") + 1).length > 0)
			.join("; ");
		const user = loginRes.data.data?.user || loginRes.data.data;
		this.applyProfile(user);
		this.currentSession = {
			...this.currentSession,
			isLoggedIn: true,
			authType: "account",
			username: user?.display_name || user?.username || username,
			loginUsername: user?.username || username,
			accessToken: loginRes.data.data?.access_token,
			cookie: cookie || this.currentSession.cookie,
			quota: user?.quota ?? this.currentSession.quota,
			quotaUsd: user?.quota === undefined ? this.currentSession.quotaUsd : this.quotaDollars(user.quota),
			lastUpdated: new Date().toISOString(),
		};
		this.saveSession(this.currentSession);
		if (!this.currentSession.accessToken) return this.refreshAccessTokenWithCookie(generation);
		log.info("567 API account session restored after refresh-cookie rejection");
		return this.currentSession.accessToken;
	}

	/**
	 * 发送带鉴权的请求，遇到 401 自动刷新重试
	 */
	private async requestWithAuth<T = unknown>(
		urlStr: string,
		options: {
			method?: string;
			headers?: Record<string, string>;
			body?: unknown;
			timeoutMs?: number;
			maxBytes?: number;
			signal?: AbortSignal;
		} = {},
		useGrant = true,
	): Promise<HttpResponse<T>> {
		const generation = this.accountGeneration;
		const grant =
			useGrant && (!options.method || options.method === "GET") ? this.grants.tokenFor(urlStr) : undefined;
		if (grant) {
			const response = await this.accountRequest<T>(urlStr, {
				...options,
				headers: { ...options.headers, Authorization: `Bearer ${grant}` },
			});
			this.assertCurrentAccount(generation);
			if (isAccountResponseRejected(response) || response.status === 403) this.grants.invalidate(grant);
			return response;
		}
		let token = await this.ensureValidAccessToken();
		this.assertCurrentAccount(generation);
		let res = await this.accountRequest<T>(urlStr, {
			...options,
			headers: {
				...options.headers,
				Authorization: `Bearer ${token}`,
			},
		});

		this.assertCurrentAccount(generation);
		if (isAccountResponseRejected(res) && this.currentSession.cookie && this.currentSession.authType === "account") {
			log.warn("Access token expired (HTTP 401), refreshing token and retrying request...");
			try {
				token = await this.accessTokenRefresh.afterUnauthorized(
					token,
					() => this.currentSession.accessToken,
					() => {
						this.currentSession.accessToken = undefined;
					},
					() => this.refreshAccountSession(generation),
				);
				this.assertCurrentAccount(generation);
				res = await this.accountRequest<T>(urlStr, {
					...options,
					headers: {
						...options.headers,
						Authorization: `Bearer ${token}`,
					},
				});
			} catch (refreshErr) {
				this.assertCurrentAccount(generation);
				if (refreshErr instanceof AccountRateLimitError) throw refreshErr;
				log.warn("Failed to refresh token after 401:", refreshErr);
				if (isExplicitAuthenticationFailure(refreshErr) && this.currentSession.isLoggedIn) {
					log.warn("The 567 API explicitly rejected the active session; clearing the local login");
					await this.logout();
				}
			}
		}

		this.assertCurrentAccount(generation);
		return res;
	}

	/**
	 * 获取 567 API 所有的可用分组信息（带 10 分钟本地缓存）
	 */
	public async getAvailableGroups(forceRefresh = false): Promise<Record<string, { desc: string; ratio: number }>> {
		if (
			!forceRefresh &&
			!this.lastGroupsFetchError &&
			this.currentSession.groupsOrigin === this.baseServer &&
			this.currentSession.availableGroups !== undefined &&
			this.currentSession.groupsUpdated
		) {
			const age = Date.now() - new Date(this.currentSession.groupsUpdated).getTime();
			if (Number.isFinite(age) && age >= 0 && age < AVAILABLE_GROUPS_CACHE_TTL_MS) {
				return this.currentSession.availableGroups;
			}
		}

		if (
			!forceRefresh &&
			this.lastGroupsFetchError &&
			Date.now() - this.lastGroupsFetchError.at < BACKGROUND_REFRESH_ERROR_COOLDOWN_MS
		) {
			throw this.lastGroupsFetchError.error;
		}
		const gen = this.accountGeneration;
		if (this.availableGroupsInFlight?.gen === gen) {
			return this.availableGroupsInFlight.promise;
		}

		const promise = (async (): Promise<Record<string, { desc: string; ratio: number }>> => {
			try {
				const res = await this.requestWithAuth<{
					success: boolean;
					message?: string;
					data?: Record<string, { desc?: string; ratio?: number }> | null;
				}>(`${this.baseServer}/api/user/self/groups`);

				if (
					res.status !== 200 ||
					res.data?.success !== true ||
					!res.data.data ||
					typeof res.data.data !== "object" ||
					Array.isArray(res.data.data)
				) {
					throw new Error(res.data?.message || `获取可用分组失败 (HTTP ${res.status})`);
				}

				const result: Record<string, { desc: string; ratio: number }> = Object.create(null);
				for (const [k, v] of Object.entries(res.data.data)) {
					if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid group metadata");
					result[k] = {
						desc: v?.desc ?? "",
						ratio: typeof v?.ratio === "number" ? v.ratio : 1,
					};
				}
				if (this.accountGeneration !== gen) return result;
				this.lastGroupsFetchError = undefined;
				if (this.currentSession.groupsOrigin !== this.baseServer) {
					delete this.currentSession.groupSyncCompletedAt;
				}
				this.currentSession.groupsOrigin = this.baseServer;
				this.currentSession.availableGroups = result;
				this.currentSession.groupsUpdated = new Date().toISOString();
				this.saveSession(this.currentSession);
				return result;
			} catch (err) {
				log.warn("Failed to fetch user groups:", err);
				if (this.accountGeneration === gen) {
					this.lastGroupsFetchError = { at: Date.now(), error: err };
					void this.broadcastStatus();
				}
				throw err;
			}
		})().finally(() => {
			if (this.availableGroupsInFlight?.promise === promise) {
				this.availableGroupsInFlight = null;
			}
		});

		this.availableGroupsInFlight = { gen, force: forceRefresh, promise };
		return promise;
	}

	/**
	 * 使用 567 API 账户系统访问令牌 (PAT) 登录
	 */
	public async loginWithAccessToken(accessToken: string): Promise<{ success: boolean; message?: string }> {
		try {
			const started = this.accountGeneration;
			const token = accessToken.trim();
			if (!token) {
				return { success: false, message: "账户令牌不能为空" };
			}

			log.info("Verifying 567api system access token...");
			const selfRes = await this.accountRequest<{
				success: boolean;
				message?: string;
				data?: {
					id: number;
					username: string;
					display_name?: string;
					quota?: number;
					role?: number;
					user?: {
						id: number;
						username: string;
						display_name?: string;
						quota?: number;
						role?: number;
					};
				};
			}>(`${this.baseServer}/api/user/self`, {
				headers: { Authorization: `Bearer ${token}` },
			});

			if (started !== this.accountGeneration)
				return { success: false, message: mainT("api567Credentials.accountChanged") };
			if (!selfRes.data || !selfRes.data.success || !selfRes.data.data) {
				return {
					success: false,
					message: selfRes.data?.message || `账户访问令牌验证失败 (HTTP ${selfRes.status})`,
				};
			}
			try {
				removeAccountCredentials(getDesktopCredentialVault());
			} catch (error) {
				log.warn("Could not remove saved 567 API account credentials:", error);
			}

			const rawData = selfRes.data.data;
			const userData = rawData.user || rawData;
			const quota = userData.quota ?? 0;
			const quotaUsd = this.quotaDollars(quota);
			const displayName = userData.display_name || userData.username || "567 用户";

			const prevSession = this.currentSession;
			const prevIdentity = getAccountIdentityKey(prevSession);
			const nextIdentity = getAccountIdentityKey({
				isLoggedIn: true,
				authType: "access_token",
				loginUsername: userData?.username,
				username: displayName,
			});
			const switchedAccount = Boolean(
				prevSession.isLoggedIn && prevIdentity && nextIdentity && prevIdentity !== nextIdentity,
			);
			this.resetAccountRuntimeState();
			const generation = this.accountGeneration;
			if (switchedAccount) {
				await this.clearManagedProvidersFromConfig();
				if (generation !== this.accountGeneration)
					return { success: false, message: mainT("api567Credentials.accountChanged") };
			}

			this.currentSession = {
				isLoggedIn: true,
				authType: "access_token",
				...centerAccess(userData),
				username: displayName,
				loginUsername: userData?.username,
				accessToken: token,
				quota,
				quotaUsd,
				lastUpdated: new Date().toISOString(),
				...(!switchedAccount && prevSession.isLoggedIn
					? {
							activeGroup: prevSession.activeGroup,
							imageGroup: prevSession.imageGroup,
							imageModel: prevSession.imageModel,
							groups: prevSession.groups,
							disconnectedGroups: prevSession.disconnectedGroups,
							tokenScopedGroups: prevSession.tokenScopedGroups,
							availableGroups: prevSession.availableGroups,
							groupsUpdated: prevSession.groupsUpdated,
						}
					: {}),
			};
			this.accessTokenRefresh.reset();
			this.finishLogin(generation);
			return { success: true };
		} catch (err) {
			log.error("567api access token login error:", err);
			return { success: false, message: err instanceof Error ? err.message : String(err) };
		}
	}

	/**
	 * 使用 567 API 账户密码登录
	 */
	public async loginWithPassword(username: string, password: string): Promise<{ success: boolean; message?: string }> {
		try {
			if (!username.trim() || !password.trim()) {
				return { success: false, message: "用户名和密码不能为空" };
			}

			const started = this.accountGeneration;
			log.info("Starting 567 API password login");
			const baseServer = this.baseServer;
			const body = preparePasswordLogin(
				username.trim(),
				password.trim(),
				await this.accountRequest(`${baseServer}/api/user/login/encryption-key`, {
					maxBytes: 32768,
					timeoutMs: 8000,
				}),
			);
			if (started !== this.accountGeneration)
				return { success: false, message: mainT("api567Credentials.accountChanged") };
			const loginRes = await this.accountRequest<{
				success: boolean;
				message?: string;
				data?: {
					access_token?: string;
					user?: {
						id: number;
						username: string;
						display_name?: string;
						quota?: number;
						role?: number;
					};
					id?: number;
					username?: string;
					display_name?: string;
					quota?: number;
					role?: number;
				};
			}>(`${baseServer}/api/user/login`, {
				method: "POST",
				body,
			});

			if (started !== this.accountGeneration)
				return { success: false, message: mainT("api567Credentials.accountChanged") };
			if (!loginRes.data || !loginRes.data.success) {
				return { success: false, message: loginRes.data?.message || "用户名或密码错误" };
			}

			const rawCookies = loginRes.headers["set-cookie"] || [];
			const cookieHeader = (Array.isArray(rawCookies) ? rawCookies : [rawCookies])
				.map((c) => c.split(";")[0])
				.join("; ");

			const resData = loginRes.data.data;
			const accessToken = resData?.access_token;
			const userData = resData?.user || resData;
			const quota = userData?.quota ?? 0;
			const quotaUsd = this.quotaDollars(quota);
			const displayName = userData?.display_name || userData?.username || username;

			const prevSession = this.currentSession;
			const prevIdentity = getAccountIdentityKey(prevSession);
			const nextIdentity = getAccountIdentityKey({
				isLoggedIn: true,
				authType: "account",
				loginUsername: userData?.username,
				username: displayName,
			});
			const switchedAccount = Boolean(
				prevSession.isLoggedIn && prevIdentity && nextIdentity && prevIdentity !== nextIdentity,
			);
			this.resetAccountRuntimeState();
			const generation = this.accountGeneration;
			if (switchedAccount) {
				await this.clearManagedProvidersFromConfig();
				if (generation !== this.accountGeneration)
					return { success: false, message: mainT("api567Credentials.accountChanged") };
			}

			this.currentSession = {
				isLoggedIn: true,
				authType: "account",
				...centerAccess(userData),
				username: displayName,
				loginUsername: userData?.username,
				accessToken,
				cookie: cookieHeader,
				quota,
				quotaUsd,
				lastUpdated: new Date().toISOString(),
				...(!switchedAccount && prevSession.isLoggedIn
					? {
							activeGroup: prevSession.activeGroup,
							imageGroup: prevSession.imageGroup,
							imageModel: prevSession.imageModel,
							groups: prevSession.groups,
							disconnectedGroups: prevSession.disconnectedGroups,
							tokenScopedGroups: prevSession.tokenScopedGroups,
							availableGroups: prevSession.availableGroups,
							groupsUpdated: prevSession.groupsUpdated,
						}
					: {}),
			};
			this.accessTokenRefresh.reset();
			try {
				if (
					!saveAccountCredentials(getDesktopCredentialVault(), {
						username: username.trim(),
						password: password.trim(),
					})
				) {
					log.warn("Secure storage unavailable; 567 API password re-login will require manual login");
				}
			} catch (error) {
				log.warn("Could not securely save 567 API account credentials:", error);
			}

			this.finishLogin(generation);
			return { success: true };
		} catch (err) {
			log.error("567api password login error:", err);
			return {
				success: false,
				message:
					err instanceof PasswordLoginEncryptionError
						? mainT("api567.loginEncryptionFailed")
						: err instanceof Error
							? err.message
							: String(err),
			};
		}
	}

	private finishLogin(generation: number): void {
		this.assertCurrentAccount(generation);
		this.saveSession(this.currentSession);
		// The auth gate can open immediately. Its startup request shares this work.
		void this.refreshGroupsAndModelsInBackground({ startup: true }).catch(() => {
			if (generation === this.accountGeneration) log.warn("Group discovery failed after login");
		});
	}

	private assertCurrentAccount(generation: number): void {
		if (generation !== this.accountGeneration || !this.currentSession.isLoggedIn) {
			throw new Error(mainT("api567Credentials.accountChanged"));
		}
	}

	private async readGroupTokens(generation: number): Promise<RawNewApiToken[]> {
		const tokens = new Map<number, RawNewApiToken>();
		// A partial list is never evidence that it is safe to create another token.
		for (let page = 1; page <= 20; page++) {
			this.assertCurrentAccount(generation);
			const response = await this.requestWithAuth(`${this.baseServer}/api/token/?p=${page}&page_size=100&size=100`);
			this.assertCurrentAccount(generation);
			const parsed = response.status === 200 ? parseTokenPage(response.data) : undefined;
			if (!parsed || (parsed.page !== undefined && parsed.page !== page)) break;
			const before = tokens.size;
			for (const token of parsed.items) tokens.set(token.id, token);
			if (parsed.total === undefined || tokens.size >= parsed.total) return [...tokens.values()];
			if (tokens.size === before) break;
		}
		throw new Error(mainT("api567Credentials.listFailed"));
	}

	private async readTokenKey(token: RawNewApiToken, generation: number): Promise<string> {
		this.assertCurrentAccount(generation);
		const existing = fullTokenKey(token.key);
		if (existing) return existing;
		const result = await this.requestWithAuth<{ success?: boolean; data?: { key?: string } | string }>(
			`${this.baseServer}/api/token/${token.id}/key`,
			{ method: "POST", body: {} },
		);
		this.assertCurrentAccount(generation);
		const data = result.data?.data;
		const key = fullTokenKey(typeof data === "string" ? data : data?.key);
		if (result.status !== 200 || result.data?.success !== true || !key)
			throw new Error(mainT("api567Credentials.unmaskFailed"));
		return key;
	}

	private async readBatchKeys(tokens: RawNewApiToken[], generation: number): Promise<Map<number, string> | undefined> {
		const ids = tokens.filter((t) => !fullTokenKey(t.key)).map((t) => t.id);
		if (ids.length < 2) return undefined;
		const keys = new Map<number, string>();
		for (let i = 0; i < ids.length; i += 100) {
			this.assertCurrentAccount(generation);
			const batch = ids.slice(i, i + 100);
			const result = await this.requestWithAuth<{ success?: boolean; data?: { keys?: Record<string, unknown> } }>(
				`${this.baseServer}/api/token/batch/keys`,
				{ method: "POST", body: { ids: batch } },
			);
			this.assertCurrentAccount(generation);
			// Legacy sites share the critical login budget with individual key reads.
			// Keep large imports manual there instead of consuming the budget at startup.
			if (i === 0 && (result.status === 404 || result.status === 405)) return ids.length > 2 ? keys : undefined;
			if (result.status !== 200 || result.data?.success !== true || !result.data.data?.keys)
				throw new Error(mainT("api567Credentials.unmaskFailed"));
			for (const id of batch) {
				const key = fullTokenKey(result.data.data.keys[id]);
				if (key) keys.set(id, key);
			}
		}
		return keys;
	}

	private async importExistingGroupTokens(
		available: NonNullable<Api567Session["availableGroups"]>,
		snapshot: ModelsConfig,
		generation: number,
		pace: () => Promise<void>,
	): Promise<boolean> {
		const candidates = new Map<string, string>();
		const occupied = new Set(this.currentSession.groups?.map((g) => tokenGroup(g.name)));
		for (const name of Object.keys(available)) {
			const target = tokenGroup(name);
			const display = name || "默认分组";
			if (
				occupied.has(target) ||
				this.currentSession.disconnectedGroups?.includes(target) ||
				snapshot.providers[providerIdForGroupName(display)]
			)
				continue;
			if (!candidates.has(target)) candidates.set(target, display);
		}
		if (!candidates.size) return true;
		if (this.keyReadLimits.get(this.baseServer) > Date.now()) return false;
		const tokens = await this.readGroupTokens(generation);
		this.assertCurrentAccount(generation);
		const selected = new Map<string, RawNewApiToken>();
		for (const [target, name] of candidates) {
			const token = selectGroupToken(tokens, target);
			if (token) selected.set(name, token);
		}
		const keys = await this.readBatchKeys([...selected.values()], generation);
		const connections: GroupConnection[] = [];
		let complete = true;
		for (const [name, token] of selected) {
			await pace();
			this.assertCurrentAccount(generation);
			if (this.rateLimitedUntil > Date.now()) return false;
			if (this.currentSession.disconnectedGroups?.includes(tokenGroup(name))) continue;
			const key = keys
				? (fullTokenKey(token.key) ?? keys.get(token.id))
				: await this.readTokenKey(token, generation);
			this.assertCurrentAccount(generation);
			if (!key) {
				complete = false;
				continue;
			}
			const models = await this.fetchGroupModelsResult(name === "默认分组" ? "" : name, key, true);
			this.assertCurrentAccount(generation);
			if (this.rateLimitedUntil > Date.now()) return false;
			if (!models.ok) {
				complete = false;
				continue;
			}
			const meta = available[name] ?? available[""];
			connections.push({ name, key, tokenScoped: true, ratio: meta.ratio, desc: meta.desc, ...models });
		}
		await this.applyGroupConnections(connections, generation, "import");
		return complete;
	}

	public async syncSingleGroup(
		groupName: string,
		groupMeta?: { desc?: string; ratio?: number },
	): Promise<{ success: boolean; groupInfo?: Api567GroupInfo; message?: string }> {
		const gen = this.accountGeneration;
		try {
			const rawName = groupName === "默认分组" ? "" : groupName;
			const name = rawName || "默认分组";
			const credential = await this.resolveOrCreateApiKeyForGroup(rawName);
			this.assertCurrentAccount(gen);
			const models = await this.fetchGroupModelsResult(rawName, credential.key, credential.tokenScoped);
			this.assertCurrentAccount(gen);
			if (!models.ok) return { success: false, message: models.error };
			const meta = this.currentSession.availableGroups?.[name];
			const connection = {
				name,
				...credential,
				...models,
				ratio: groupMeta?.ratio ?? meta?.ratio ?? 1,
				desc: groupMeta?.desc ?? meta?.desc ?? "",
			};
			const [groupInfo] = await this.applyGroupConnections([connection], gen, "manual");
			this.assertCurrentAccount(gen);
			if (!groupInfo) return { success: false, message: mainT("api567Model.groupUnavailable") };
			this.saveSession(this.currentSession);
			return { success: true, groupInfo };
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			log.error("Error syncing group", err);
			return { success: false, message: msg };
		}
	}

	// Publish a batch once. Recheck local removals and manual providers against
	// the serialized config, since fetching a large account can take several seconds.
	private async applyGroupConnections(
		connections: GroupConnection[],
		generation: number,
		source: "import" | "manual",
	): Promise<Api567GroupInfo[]> {
		if (!connections.length) return [];
		const applied: Array<{ info: Api567GroupInfo; credential: GroupCredential }> = [];
		await this.mutateModelConfig((config) => {
			this.assertCurrentAccount(generation);
			applied.length = 0;
			for (const connection of connections) {
				const { name, ratio, desc, key, icon, modelDefs, imageModelIds } = connection;
				const rawName = name === "默认分组" ? "" : name;
				const providerId = providerIdForGroupName(name);
				const existing = config.providers[providerId];
				if (source === "import" && (existing || this.currentSession.disconnectedGroups?.includes(tokenGroup(name))))
					continue;
				if (existing && !this.matchesGroupProvider(name, config)) continue;
				if (connection.fromConfig && (!this.isConnectedGroup(name) || existing?.apiKey !== key)) continue;
				const merged = mergeGroupModelsPreservingManualEdits(modelDefs, existing?.models);
				const { modelDefs: models, imageModelIds: imageModels } = partitionGroupModels(name, merged, imageModelIds);
				config.providers[providerId] = {
					...(existing?.disabled === undefined ? {} : { disabled: existing.disabled }),
					...(existing?.authHeader === undefined ? {} : { authHeader: existing.authHeader }),
					modelOverrides: existing?.modelOverrides,
					baseUrl: this.baseV1,
					apiKey: key,
					displayName: rawName ? `567 · ${rawName} (${ratio}x)` : "567 API",
					api: existing?.api ?? DEFAULT_CHAT_INFERENCE_API,
					managedChatProtocolVersion: 1,
					icon,
					headers: { "X-567-Group": encodeURIComponent(rawName || "default") },
					modelsSyncedAt: new Date().toISOString(),
					models,
				};
				const prefix = `${providerId}/`;
				const previous = config.defaultModel?.startsWith(prefix)
					? config.defaultModel.slice(prefix.length)
					: undefined;
				if (previous !== undefined && !models.some((model) => model.id === previous)) {
					const best = pickBestModel(models);
					if (best) config.defaultModel = `${providerId}/${best.id}`;
					else delete config.defaultModel;
				}
				applied.push({
					credential: connection,
					info: {
						name,
						desc,
						ratio,
						enabled: !existing?.disabled,
						modelsCount: models.length,
						models: models.map((model) => model.id),
						imageModels,
					},
				});
			}
			return applied.length ? config : null;
		});
		this.assertCurrentAccount(generation);
		if (!applied.length) return [];
		const session = this.currentSession;
		const groups = new Map(session.groups?.map((group) => [group.name, group]));
		const scoped = new Set(session.tokenScopedGroups);
		for (const { info, credential } of applied) {
			const target = tokenGroup(info.name);
			if (source === "manual")
				session.disconnectedGroups = session.disconnectedGroups?.filter((group) => group !== target);
			if (credential.tokenScoped) scoped.add(target);
			else scoped.delete(target);
			groups.set(info.name, info);
			if (!session.apiKey) session.apiKey = credential.key;
			const providerId = providerIdForGroupName(info.name);
			this.confirmedModelProviderIds.add(providerId);
			this.failedModelProviderIds.delete(providerId);
			this.removedModelProviderIds.delete(providerId);
		}
		session.tokenScopedGroups = [...scoped];
		session.groups = [...groups.values()];
		session.modelsCount = session.groups.reduce((sum, g) => sum + (g.modelsCount ?? 0), 0);
		return applied.map(({ info }) => info);
	}

	/**
	 * 分组令牌可能由多个客户端共用，移除仅断开本机接入。
	 */
	public async removeGroup(groupName: string): Promise<{ success: boolean; message?: string }> {
		try {
			const rawGroupName = groupName === "默认分组" ? "" : groupName;
			const displayGroupName = rawGroupName || "默认分组";
			const providerId = providerIdForGroupName(rawGroupName);
			const trustedOrigins = this.getTrustedOrigins();

			const generation = this.accountGeneration;
			let removedKey: string | undefined;
			await this.mutateModelConfig((config) => {
				if (generation !== this.accountGeneration) return null;
				if (
					config.providers[providerId] &&
					isManaged567Provider(providerId, config.providers[providerId], trustedOrigins)
				) {
					removedKey = config.providers[providerId]?.apiKey;
					delete config.providers[providerId];
					if (config.defaultModel?.startsWith(`${providerId}/`)) {
						delete config.defaultModel;
					}
					return config;
				}
				return null;
			});

			this.assertCurrentAccount(generation);
			const target = tokenGroup(groupName);
			this.currentSession.disconnectedGroups = [
				...new Set([...(this.currentSession.disconnectedGroups ?? []), target]),
			];
			this.currentSession.tokenScopedGroups = this.currentSession.tokenScopedGroups?.filter(
				(group) => group !== target,
			);
			if (this.currentSession.apiKey === removedKey) this.currentSession.apiKey = undefined;
			this.currentSession.groups = (this.currentSession.groups ?? []).filter(
				(g) => g.name !== groupName && g.name !== displayGroupName,
			);
			if (this.currentSession.activeGroup === groupName || this.currentSession.activeGroup === displayGroupName) {
				this.currentSession.activeGroup = undefined;
			}
			if (this.currentSession.imageGroup === displayGroupName) {
				this.currentSession.imageGroup = undefined;
				this.currentSession.imageModel = undefined;
			}
			this.currentSession.modelsCount = this.currentSession.groups.reduce((sum, g) => sum + (g.modelsCount ?? 0), 0);
			this.confirmedModelProviderIds.delete(providerId);
			this.failedModelProviderIds.delete(providerId);
			this.removedModelProviderIds.delete(providerId);

			this.saveSession(this.currentSession);
			return { success: true };
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return { success: false, message: msg };
		}
	}

	/**
	 * 设置主力分组及可选模型。仅切组时允许补接入；明确选模型时必须匹配现有模型，避免失败操作改变默认配置。
	 */
	public async setActiveGroup(groupName: string, modelName?: string): Promise<{ success: boolean; message?: string }> {
		if (isImageOnlyGroup(groupName)) return { success: false, message: mainT("api567Model.unavailable") };
		const generation = this.accountGeneration;
		if (
			!this.currentSession.isLoggedIn ||
			(this.hasConfirmedAvailableGroups() && !isGroupAvailable(this.currentSession.availableGroups ?? {}, groupName))
		)
			return { success: false, message: mainT("api567Model.groupUnavailable") };
		const providerId = providerIdForGroupName(groupName);
		try {
			const service = getDesktopModelSettingsService();
			const initialConfig = await service.getConfig();
			if (generation !== this.accountGeneration)
				return { success: false, message: mainT("api567Model.groupUnavailable") };
			const provider = initialConfig.providers[providerId];

			// 若本地未配置该 provider 或无有效密钥/模型，先执行自动接入创建 Key 与模型
			if (!provider || !provider.apiKey || !provider.models || provider.models.length === 0) {
				if (modelName !== undefined) return { success: false, message: mainT("api567Model.unavailable") };
				log.info(`Provider ${providerId} not found in models.json, re-syncing group "${groupName}"...`);
				const syncRes = await this.syncSingleGroup(groupName);
				if (!syncRes.success) {
					return { success: false, message: syncRes.message || `未能为分组 [${groupName}] 创建 Key 与接入模型` };
				}
			}

			let selectedFound = false;
			await this.mutateModelConfig((config) => {
				if (generation !== this.accountGeneration) return null;
				const latestProvider = config.providers[providerId];
				if (!latestProvider || latestProvider.disabled) return null;
				const selected = modelName
					? latestProvider.models?.find((model) => model.id === modelName && supportsConversation(model.id, model))
					: pickBestModel(latestProvider?.models ?? []);
				if (!selected) return null;
				selectedFound = true;
				config.defaultModel = `${providerId}/${selected.id}`;
				return config;
			});
			if (!selectedFound || generation !== this.accountGeneration) {
				return { success: false, message: mainT("api567Model.unavailable") };
			}

			this.currentSession.activeGroup = groupName;
			this.saveSession(this.currentSession);
			return { success: true };
		} catch (err) {
			return { success: false, message: err instanceof Error ? err.message : String(err) };
		}
	}

	private async fetchGroupModelsResult(
		groupName: string,
		apiKey: string,
		tokenScoped = false,
		checkGatewayDeclarations = true,
	): Promise<
		{ ok: true; modelDefs: ModelDefinition[]; imageModelIds: string[]; icon: string } | { ok: false; error: string }
	> {
		const generation = this.accountGeneration;
		let models: ModelDefinition[] = [];
		let userModelsSucceeded = false;
		let v1ModelsSucceeded = false;
		let lastError = "Failed to fetch group models";

		if (groupName && !tokenScoped) {
			try {
				const res = await this.requestWithAuth<{ success: boolean; data?: unknown }>(
					`${this.baseServer}/api/user/models?group=${encodeURIComponent(groupName)}`,
				);
				if (res.status === 200 && res.data?.success === true && Array.isArray(res.data.data)) {
					const parsed = parseModelList(res.data.data);
					if (parsed.length !== res.data.data.length) throw new Error("Invalid group model list");
					models = parsed;
					userModelsSucceeded = true;
				} else {
					lastError = `Group models endpoint returned HTTP ${res.status}`;
				}
			} catch (error) {
				lastError = error instanceof Error ? error.message : String(error);
				if (error instanceof AccountRateLimitError || generation !== this.accountGeneration)
					return { ok: false, error: lastError };
				log.warn("Could not fetch group model metadata", error);
			}
		}
		const { catalog } = await loadApi567ModelCatalog();
		if (!this.currentSession.isLoggedIn || this.accountGeneration !== generation) {
			return { ok: false, error: "Account changed while loading group models" };
		}
		if (
			!userModelsSucceeded ||
			models.some((model) => {
				const local = enrichApi567Model(model, catalog);
				return (
					(checkGatewayDeclarations && (model.officeInput === undefined || model.gatewayApi === undefined)) ||
					!local.contextWindow ||
					!local.maxTokens ||
					!local.input ||
					!local.output ||
					(local.reasoning !== false && !local.reasoningLevels?.length)
				);
			})
		) {
			try {
				const res = await this.accountRequest<{ data?: unknown }>(`${this.baseV1}/models`, {
					timeoutMs: userModelsSucceeded ? 5000 : undefined,
					headers: {
						Authorization: `Bearer ${apiKey}`,
						"X-567-Group": encodeURIComponent(groupName || "default"),
					},
				});
				if (res.status === 200 && res.data && typeof res.data === "object" && Array.isArray(res.data.data)) {
					const listed = parseModelList(res.data.data);
					if (listed.length !== res.data.data.length) throw new Error("Invalid compatible model list");
					v1ModelsSucceeded = true;
					if (!userModelsSucceeded) models = listed;
					else {
						const metadata = new Map(listed.map((model) => [model.id, model]));
						models = models.map((model) => combineListedModel(model, metadata.get(model.id)));
					}
				} else if (res.status === 401) {
					return { ok: false, error: mainT("api567Credentials.groupKeyRejected") };
				} else {
					lastError = `Models endpoint returned HTTP ${res.status}`;
				}
			} catch (error) {
				lastError = error instanceof Error ? error.message : String(error);
				if (error instanceof AccountRateLimitError) return { ok: false, error: lastError };
				log.warn("Could not fetch compatible model metadata", error);
			}
		}
		if (!userModelsSucceeded && !v1ModelsSucceeded) {
			return { ok: false, error: lastError };
		}
		const enriched = models.map((model) => enrichApi567Model(model, catalog));
		const groupIcon = getProviderIconForGroup(groupName);
		return {
			ok: true,
			...partitionGroupModels(groupName, enriched),
			icon: groupIcon === "agent567" ? (api567CatalogGroupIcon(catalog, enriched) ?? groupIcon) : groupIcon,
		};
	}

	/**
	 * 对外暴露获取或创建专属 API Key (sk-...)
	 */
	public async getApiKey(groupName?: string): Promise<string> {
		return (await this.resolveOrCreateApiKeyForGroup(groupName === "默认分组" ? "" : groupName)).key;
	}

	private async resolveOrCreateApiKeyForGroup(groupName = ""): Promise<GroupCredential> {
		const target = tokenGroup(groupName);
		const pending = this.pendingGroupKeys.get(target);
		if (pending) return pending;
		const promise = this.resolveGroupCredential(groupName, this.accountGeneration);
		this.pendingGroupKeys.set(target, promise);
		try {
			return await promise;
		} finally {
			if (this.pendingGroupKeys.get(target) === promise) this.pendingGroupKeys.delete(target);
		}
	}

	private isConnectedGroup(name: string): boolean {
		return (
			!!this.currentSession.groups?.some((group) => group.name === name) &&
			!this.currentSession.disconnectedGroups?.includes(tokenGroup(name))
		);
	}

	private matchesGroupProvider(name: string, config: ModelsConfig): boolean {
		const id = providerIdForGroupName(name);
		const provider = config.providers[id];
		if (!isManaged567Provider(id, provider, this.getTrustedOrigins())) return false;
		// Two names can have the same legacy provider slug. Never borrow the other group's key.
		const header = provider.headers?.["X-567-Group"];
		if (header !== undefined) return header === encodeURIComponent(tokenGroup(name));
		return !this.currentSession.groups?.some(
			(group) => group.name !== name && providerIdForGroupName(group.name) === id,
		);
	}

	private async resolveGroupCredential(groupName: string, generation: number): Promise<GroupCredential> {
		const name = groupName || "默认分组";
		this.assertCurrentAccount(generation);
		if (this.isConnectedGroup(name)) {
			const config = await getDesktopModelSettingsService().getConfig();
			this.assertCurrentAccount(generation);
			const provider = config.providers[providerIdForGroupName(name)];
			if (!this.isConnectedGroup(name) || (provider && !this.matchesGroupProvider(name, config))) {
				throw new Error(mainT("api567Model.groupUnavailable"));
			}
			if (provider?.apiKey) {
				return {
					key: provider.apiKey,
					tokenScoped: this.currentSession.tokenScopedGroups?.includes(tokenGroup(name)) ?? false,
					fromConfig: true,
				};
			}
		}
		const until = this.keyReadLimits.get(this.baseServer);
		if (until > Date.now()) throw new AccountRateLimitError(until);
		const targetName = tokenName(groupName);
		const existing = await this.readGroupTokens(generation);
		this.assertCurrentAccount(generation);
		const matched = selectGroupToken(existing, groupName);
		if (matched)
			return {
				key: await this.readTokenKey(matched, generation),
				tokenScoped: matched.name !== targetName || !!matched.model_limits_enabled || !!matched.allow_ips?.trim(),
			};
		if (existing.length >= 10) throw new Error(mainT("api567Credentials.limitReached"));

		const created = await this.requestWithAuth<{ success?: boolean; message?: string }>(
			`${this.baseServer}/api/token/`,
			{
				method: "POST",
				body: {
					name: targetName,
					group: groupName || undefined,
					remain_quota: 0,
					expired_time: -1,
					unlimited_quota: true,
				},
			},
		);
		if (created.status !== 200 || !created.data?.success) {
			throw new Error(created.data?.message || mainT("api567Credentials.createFailed"));
		}
		const reloaded = await this.readGroupTokens(generation);
		const own = selectGroupToken(
			reloaded.filter((t) => t.name === targetName),
			groupName,
		);
		if (!own) throw new Error(mainT("api567Credentials.createFailed"));
		return { key: await this.readTokenKey(own, generation), tokenScoped: false };
	}

	public async getUsageGroupNames(): Promise<Map<string, string | undefined>> {
		const generation = this.accountGeneration;
		const { providers } = await getDesktopModelSettingsService().getConfig();
		const result = new Map<string, string | undefined>();
		if (generation !== this.accountGeneration) return result;
		const origins = this.getTrustedOrigins();
		for (const name of new Set([
			...(this.currentSession.groups ?? []).map((group) => group.name),
			...Object.keys(this.currentSession.availableGroups ?? {}),
		])) {
			const id = providerIdForGroupName(name);
			if (!isManaged567Provider(id, providers[id], origins)) continue;
			const label = name || "默认分组";
			result.set(id, result.has(id) && result.get(id) !== label ? undefined : label);
		}
		return result;
	}

	public async readSiteUsage(input: unknown): Promise<Api567SiteUsage> {
		if (!this.currentSession.isLoggedIn) return { status: "signed-out" };
		const { params, query } = siteUsageQuery(input);
		const generation = this.accountGeneration;
		const server = this.baseServer;
		const key = params.toString();
		const previous = this.siteUsageRequests.get(key);
		if (previous) return previous;
		if (this.siteUsageRequests.size >= 3) return { status: "unavailable" };
		const operation = (async (): Promise<Api567SiteUsage> => {
			try {
				const response = await this.requestWithAuth(`${server}/api/log/self?${params}`, {
					maxBytes: 1024 * 1024,
					signal: AbortSignal.timeout(10000),
				});
				if (generation !== this.accountGeneration || server !== this.baseServer) return { status: "signed-out" };
				if (response.status === 401 || response.status === 403) return { status: "restricted" };
				if (response.status !== 200) return { status: "unavailable" };
				const page = siteUsagePage(response.data, query);
				if (page.status !== "ready") return page;
				const billing = await this.readBillingRate();
				if (generation !== this.accountGeneration || server !== this.baseServer) return { status: "signed-out" };
				return { ...page, billing };
			} catch (error) {
				if (generation !== this.accountGeneration) return { status: "signed-out" };
				if (error instanceof AccountRateLimitError) return { status: "limited", retryAt: this.rateLimitedUntil };
				return { status: "unavailable" };
			}
		})();
		this.siteUsageRequests.set(key, operation);
		try {
			return await operation;
		} finally {
			if (this.siteUsageRequests.get(key) === operation) this.siteUsageRequests.delete(key);
		}
	}

	private currentBilling(): BillingRate | undefined {
		if (this.billingRate) return this.billingRate.value;
		const server = this.baseServer;
		return server === API567_ROUTES.mainland || server === API567_ROUTES.germany ? OFFICIAL_BILLING : undefined;
	}

	private quotaDollars(quota: number) {
		return Number((quota / (this.billingRate?.value?.perUsd ?? DEFAULT_QUOTA_PER_USD)).toFixed(2));
	}

	private async readBillingRate(refresh = true) {
		const server = this.baseServer;
		if (
			refresh &&
			this.rateLimitedUntil <= Date.now() &&
			(!this.billingRate || this.billingRate.until <= Date.now())
		) {
			const rate: NonNullable<typeof this.billingRate> = {
				value: this.currentBilling(),
				until: Date.now() + 5 * 60_000,
			};
			this.billingRate = rate;
			rate.pending = this.requestWithCooldown<{ success?: boolean; data?: Record<string, unknown> }>(
				`${server}/api/status`,
				{
					signal: AbortSignal.timeout(5000),
					maxBytes: 128 * 1024,
				},
			)
				.then((response) => {
					if (response.status === 429 || response.headers["retry-after"]) {
						rate.until = Math.max(rate.until, retryAfter(response.headers["retry-after"], Date.now()));
						if (response.status === 429) rate.limitedUntil = rate.until;
					}
					if (response.status === 200 && response.data?.success === true && response.data.data) {
						const billing = billingFromStatus(response.data.data);
						const previous = rate.value;
						if (billing) rate.until = Date.now() + 15 * 60_000;
						rate.value = billing;
						if (
							this.billingRate === rate &&
							(billing?.perUsd !== previous?.perUsd ||
								billing?.symbol !== previous?.symbol ||
								billing?.exchange !== previous?.exchange)
						) {
							if (this.currentSession.quota !== undefined) {
								this.currentSession.quotaUsd = this.quotaDollars(this.currentSession.quota);
							}
							void this.broadcastStatus();
						}
					}
					return rate.value;
				})
				.catch(() => rate.value);
		}
		return this.billingRate?.pending ?? this.currentBilling();
	}
	public async readBilledUsage(year?: number): Promise<Api567BilledSnapshot> {
		if (!this.currentSession.isLoggedIn) return { status: "signed-out" };
		const reader = this.billedUsage;
		const server = this.baseServer;
		const bill = await reader.read(
			async (from, to) => {
				const query = new URLSearchParams({ type: "2", start_timestamp: String(from), end_timestamp: String(to) });
				const url = `${server}/api/log/self/stat?${query}`;
				const grant = this.grants.tokenFor(url);
				const token = grant ?? (await this.ensureValidAccessToken());
				if (reader !== this.billedUsage || server !== this.baseServer) throw new Error("Account changed");
				const response = await this.requestWithCooldown<{ success?: boolean; data?: { quota?: number } }>(url, {
					headers: { Authorization: `Bearer ${token}` },
					signal: AbortSignal.timeout(8000),
					maxBytes: 32768,
				});
				if (
					grant &&
					reader === this.billedUsage &&
					(isAccountResponseRejected(response) || response.status === 403)
				)
					this.grants.invalidate(grant);
				return response;
			},
			Math.max(this.rateLimitedUntil, this.billingRate?.limitedUntil ?? 0),
			year,
		);
		if (reader !== this.billedUsage || server !== this.baseServer) return { status: "unavailable" };
		if (bill.quota == null) return bill;
		const billing = await this.readBillingRate(bill.status === "ready");

		if (reader !== this.billedUsage || server !== this.baseServer) return { status: "unavailable" };
		return {
			...bill,
			retryAt: Math.max(bill.retryAt ?? 0, this.billingRate?.limitedUntil ?? 0),
			billing,
			usd: billing ? bill.quota / billing.perUsd : undefined,
		};
	}

	public async refreshQuota(force = false): Promise<{ success: boolean; quota?: number; quotaUsd?: number }> {
		if (!this.currentSession.isLoggedIn) {
			return { success: false };
		}

		if (this.refreshQuotaPromise) {
			return this.refreshQuotaPromise;
		}

		if (Date.now() < this.rateLimitedUntil) {
			return this.currentSession.quota === undefined
				? { success: false }
				: { success: true, quota: this.currentSession.quota, quotaUsd: this.currentSession.quotaUsd };
		}
		if (!force) {
			if (this.currentSession.quota !== undefined && this.currentSession.lastUpdated) {
				const age = Date.now() - new Date(this.currentSession.lastUpdated).getTime();
				if (age < 3 * 60 * 1000) {
					return {
						success: true,
						quota: this.currentSession.quota,
						quotaUsd: this.currentSession.quotaUsd,
					};
				}
			}
		}

		const generation = this.accountGeneration;
		const execute = async (): Promise<{ success: boolean; quota?: number; quotaUsd?: number }> => {
			try {
				const res = await this.requestWithAuth<{
					success: boolean;
					data?: {
						quota?: number;
						username?: string;
						user?: { quota?: number; username?: string };
					};
				}>(`${this.baseServer}/api/user/self`);
				if (generation !== this.accountGeneration) return { success: false };
				if (res.data?.success && res.data.data) {
					const userData = res.data.data.user || res.data.data;
					this.applyProfile(userData);
					if (typeof userData.quota === "number") {
						const quota = userData.quota;
						const quotaUsd = this.quotaDollars(quota);
						this.saveSession({
							...this.currentSession,
							loginUsername: userData.username || this.currentSession.loginUsername,
							quota,
							quotaUsd,
							lastUpdated: new Date().toISOString(),
						});
						return { success: true, quota, quotaUsd };
					}
				}
			} catch (err) {
				log.warn("Failed to refresh 567api quota:", err);
			}
			return { success: false };
		};

		this.refreshQuotaPromise = execute().finally(() => {
			if (generation === this.accountGeneration) this.refreshQuotaPromise = null;
		});

		return this.refreshQuotaPromise;
	}

	/**
	 * 退出登录
	 */
	public async logout(): Promise<void> {
		this.resetAccountRuntimeState();
		try {
			removeAccountCredentials(getDesktopCredentialVault());
		} catch (error) {
			log.warn("Could not remove saved 567 API account credentials:", error);
		}
		this.saveSession({ isLoggedIn: false });

		try {
			await this.clearManagedProvidersFromConfig();
		} catch (err) {
			log.warn("Failed to clear 567api providers from models.json:", err);
		}

		log.info("567api logged out");
	}
}
