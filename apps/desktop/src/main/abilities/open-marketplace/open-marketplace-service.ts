import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { atomicWriteJSON } from "@567agent/toolkit/atomic-write";
import AdmZip from "adm-zip";
import type {
	GitHubMarketplaceOrigin,
	OpenMarketplaceAbility,
	OpenMarketplaceDetail,
	OpenMarketplaceDiscoverySearch,
	OpenMarketplaceMcpConnection,
	OpenMarketplaceMcpRuntimeProgress,
	OpenMarketplacePreparedMcp,
	OpenMarketplaceSnapshot,
} from "../../../preload/api-types/abilities.js";
import type { McpDiscoveryQuery, McpDiscoveryReference } from "../../../shared/mcp-discovery.js";
import type { AgentPresetPackage } from "../../agent-teams/plugin-agent-presets.js";
import { getApplicationCacheService } from "../../cache/application-cache-service.js";
import { getAppLogger } from "../../logger.js";
import { PLUGIN_API_VERSION } from "../../plugins/plugin-api-version.js";
import { readExpertPresetPackage } from "./expert-preset-package.js";
import { loadMarketplaceCatalog } from "./marketplace-catalog.js";
import { isAppVersionCompatible, isValidAppVersion } from "./marketplace-compatibility.js";
import { selectMarketplacePluginReleases } from "./marketplace-plugin-releases.js";
import { type MarketplaceManifest, parseMarketplaceManifest } from "./marketplace-schema.js";
import { type McpDiscoveryAbility, parseMcpDiscoveryShard } from "./mcp-discovery-catalog.js";
import { McpDiscoveryCatalogFeed } from "./mcp-discovery-catalog-feed.js";
import type { DiscoverySearchResult } from "./mcp-discovery-v2-feed.js";

import {
	DEFAULT_MARKETPLACE_SOURCE_ID,
	isExpertPresetRepository,
	LEGACY_MARKETPLACE_SOURCE_ID,
	OFFICIAL_MARKETPLACE_REPOSITORY,
} from "./official-marketplace-source.js";

const STATE_SCHEMA_VERSION = 1;
const DEFAULT_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const SNAPSHOT_GRACE_PERIOD_MS = 24 * 60 * 60 * 1000;
const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 10_000;
const DOWNLOAD_TIMEOUT_MS = 15_000;
/**
 * 归档下载按「停顿」判超时，而不是按总时长。
 *
 * codeload 是现打包现传的，官方市场的 zip 已经 7 MB 左右，正常网络下也要 20 秒上下——
 * 早先那个覆盖整个 body 的 15 秒总超时，在完全健康的链路上同样会把下载掐断。
 * 只要字节还在进来就继续等，真正断流才放弃。
 */
const ARCHIVE_HEADER_TIMEOUT_MS = 20_000;
const ARCHIVE_STALL_TIMEOUT_MS = 30_000;
const ARCHIVE_TOTAL_TIMEOUT_MS = 180_000;
const ARCHIVE_ATTEMPTS = 2;
const ARCHIVE_RETRY_DELAY_MS = 1_000;
const log = getAppLogger("open-marketplace");

type MarketplaceSyncError = NonNullable<OpenMarketplaceSnapshot["error"]>;

class MarketplaceRequestError extends Error {
	constructor(
		readonly code: MarketplaceSyncError,
		message: string,
		/** 仅 `app-outdated`：清单要求的最低桌面端版本，用于告诉用户该升到哪。 */
		readonly requiredAppVersion?: string,
	) {
		super(message);
	}
}

/** 内容本身不可接受：重试同一个归档不会有不同结果。 */
class MarketplaceContentError extends Error {}

/** 携带 If-None-Match 时收到 304：归档未变，可复用已验证的旧快照。 */
class MarketplaceNotModifiedError extends Error {}

interface DownloadedArchive {
	readonly buffer: Buffer;
	/** 归档响应的 ETag；服务端不提供时为 undefined，后续同步退回全量下载。 */
	readonly etag?: string;
}

function requestError(status: number, operation: string): MarketplaceRequestError {
	const code: MarketplaceSyncError =
		status === 401
			? "auth-required"
			: status === 403
				? "forbidden"
				: status === 404
					? "not-found"
					: status === 429
						? "rate-limited"
						: "sync-failed";
	return new MarketplaceRequestError(code, `${operation} failed: ${status}`);
}

function syncError(error: unknown): MarketplaceSyncError {
	return error instanceof MarketplaceRequestError ? error.code : "sync-failed";
}

function requiredAppVersion(error: unknown): string | undefined {
	return error instanceof MarketplaceRequestError ? error.requiredAppVersion : undefined;
}

function sanitizeEtag(value: string | null | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed && trimmed.length <= 256 && !trimmed.includes("\0") ? trimmed : undefined;
}

type FetchArchive = (url: string, init?: RequestInit) => Promise<Response>;
export interface ArchiveDownloadTimings {
	headerTimeoutMs?: number;
	stallTimeoutMs?: number;
	totalTimeoutMs?: number;
	attempts?: number;
	retryDelayMs?: number;
}
type InstallAbility = (
	snapshotRoot: string,
	ability: MarketplaceManifest["abilities"][number],
	origin: GitHubMarketplaceOrigin,
	accessToken?: string,
) => Promise<void>;
type PrepareMcpAbility = (
	snapshotRoot: string,
	ability: Extract<MarketplaceManifest["abilities"][number], { type: "mcp" }>,
	sourceId: string,
	onProgress?: (progress: OpenMarketplaceMcpRuntimeProgress) => void,
) => Promise<OpenMarketplaceMcpConnection>;
/** 返回 undefined 表示该能力没有声明安装后步骤。 */
type ReadMcpSetupStatus = (
	snapshotRoot: string,
	ability: Extract<MarketplaceManifest["abilities"][number], { type: "mcp" }>,
	sourceId: string,
) => boolean | undefined;

interface OpenMarketplaceState {
	schemaVersion: typeof STATE_SCHEMA_VERSION;
	sourceId: string;
	repository: string;
	ref: string;
	archiveUrl: string;
	marketplaceVersion: string;
	discoveryVersion?: string;
	archiveSha256: string;
	/** 完整归档上次下载的 ETag；仅在快照验证并激活后随 state 落盘。 */
	etag?: string;
	syncedAt: string;
}

export interface OpenMarketplaceServiceOptions {
	appVersion: string;
	hostApiVersion?: string;
	rootDir?: string;
	sourceId?: string;
	runtimeSourceId?: string;
	sourceRef?: string;
	archiveUrl?: string;
	repository?: string;
	fetchArchive?: FetchArchive;
	fetchManifest?: FetchArchive;
	getAccessToken?: () => string | undefined;
	now?: () => Date;
	syncIntervalMs?: number;
	updateCheckIntervalMs?: number;
	installAbility?: InstallAbility;
	prepareMcpAbility?: PrepareMcpAbility;
	readMcpSetupStatus?: ReadMcpSetupStatus;
	onBackgroundUpdate?: (snapshot: OpenMarketplaceSnapshot) => void;
	createTemporaryDirectory?: () => Promise<string>;
	archiveDownload?: ArchiveDownloadTimings;
}

/** Move only a matching snapshot. A retry can finish the state rewrite after a crash. */
export function migrateMarketplaceCache(
	previous: string,
	target: string,
	source: { id: string; repository: string; ref: string; archiveUrl: string },
): void {
	if (source.id !== DEFAULT_MARKETPLACE_SOURCE_ID) return;
	try {
		const existing = existsSync(target);
		const root = existing ? target : previous;
		const statePath = join(root, "state.json");
		if (
			!existsSync(statePath) ||
			!lstatSync(dirname(root)).isDirectory() ||
			!lstatSync(root).isDirectory() ||
			!lstatSync(statePath).isFile()
		)
			return;
		const state = parseState(JSON.parse(readFileSync(statePath, "utf8")));
		if (
			!state ||
			state.sourceId !== LEGACY_MARKETPLACE_SOURCE_ID ||
			state.repository !== source.repository ||
			state.ref !== source.ref ||
			state.archiveUrl !== source.archiveUrl
		)
			return;
		if (!existing) {
			mkdirSync(dirname(target), { recursive: true });
			if (!lstatSync(dirname(target)).isDirectory()) return;
			renameSync(previous, target);
		}
		atomicWriteJSON(join(target, "state.json"), { ...state, sourceId: source.id });
	} catch {
		// Unavailable caches can be refreshed. Never remove the original on a failed rename.
	}
}

function isContained(parent: string, target: string): boolean {
	const pathFromParent = relative(parent, target);
	return (
		pathFromParent === "" ||
		(!pathFromParent.startsWith(`..${sep}`) && pathFromParent !== ".." && !isAbsolute(pathFromParent))
	);
}

function parseState(input: unknown): OpenMarketplaceState | null {
	if (input == null || typeof input !== "object" || Array.isArray(input)) return null;
	const state = input as Record<string, unknown>;
	if (
		state.schemaVersion !== STATE_SCHEMA_VERSION ||
		typeof state.sourceId !== "string" ||
		typeof state.repository !== "string" ||
		typeof state.ref !== "string" ||
		typeof state.archiveUrl !== "string" ||
		typeof state.marketplaceVersion !== "string" ||
		typeof state.archiveSha256 !== "string" ||
		typeof state.syncedAt !== "string"
	) {
		return null;
	}
	return {
		schemaVersion: STATE_SCHEMA_VERSION,
		sourceId: state.sourceId,
		repository: state.repository,
		ref: state.ref,
		archiveUrl: state.archiveUrl,
		marketplaceVersion: state.marketplaceVersion,
		discoveryVersion: typeof state.discoveryVersion === "string" ? state.discoveryVersion : undefined,
		archiveSha256: state.archiveSha256,
		etag: typeof state.etag === "string" ? state.etag : undefined,
		syncedAt: state.syncedAt,
	};
}

function normalizeArchiveEntryPath(value: string): string {
	const slashPath = value.replace(/\\/g, "/");
	if (!slashPath || slashPath.includes("\0") || slashPath.startsWith("/") || /^[a-zA-Z]:\//.test(slashPath)) {
		throw new Error(`Unsafe archive path: ${value}`);
	}
	const normalized = posix.normalize(slashPath).replace(/\/$/, "");
	if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) {
		throw new Error(`Unsafe archive path: ${value}`);
	}
	return normalized;
}

function findMarketplaceManifestPath(root: string): string {
	const paths = [
		join(root, ".567agent", "marketplace.json"),
		join(root, "marketplace.json"),
		join(root, ".vetta", "marketplace.json"),
		// Development preset repositories may publish the source index before
		// the generated gh-pages index and immutable plugin artifacts exist.
		join(root, ".567agent", "marketplace.source.json"),
		join(root, ".vetta", "marketplace.source.json"),
	];
	for (const p of paths) {
		if (existsSync(p)) return p;
	}
	return paths[0];
}

function normalizeSourceMarketplaceManifest(input: unknown, revision: string): unknown {
	if (input == null || typeof input !== "object" || Array.isArray(input)) return input;
	const source = input as Record<string, unknown>;
	if (typeof source.marketplaceVersion === "string" && source.marketplaceVersion.trim()) return input;

	return {
		...source,
		// Source snapshots are content-addressed; published release versions remain immutable.
		schemaVersion: source.schemaVersion === 3 ? 2 : (source.schemaVersion ?? 2),
		marketplaceVersion: `source-${revision.slice(0, 48)}`,
	};
}

async function readMarketplaceManifest(root: string, allowSourceIndex: boolean, revision: string): Promise<unknown> {
	const manifestPath = findMarketplaceManifestPath(root);
	const raw: unknown = JSON.parse(await readFile(manifestPath, "utf-8"));
	return allowSourceIndex && basename(manifestPath) === "marketplace.source.json"
		? normalizeSourceMarketplaceManifest(raw, revision)
		: raw;
}

function marketplaceManifestUrl(repository: string, ref: string, directory: ".567agent" | ".vetta"): string {
	const parsed = new URL(repository);
	const encodedRef = ref.split("/").map(encodeURIComponent).join("/");
	return `${parsed.origin}${parsed.pathname}/raw/refs/heads/${encodedRef}/${directory}/marketplace.json`;
}

function githubRepositoryCoordinates(repository: string): { owner: string; repository: string } {
	const segments = new URL(repository).pathname.split("/").filter(Boolean);
	const owner = segments[0];
	const name = segments[1];
	if (!owner || !name || segments.length !== 2) throw new Error("GitHub repository URL is invalid");
	return { owner: encodeURIComponent(owner), repository: encodeURIComponent(name) };
}

function githubManifestUrl(repository: string, ref: string, directory: ".567agent" | ".vetta"): string {
	const coordinates = githubRepositoryCoordinates(repository);
	return `https://api.github.com/repos/${coordinates.owner}/${coordinates.repository}/contents/${directory}/marketplace.json?ref=${encodeURIComponent(ref)}`;
}

function githubZipballUrl(repository: string, ref: string): string {
	const coordinates = githubRepositoryCoordinates(repository);
	return `https://api.github.com/repos/${coordinates.owner}/${coordinates.repository}/zipball/${encodeURIComponent(ref)}`;
}

function githubHeaders(accept: string): Record<string, string> {
	return { Accept: accept, "User-Agent": "567-Agent-Desktop" };
}

function githubApiHeaders(accept: string, token: string): Record<string, string> {
	return {
		...githubHeaders(accept),
		Authorization: `Bearer ${token}`,
		"X-GitHub-Api-Version": "2022-11-28",
	};
}

function toOpenMarketplaceAbility(
	sourceId: string,
	sourceRef: string,
	manifest: MarketplaceManifest,
	ability: MarketplaceManifest["abilities"][number],
	listed: boolean,
): OpenMarketplaceAbility {
	const origin: GitHubMarketplaceOrigin = {
		kind: "github-marketplace",
		sourceId,
		marketplace: manifest.name,
		marketplaceVersion: manifest.marketplaceVersion,
		repository: manifest.repository,
		ref: sourceRef,
	};
	const meta = [...(ability.detail.meta ?? [])];
	if (!meta.some((entry) => entry.key === "repository")) {
		meta.push({ key: "repository", value: manifest.repository });
	}
	const config =
		ability.type === "bundle"
			? {
					members: ability.config.members.map((member) => {
						const target = manifest.abilities.find(
							(candidate) => candidate.type === member.type && candidate.slug === member.slug,
						);
						if (!target) throw new Error(`Bundle member not found: ${member.type}:${member.slug}`);
						return {
							type: member.type,
							slug: member.slug,
							exists: true,
							name: target.name,
							icon: target.icon,
							version: target.version,
						};
					}),
				}
			: ability.config;
	return {
		agentPresetOnly: isExpertPresetRepository(manifest.repository),
		listed,
		slug: ability.slug,
		type: ability.type,
		name: ability.name,
		description: ability.description,
		license: ability.license,
		version: ability.version,
		configVersion: ability.configVersion,
		author: ability.author,
		icon: ability.icon,
		category: ability.category,
		categoryI18n: ability.categoryI18n,
		tags: ability.tags,
		config,
		detail: { ...ability.detail, meta },
		origin,
		...(ability.type === "mcp" ? { installable: ability.config.mcp !== undefined } : {}),
	};
}

function toDiscoveryMarketplaceAbility(
	sourceId: string,
	manifest: Pick<MarketplaceManifest, "name" | "repository">,
	version: string,
	ability: McpDiscoveryAbility,
): OpenMarketplaceAbility {
	const origin: GitHubMarketplaceOrigin = {
		kind: "github-marketplace",
		sourceId,
		marketplace: manifest.name,
		marketplaceVersion: version,
		repository: manifest.repository,
		ref: "catalog",
	};
	const meta = [...(ability.detail.meta ?? [])];
	if (!meta.some((entry) => entry.key === "repository")) {
		meta.push({ key: "repository", value: manifest.repository });
	}
	return {
		listed: true,
		installable: false,
		reviewStatus: "unreviewed",
		detailDeferred: Boolean(ability.detailShard),
		classificationSource: ability.classificationSource,
		slug: ability.slug,
		type: "mcp",
		name: ability.name,
		description: ability.description,
		license: ability.license,
		version: ability.version,
		configVersion: ability.configVersion,
		author: ability.author,
		icon: ability.icon,
		category: ability.category,
		categoryI18n: ability.categoryI18n,
		tags: ability.tags,
		config: {},
		detail: { ...ability.detail, meta } as OpenMarketplaceDetail,
		origin,
	};
}

export class OpenMarketplaceService {
	private readonly rootDir: string;
	private readonly sourceId: string;
	private readonly runtimeSourceId: string;
	private readonly sourceRef: string;
	private readonly archiveUrl: string;
	private readonly repository: string;
	private readonly appVersion: string;
	private readonly hostApiVersion: string;
	private readonly fetchArchive: FetchArchive;
	private readonly fetchManifest: FetchArchive;
	private readonly getAccessToken: () => string | undefined;
	private readonly now: () => Date;
	private readonly syncIntervalMs: number;
	private readonly updateCheckIntervalMs: number;
	private readonly installAbilityOverride?: InstallAbility;
	private readonly prepareMcpAbilityOverride?: PrepareMcpAbility;
	private readonly readMcpSetupStatusOverride?: ReadMcpSetupStatus;
	private readonly onBackgroundUpdate?: (snapshot: OpenMarketplaceSnapshot) => void;
	private readonly createTemporaryDirectory: () => Promise<string>;
	private readonly archiveDownload: Required<ArchiveDownloadTimings>;
	private lastUpdateCheckAt: number | undefined;
	private backgroundUpdate: Promise<void> | undefined;
	private syncInFlight: Promise<OpenMarketplaceSnapshot> | undefined;
	private snapshotCleanupInFlight: Promise<void> | undefined;
	private snapshotCleanupRequested = false;
	/** 进程内快照：避免同会话反复 list 时对每个 ability 包做全量校验。 */
	private readonly discoveryFeed?: McpDiscoveryCatalogFeed;
	private discoverySync: Promise<void> | undefined;
	private memorySnapshot: OpenMarketplaceSnapshot | undefined;

	constructor(options: OpenMarketplaceServiceOptions) {
		const marketplaceCache = getApplicationCacheService().namespace("marketplace");
		this.sourceId = options.sourceId ?? DEFAULT_MARKETPLACE_SOURCE_ID;
		this.runtimeSourceId = options.runtimeSourceId ?? this.sourceId;
		this.rootDir = options.rootDir ?? marketplaceCache.path(this.sourceId);
		this.sourceRef = options.sourceRef ?? process.env.AGENT567_OPEN_MARKETPLACE_REF ?? "main";
		const configuredRepository = options.repository ?? process.env.AGENT567_OPEN_MARKETPLACE_REPOSITORY;
		if (!configuredRepository?.trim()) {
			throw new Error("Open marketplace repository is not configured");
		}
		this.repository = configuredRepository.trim().replace(/\/$/, "");
		this.archiveUrl =
			options.archiveUrl ??
			(options.repository ? undefined : process.env.AGENT567_OPEN_MARKETPLACE_ARCHIVE_URL?.trim() || undefined) ??
			`${this.repository}/archive/refs/heads/${this.sourceRef.split("/").map(encodeURIComponent).join("/")}.zip`;
		if (!options.rootDir && !options.sourceId) {
			migrateMarketplaceCache(marketplaceCache.path(LEGACY_MARKETPLACE_SOURCE_ID), this.rootDir, {
				id: this.sourceId,
				repository: this.repository,
				ref: this.sourceRef,
				archiveUrl: this.archiveUrl,
			});
		}
		this.appVersion = isValidAppVersion(options.appVersion) ? options.appVersion : "1.0.0";
		this.hostApiVersion = options.hostApiVersion ?? PLUGIN_API_VERSION;
		this.fetchArchive = options.fetchArchive ?? fetch;
		this.fetchManifest = options.fetchManifest ?? fetch;
		if (
			this.sourceRef === "main" &&
			this.repository.toLowerCase() === OFFICIAL_MARKETPLACE_REPOSITORY.toLowerCase()
		) {
			this.discoveryFeed = new McpDiscoveryCatalogFeed({
				rootDir: this.rootDir,
				repository: this.repository,
				fetch: this.fetchManifest,
			});
		}
		this.getAccessToken = options.getAccessToken ?? (() => undefined);
		this.now = options.now ?? (() => new Date());
		this.syncIntervalMs = options.syncIntervalMs ?? DEFAULT_SYNC_INTERVAL_MS;
		this.updateCheckIntervalMs = options.updateCheckIntervalMs ?? DEFAULT_UPDATE_CHECK_INTERVAL_MS;
		this.installAbilityOverride = options.installAbility;
		this.prepareMcpAbilityOverride = options.prepareMcpAbility;
		this.readMcpSetupStatusOverride = options.readMcpSetupStatus;
		this.onBackgroundUpdate = options.onBackgroundUpdate;
		this.archiveDownload = {
			headerTimeoutMs: options.archiveDownload?.headerTimeoutMs ?? ARCHIVE_HEADER_TIMEOUT_MS,
			stallTimeoutMs: options.archiveDownload?.stallTimeoutMs ?? ARCHIVE_STALL_TIMEOUT_MS,
			totalTimeoutMs: options.archiveDownload?.totalTimeoutMs ?? ARCHIVE_TOTAL_TIMEOUT_MS,
			attempts: options.archiveDownload?.attempts ?? ARCHIVE_ATTEMPTS,
			retryDelayMs: options.archiveDownload?.retryDelayMs ?? ARCHIVE_RETRY_DELAY_MS,
		};
		this.createTemporaryDirectory =
			options.createTemporaryDirectory ??
			(options.rootDir
				? () => mkdtemp(join(this.rootDir, "sync-"))
				: () => marketplaceCache.createTemporaryDirectory("sync"));
	}

	async list(): Promise<OpenMarketplaceSnapshot> {
		if (this.memorySnapshot) {
			this.scheduleBackgroundUpdate();
			return this.memorySnapshot;
		}
		const cached = await this.readCachedSnapshot();
		if (!cached) return this.refresh();
		this.memorySnapshot = cached;
		this.scheduleBackgroundUpdate();
		return cached;
	}

	async listCached(): Promise<OpenMarketplaceSnapshot> {
		if (this.memorySnapshot) return this.memorySnapshot;
		const cached = await this.readCachedSnapshot();
		if (cached) {
			this.memorySnapshot = cached;
			return cached;
		}
		return {
			sourceId: this.sourceId,
			abilities: [],
			marketplaceVersion: null,
			repository: this.repository,
			syncedAt: null,
			stale: true,
		};
	}

	async listExpertPresetPackages(): Promise<AgentPresetPackage[]> {
		if (!isExpertPresetRepository(this.repository)) return [];
		const active = await this.readActiveMarketplace();
		if (!active) throw new Error("No validated expert snapshot is available");
		return active.manifest.abilities.flatMap((ability) => {
			if (ability.type !== "plugin" || !ability.source) return [];
			try {
				return [
					readExpertPresetPackage(join(active.snapshotRoot, ability.source.path), ability, {
						sourceId: this.sourceId,
						repository: this.repository,
					}),
				];
			} catch (error) {
				// 单个坏包拒绝这一整轮读取，旧快照继续生效；slug 是定位坏包的唯一线索。
				const message = error instanceof Error ? error.message : String(error);
				throw new Error(`Expert package ${ability.slug}: ${message}`, { cause: error });
			}
		});
	}

	async refresh(): Promise<OpenMarketplaceSnapshot> {
		try {
			if (this.backgroundUpdate) await this.backgroundUpdate;
			const snapshot = await this.syncOnce();
			this.lastUpdateCheckAt = this.now().getTime();
			this.memorySnapshot = snapshot;
			this.scheduleDiscoverySync();
			return snapshot;
		} catch (error) {
			const cached = this.memorySnapshot ?? (await this.readCachedSnapshot());
			const errorCode = syncError(error);
			const minAppVersion = requiredAppVersion(error);
			this.logSyncFailure("refresh", error, errorCode, cached !== null);
			const base = cached
				? { ...cached, stale: true, error: errorCode }
				: {
						sourceId: this.sourceId,
						abilities: [],
						marketplaceVersion: null,
						repository: this.repository,
						syncedAt: null,
						stale: true,
						error: errorCode,
					};
			const failed = minAppVersion ? { ...base, requiredAppVersion: minAppVersion } : base;
			this.memorySnapshot = failed;
			return failed;
		}
	}

	async install(type: "skill" | "plugin", slug: string): Promise<void> {
		if (isExpertPresetRepository(this.repository)) throw new Error("Expert presets are used from Agent Center");
		await this.ensureSnapshotFresh();
		const active = await this.readActiveMarketplace();
		if (!active) throw new Error("No validated open marketplace snapshot is available");
		const ability = active.manifest.abilities.find((entry) => entry.type === type && entry.slug === slug);
		if (!ability) throw new Error(`Open ability not found: ${type}:${slug}`);
		const installAbility =
			this.installAbilityOverride ??
			(await import("./open-marketplace-production.js")).installOpenMarketplaceAbilityInDesktop;
		await installAbility(
			active.snapshotRoot,
			ability,
			{
				kind: "github-marketplace",
				sourceId: this.sourceId,
				marketplace: active.manifest.name,
				marketplaceVersion: active.manifest.marketplaceVersion,
				repository: active.manifest.repository,
				ref: this.sourceRef,
			},
			this.getAccessToken(),
		);
	}

	async getDiscoveryDetail(
		slug: string,
		version: string,
		reference?: McpDiscoveryReference,
	): Promise<OpenMarketplaceAbility> {
		if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(version))
			throw new Error("Invalid discovery identity");
		const snapshot = this.memorySnapshot ?? (await this.listCached());
		const row = snapshot.abilities.find(
			(entry) =>
				entry.slug === slug && entry.reviewStatus === "unreviewed" && entry.origin.marketplaceVersion === version,
		);
		if ((!row && !reference) || !this.discoveryFeed)
			throw new Error("Discovery details are unavailable; refresh the catalog");
		const full = await this.discoveryFeed.detail(slug, version, reference);
		return toDiscoveryMarketplaceAbility(
			this.sourceId,
			{ name: row?.origin.marketplace ?? "MCP", repository: this.repository },
			version,
			full,
		);
	}

	async searchDiscovery(
		requestId: string,
		query: McpDiscoveryQuery,
		signal: AbortSignal,
		update: (result: OpenMarketplaceDiscoverySearch) => void,
	): Promise<OpenMarketplaceDiscoverySearch> {
		const snapshot = await this.listCached();
		if (!this.discoveryFeed || snapshot.discovery?.protocol !== 2) throw new Error("Discovery v2 unavailable");
		const excluded = new Set(
			snapshot.abilities
				.filter((row) => row.type === "mcp" && row.reviewStatus !== "unreviewed")
				.map((row) => row.slug),
		);
		const project = (result: DiscoverySearchResult): OpenMarketplaceDiscoverySearch => ({
			requestId,
			sourceId: this.sourceId,
			progress: result.progress,
			abilities: result.rows.map(({ ability, reference }) => ({
				...toDiscoveryMarketplaceAbility(
					this.sourceId,
					{ name: "MCP", repository: this.repository },
					result.progress.version,
					ability,
				),
				mcpMetadata: ability.mcpMetadata,
				discoveryReference: reference,
			})),
		});
		return project(await this.discoveryFeed.v2.search(query, signal, (result) => update(project(result)), excluded));
	}

	async prepareMcp(
		slug: string,
		onProgress?: (progress: OpenMarketplaceMcpRuntimeProgress) => void,
	): Promise<OpenMarketplacePreparedMcp> {
		await this.ensureSnapshotFresh();
		const active = await this.readActiveMarketplace();
		if (!active) throw new Error("No validated open marketplace snapshot is available");
		const ability = active.manifest.abilities.find(
			(entry): entry is Extract<MarketplaceManifest["abilities"][number], { type: "mcp" }> =>
				entry.type === "mcp" && entry.slug === slug,
		);
		if (!ability) throw new Error(`Open ability not found: mcp:${slug}`);
		const prepareMcp =
			this.prepareMcpAbilityOverride ??
			(await import("./open-marketplace-production.js")).prepareOpenMarketplaceMcpInDesktop;
		const connection = await (onProgress
			? prepareMcp(active.snapshotRoot, ability, this.runtimeSourceId, (progress) =>
					onProgress({ ...progress, sourceId: this.sourceId }),
				)
			: prepareMcp(active.snapshotRoot, ability, this.runtimeSourceId));
		return {
			...connection,
			version: ability.version,
			configVersion: ability.configVersion,
			marketplaceVersion: active.manifest.marketplaceVersion,
		};
	}

	/**
	 * 本源下声明了安装后步骤的 MCP 能力 → 是否已完成。未声明步骤的能力不出现在结果里。
	 * 读的是各能力数据目录里的标志文件，不触发任何下载。
	 */
	async mcpSetupStatus(): Promise<Record<string, boolean>> {
		const active = await this.readActiveMarketplace();
		if (!active) return {};
		const readStatus =
			this.readMcpSetupStatusOverride ??
			(await import("./open-marketplace-production.js")).readOpenMarketplaceMcpSetupStatusInDesktop;
		const status: Record<string, boolean> = {};
		for (const ability of active.manifest.abilities) {
			if (ability.type !== "mcp") continue;
			try {
				const completed = readStatus(active.snapshotRoot, ability, this.runtimeSourceId);
				if (completed !== undefined) status[ability.slug] = completed;
			} catch {
				// 单个包解析失败不应拖垮整张状态表；该能力按「无安装后步骤」处理。
			}
		}
		return status;
	}

	private get statePath(): string {
		return join(this.rootDir, "state.json");
	}

	private get snapshotsDir(): string {
		return join(this.rootDir, "snapshots");
	}

	private async readState(): Promise<OpenMarketplaceState | null> {
		try {
			return parseState(JSON.parse(await readFile(this.statePath, "utf-8")) as unknown);
		} catch {
			return null;
		}
	}

	private matchesCurrentSource(state: OpenMarketplaceState): boolean {
		return (
			state.sourceId === this.sourceId &&
			state.repository === this.repository &&
			state.ref === this.sourceRef &&
			state.archiveUrl === this.archiveUrl
		);
	}

	private async readActiveMarketplace(): Promise<{
		state: OpenMarketplaceState;
		snapshotRoot: string;
		manifest: MarketplaceManifest;
		listedSlugs: ReadonlySet<string>;
	} | null> {
		const state = await this.readState();
		if (!state || !this.matchesCurrentSource(state)) return null;
		const snapshotRoot = join(this.snapshotsDir, state.marketplaceVersion);
		try {
			const raw = await readMarketplaceManifest(
				snapshotRoot,
				isExpertPresetRepository(this.repository),
				state.archiveSha256,
			);
			const manifest = parseMarketplaceManifest(raw);
			if (manifest.marketplaceVersion !== state.marketplaceVersion) return null;
			this.assertManifestCompatible(manifest);
			const catalog = loadMarketplaceCatalog(snapshotRoot, manifest, {
				allowSourceOnlyPluginAgents: isExpertPresetRepository(this.repository),
			});
			return {
				state,
				snapshotRoot,
				manifest: {
					...manifest,
					abilities: selectMarketplacePluginReleases(catalog.abilities, this.appVersion, this.hostApiVersion),
				},
				listedSlugs: catalog.listedSlugs,
			};
		} catch {
			return null;
		}
	}

	/**
	 * 版本不达标不是网络故障，必须给出自己的错误码。
	 *
	 * 早先这里抛的是普通 Error，被 {@link syncError} 一律归成 `sync-failed`，
	 * 界面只说「同步失败」——用户和排障的人都会把它当成网络问题去查，
	 * 而实际上无论网络怎么修，不升级就永远是空的。
	 */
	private assertManifestCompatible(manifest: MarketplaceManifest): void {
		if (
			isExpertPresetRepository(this.repository) &&
			(!isExpertPresetRepository(manifest.repository) ||
				manifest.abilities.some((a) => a.type !== "plugin" || !a.source))
		)
			throw new Error("Invalid expert source catalog");
		if (!isAppVersionCompatible(this.appVersion, manifest.minAppVersion)) {
			throw new MarketplaceRequestError(
				"app-outdated",
				`Marketplace ${manifest.marketplaceVersion} requires desktop app ${manifest.minAppVersion} or newer`,
				manifest.minAppVersion,
			);
		}
	}

	private async readCachedSnapshot(): Promise<OpenMarketplaceSnapshot | null> {
		const active = await this.readActiveMarketplace();
		if (!active) return null;
		const elapsed = this.now().getTime() - Date.parse(active.state.syncedAt);
		this.scheduleSnapshotCleanup();
		const packagedAbilities = active.manifest.abilities.map((ability) =>
			toOpenMarketplaceAbility(
				this.sourceId,
				this.sourceRef,
				active.manifest,
				ability,
				active.listedSlugs.has(ability.slug),
			),
		);
		const discovery = await this.discoveryFeed?.cached();
		const discoveryAbilities =
			discovery?.abilities ??
			(active.state.discoveryVersion ? await this.readCachedDiscovery(active.state.discoveryVersion) : []);
		const packagedKeys = new Set(packagedAbilities.map((ability) => `${ability.type}:${ability.slug}`));
		const discoveredAbilities = discoveryAbilities
			.filter((ability) => !packagedKeys.has(`mcp:${ability.slug}`))
			.map((ability) =>
				toDiscoveryMarketplaceAbility(
					this.sourceId,
					active.manifest,
					discovery?.status.version ?? active.state.discoveryVersion ?? "legacy",
					ability,
				),
			);
		return {
			sourceId: this.sourceId,
			abilities: [...packagedAbilities, ...discoveredAbilities],
			discovery: discovery?.status,
			marketplaceVersion: active.manifest.marketplaceVersion,
			repository: active.manifest.repository,
			syncedAt: active.state.syncedAt,
			stale: !Number.isFinite(elapsed) || elapsed >= this.syncIntervalMs,
		};
	}

	private scheduleSnapshotCleanup(): void {
		this.snapshotCleanupRequested = true;
		if (this.snapshotCleanupInFlight) return;
		const cleanup = (async () => {
			while (this.snapshotCleanupRequested) {
				this.snapshotCleanupRequested = false;
				try {
					await this.pruneInactiveSnapshots();
				} catch (error) {
					log.warn("marketplace snapshot cleanup failed", { sourceId: this.sourceId }, error);
				}
			}
		})().finally(() => {
			if (this.snapshotCleanupInFlight === cleanup) this.snapshotCleanupInFlight = undefined;
			if (this.snapshotCleanupRequested) this.scheduleSnapshotCleanup();
		});
		this.snapshotCleanupInFlight = cleanup;
	}

	private async pruneInactiveSnapshots(): Promise<void> {
		const state = await this.readState();
		if (!state || !this.matchesCurrentSource(state)) return;
		const snapshotsRoot = await lstat(this.snapshotsDir);
		if (!snapshotsRoot.isDirectory() || snapshotsRoot.isSymbolicLink()) return;
		if (!existsSync(join(this.snapshotsDir, state.marketplaceVersion))) return;

		const directories = await readdir(this.snapshotsDir, { withFileTypes: true });
		const inactive: Array<{ name: string; modifiedAt: number }> = [];
		for (const entry of directories) {
			if (!entry.isDirectory() || entry.name === state.marketplaceVersion) continue;
			const details = await lstat(join(this.snapshotsDir, entry.name));
			if (!details.isDirectory() || details.isSymbolicLink()) continue;
			inactive.push({ name: entry.name, modifiedAt: details.mtimeMs });
		}
		inactive.sort((left, right) => right.modifiedAt - left.modifiedAt || right.name.localeCompare(left.name));
		const cutoff = this.now().getTime() - SNAPSHOT_GRACE_PERIOD_MS;
		for (const entry of inactive.slice(1)) {
			if (entry.modifiedAt >= cutoff) continue;
			const currentState = await this.readState();
			if (!currentState || !this.matchesCurrentSource(currentState)) return;
			if (currentState.marketplaceVersion !== state.marketplaceVersion) {
				this.scheduleSnapshotCleanup();
				return;
			}
			await rm(join(this.snapshotsDir, entry.name), { recursive: true, force: true });
		}
	}

	private async downloadArchive(ifNoneMatch?: string): Promise<DownloadedArchive> {
		let lastError: unknown;
		for (let attempt = 0; attempt < this.archiveDownload.attempts; attempt += 1) {
			if (attempt > 0) {
				await new Promise((resolve) => setTimeout(resolve, this.archiveDownload.retryDelayMs));
			}
			try {
				return await this.downloadArchiveOnce(ifNoneMatch);
			} catch (error) {
				// HTTP 状态与内容体积是确定性的，重试只会白等；只有链路层的中断值得再试一次。
				if (
					error instanceof MarketplaceRequestError ||
					error instanceof MarketplaceContentError ||
					error instanceof MarketplaceNotModifiedError
				) {
					throw error;
				}
				lastError = error;
			}
		}
		throw lastError;
	}

	private async downloadArchiveOnce(ifNoneMatch?: string): Promise<DownloadedArchive> {
		const controller = new AbortController();
		let stallTimer: ReturnType<typeof setTimeout> | undefined;
		const armStall = (ms: number): void => {
			if (stallTimer) clearTimeout(stallTimer);
			stallTimer = setTimeout(() => controller.abort(), ms);
		};
		const totalTimer = setTimeout(() => controller.abort(), this.archiveDownload.totalTimeoutMs);
		armStall(this.archiveDownload.headerTimeoutMs);
		try {
			const token = this.getAccessToken()?.trim();
			const directUrl = token ? githubZipballUrl(this.repository, this.sourceRef) : this.archiveUrl;
			const response = await this.fetchArchive(directUrl, {
				headers: {
					...(token ? githubApiHeaders("application/vnd.github+json", token) : githubHeaders("application/zip")),
					...(ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {}),
				},
				// Electron's Chromium fetch cancels manual redirects. Its network stack
				// strips Authorization when following the cross-origin GitHub download redirect.
				redirect: "follow",
				signal: controller.signal,
			});
			if (response.status === 304) {
				if (ifNoneMatch) throw new MarketplaceNotModifiedError();
				throw new MarketplaceContentError("Unexpected not-modified archive response");
			}
			if (!response.ok) throw requestError(response.status, "Open marketplace download");
			const declaredLength = Number(response.headers.get("content-length"));
			if (Number.isFinite(declaredLength) && declaredLength > MAX_ARCHIVE_BYTES) {
				throw new MarketplaceContentError("Open marketplace archive is too large");
			}
			armStall(this.archiveDownload.stallTimeoutMs);
			const buffer = await this.readArchiveBody(response, armStall);
			if (buffer.byteLength > MAX_ARCHIVE_BYTES) {
				throw new MarketplaceContentError("Open marketplace archive is too large");
			}
			return { buffer, etag: sanitizeEtag(response.headers.get("etag")) };
		} finally {
			clearTimeout(totalTimer);
			if (stallTimer) clearTimeout(stallTimer);
		}
	}

	/** 逐块读取，每收到一块就把停顿计时器推后；边读边核对体积，超限立刻断流。 */
	private async readArchiveBody(response: Response, armStall: (ms: number) => void): Promise<Buffer> {
		const body = response.body;
		if (!body) return Buffer.from(await response.arrayBuffer());
		const reader = body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		try {
			for (;;) {
				const chunk = await reader.read();
				if (chunk.done) break;
				size += chunk.value.byteLength;
				if (size > MAX_ARCHIVE_BYTES) {
					await reader.cancel();
					throw new MarketplaceContentError("Open marketplace archive is too large");
				}
				chunks.push(chunk.value);
				armStall(this.archiveDownload.stallTimeoutMs);
			}
		} finally {
			reader.releaseLock();
		}
		return Buffer.concat(chunks, size);
	}

	private async downloadManifest(): Promise<MarketplaceManifest> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
		try {
			const token = this.getAccessToken()?.trim();
			const manifestUrl = token ? githubManifestUrl : marketplaceManifestUrl;
			const fetchIndex = (directory: ".567agent" | ".vetta") =>
				this.fetchManifest(manifestUrl(this.repository, this.sourceRef, directory), {
					headers: token
						? githubApiHeaders("application/vnd.github.raw+json", token)
						: githubHeaders("application/json"),
					redirect: "follow",
					signal: controller.signal,
				});
			let response = await fetchIndex(".567agent");
			if (response.status === 404) {
				await response.body?.cancel();
				response = await fetchIndex(".vetta");
			}
			if (!response.ok) throw requestError(response.status, "Open marketplace manifest download");
			const declaredLength = Number(response.headers.get("content-length"));
			if (Number.isFinite(declaredLength) && declaredLength > MAX_MANIFEST_BYTES) {
				throw new Error("Open marketplace manifest is too large");
			}
			const text = await response.text();
			if (Buffer.byteLength(text, "utf-8") > MAX_MANIFEST_BYTES) {
				throw new Error("Open marketplace manifest is too large");
			}
			if (!token) return parseMarketplaceManifest(JSON.parse(text) as unknown);
			const payload: unknown = JSON.parse(text);
			if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
				throw new Error("GitHub manifest response is invalid");
			}
			if ("schemaVersion" in payload) return parseMarketplaceManifest(payload);
			// Accept older GitHub API adapters while requesting raw content for files over 1 MiB.
			const content = (payload as Record<string, unknown>).content;
			if (typeof content !== "string") throw new Error("GitHub manifest response has no content");
			return parseMarketplaceManifest(
				JSON.parse(Buffer.from(content.replace(/\s/g, ""), "base64").toString("utf8")) as unknown,
			);
		} finally {
			clearTimeout(timer);
		}
	}

	private async readCachedDiscovery(version: string): Promise<McpDiscoveryAbility[]> {
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(version)) return [];
		try {
			const payload: unknown = JSON.parse(
				await readFile(join(this.rootDir, "discovery", version, "catalog.json"), "utf8"),
			);
			if (!Array.isArray(payload)) return [];
			return payload.flatMap((entry) => {
				try {
					const category =
						entry && typeof entry === "object" && !Array.isArray(entry)
							? (entry as Record<string, unknown>).category
							: undefined;
					const parsed = parseMcpDiscoveryShard(
						{ schemaVersion: 1, catalogVersion: version, category, abilities: [entry] },
						version,
					)[0];
					return parsed ? [parsed] : [];
				} catch {
					return [];
				}
			});
		} catch {
			return [];
		}
	}

	private async pruneDiscoverySnapshots(activeVersion: string): Promise<void> {
		const root = join(this.rootDir, "discovery");
		const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
		for (const entry of entries) {
			if (entry.name === activeVersion || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(entry.name)) continue;
			const path = join(root, entry.name);
			try {
				const details = await lstat(path);
				if (details.isDirectory() && !details.isSymbolicLink()) await rm(path, { recursive: true, force: true });
			} catch {
				// Discovery cache cleanup is best effort; the active package snapshot stays usable.
			}
		}
	}

	/**
	 * 装之前先跟源头核对一次版本。
	 *
	 * `list()` 是缓存优先的：先把旧快照给出去，再排一次后台检查，而那次检查还带
	 * {@link updateCheckIntervalMs} 节流。于是刚推上去的版本，界面上可能几分钟内都还是旧的——
	 * 用户点「安装」，装进去的是他没选的那个版本，装完立刻又被标记「有更新」。
	 * 安装是低频且明确的动作，值得为它多发一个 manifest 请求。
	 *
	 * 已有后台检查在跑就搭它的车，不重复请求；源头连不上则沿用本地快照——
	 * 离线时拿现成的快照装上，好过直接装不了。
	 */
	private async ensureSnapshotFresh(): Promise<void> {
		this.memorySnapshot ??= (await this.readCachedSnapshot()) ?? undefined;
		if (this.backgroundUpdate) {
			await this.backgroundUpdate;
			return;
		}
		const update = this.refreshInBackgroundIfChanged()
			.catch((error: unknown) => {
				this.noteBackgroundFailure("install-update-check", error);
			})
			.finally(() => {
				if (this.backgroundUpdate === update) this.backgroundUpdate = undefined;
			});
		this.backgroundUpdate = update;
		this.lastUpdateCheckAt = this.now().getTime();
		await update;
	}

	private scheduleBackgroundUpdate(): void {
		const now = this.now().getTime();
		if (
			this.backgroundUpdate ||
			(this.lastUpdateCheckAt !== undefined && now - this.lastUpdateCheckAt < this.updateCheckIntervalMs)
		) {
			return;
		}
		this.lastUpdateCheckAt = now;
		const update = this.refreshInBackgroundIfChanged()
			.catch((error: unknown) => {
				this.noteBackgroundFailure("background-update", error);
			})
			.finally(() => {
				if (this.backgroundUpdate === update) this.backgroundUpdate = undefined;
			});
		this.backgroundUpdate = update;
	}

	private async refreshInBackgroundIfChanged(): Promise<void> {
		if (isExpertPresetRepository(this.repository)) {
			const snapshot = await this.syncOnce();
			this.memorySnapshot = snapshot;
			this.onBackgroundUpdate?.(snapshot);
			return;
		}
		const remoteManifest = await this.downloadManifest();
		this.assertManifestCompatible(remoteManifest);
		const state = await this.readState();
		if (
			!state ||
			!this.matchesCurrentSource(state) ||
			state.marketplaceVersion !== remoteManifest.marketplaceVersion
		) {
			const snapshot = await this.syncOnce();
			this.memorySnapshot = snapshot;
			this.onBackgroundUpdate?.(snapshot);
		}
		this.scheduleDiscoverySync();
	}

	/**
	 * 后台检查失败不能只进日志：旧快照数据原样保留（不丢有效缓存），但补上
	 * stale/error 让界面如实呈现「没能确认新鲜度」，并通知订阅者重新读取。
	 * 没有旧快照时维持原状，随后的 list() 会走 refresh 重试。
	 */
	private noteBackgroundFailure(operation: "background-update" | "install-update-check", error: unknown): void {
		const cached = this.memorySnapshot;
		const errorCode = syncError(error);
		const minAppVersion = requiredAppVersion(error);
		this.logSyncFailure(operation, error, errorCode, cached !== undefined);
		if (!cached) return;
		this.memorySnapshot = {
			...cached,
			stale: true,
			error: errorCode,
			...(minAppVersion ? { requiredAppVersion: minAppVersion } : {}),
		};
		this.onBackgroundUpdate?.(this.memorySnapshot);
	}

	/** Browse-only discovery never blocks package activation or installation. */
	private scheduleDiscoverySync(): void {
		if (!this.discoveryFeed || this.discoverySync || !this.memorySnapshot?.marketplaceVersion) return;
		const marketplaceVersion = this.memorySnapshot.marketplaceVersion;
		const update = (async () => {
			const active = await this.readActiveMarketplace();
			if (!active) return;
			await this.discoveryFeed?.sync(marketplaceVersion, (discovery) => {
				const current = this.memorySnapshot;
				if (!current || current.marketplaceVersion !== marketplaceVersion) return;
				const packaged = current.abilities.filter((ability) => ability.reviewStatus !== "unreviewed");
				const packagedKeys = new Set(packaged.map((ability) => `${ability.type}:${ability.slug}`));
				const abilities = discovery.abilities
					.filter((ability) => !packagedKeys.has(`mcp:${ability.slug}`))
					.map((ability) =>
						toDiscoveryMarketplaceAbility(
							this.sourceId,
							active.manifest,
							discovery.status.version ?? "legacy",
							ability,
						),
					);
				this.memorySnapshot = { ...current, abilities: [...packaged, ...abilities], discovery: discovery.status };
				this.onBackgroundUpdate?.(this.memorySnapshot);
			});
		})()
			.catch((error: unknown) => {
				log.warn("MCP discovery sync failed", { sourceId: this.sourceId }, error);
			})
			.finally(() => {
				if (this.discoverySync === update) this.discoverySync = undefined;
				if (this.memorySnapshot?.marketplaceVersion !== marketplaceVersion) this.scheduleDiscoverySync();
			});
		this.discoverySync = update;
	}

	private logSyncFailure(
		operation: "refresh" | "background-update" | "install-update-check",
		error: unknown,
		errorCode: MarketplaceSyncError,
		usedCachedSnapshot: boolean,
	): void {
		log.error(
			"marketplace sync failed",
			{
				sourceId: this.sourceId,
				repository: this.repository,
				ref: this.sourceRef,
				operation,
				errorCode,
				usedCachedSnapshot,
			},
			error,
		);
	}

	private async extractArchive(buffer: Buffer, targetDir: string): Promise<void> {
		const archive = new AdmZip(buffer);
		const entries = archive.getEntries();
		if (entries.length > MAX_ARCHIVE_ENTRIES) throw new Error("Open marketplace archive has too many entries");
		let uncompressedBytes = 0;
		for (const entry of entries) {
			uncompressedBytes += entry.header.size;
			if (uncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
				throw new Error("Open marketplace archive expands beyond the size limit");
			}
			if ((entry.header.flags & 1) !== 0) throw new Error("Encrypted archive entries are not supported");
			const unixType = (entry.attr >>> 16) & 0o170000;
			if (unixType === 0o120000) throw new Error("Symlink archive entries are not allowed");
			const entryPath = normalizeArchiveEntryPath(entry.entryName);
			const destination = resolve(targetDir, entryPath);
			if (!isContained(targetDir, destination)) throw new Error(`Unsafe archive path: ${entry.entryName}`);
			if (entry.isDirectory) {
				await mkdir(destination, { recursive: true });
				continue;
			}
			await mkdir(dirname(destination), { recursive: true });
			await writeFile(destination, entry.getData(), { flag: "wx" });
		}
	}

	private async locateMarketplaceRoot(unpackedDir: string): Promise<string> {
		const isManifestPresent = (dir: string) =>
			existsSync(join(dir, ".567agent", "marketplace.json")) ||
			existsSync(join(dir, "marketplace.json")) ||
			existsSync(join(dir, ".vetta", "marketplace.json")) ||
			existsSync(join(dir, ".567agent", "marketplace.source.json")) ||
			existsSync(join(dir, ".vetta", "marketplace.source.json"));

		if (isManifestPresent(unpackedDir)) return unpackedDir;
		const entries = await readdir(unpackedDir, { withFileTypes: true });
		const candidates = entries
			.filter((entry) => entry.isDirectory())
			.map((entry) => join(unpackedDir, entry.name))
			.filter((dir) => isManifestPresent(dir));
		if (candidates.length !== 1) throw new Error("Archive must contain exactly one marketplace index");
		return candidates[0];
	}

	/** Manual and background refreshes share activation; concurrent renames would corrupt the snapshot. */
	private syncOnce(): Promise<OpenMarketplaceSnapshot> {
		if (!this.syncInFlight) {
			this.syncInFlight = this.sync().finally(() => {
				this.syncInFlight = undefined;
			});
		}
		return this.syncInFlight;
	}

	private async sync(): Promise<OpenMarketplaceSnapshot> {
		await mkdir(this.rootDir, { recursive: true });
		await mkdir(this.snapshotsDir, { recursive: true });
		const temporaryRoot = await this.createTemporaryDirectory();
		try {
			const previousState = await this.readState();
			const sameSourceState = previousState && this.matchesCurrentSource(previousState) ? previousState : null;
			// ETag 只用于专家源：官方源有现成的 marketplace.json 可先比版本；专家源没有
			// 便宜的清单可比，只能靠完整归档身份判断——prompt 改动不会动 source.json。
			const supportsEtag = isExpertPresetRepository(this.repository);
			let archive: DownloadedArchive;
			if (supportsEtag && sameSourceState?.etag) {
				try {
					archive = await this.downloadArchive(sameSourceState.etag);
				} catch (error) {
					if (!(error instanceof MarketplaceNotModifiedError)) throw error;
					// 304 只在旧快照仍通过全量校验时可信；坏掉的旧快照必须无条件重取。
					const active = await this.readActiveMarketplace();
					if (active && active.state.marketplaceVersion === sameSourceState.marketplaceVersion) {
						await this.writeState({ ...sameSourceState, syncedAt: this.now().toISOString() }, temporaryRoot);
						const activeSnapshot = await this.readCachedSnapshot();
						if (!activeSnapshot) throw new Error("Activated marketplace snapshot could not be read");
						return { ...activeSnapshot, stale: false };
					}
					archive = await this.downloadArchive();
				}
			} else {
				archive = await this.downloadArchive();
			}
			const archiveSha256 = createHash("sha256").update(archive.buffer).digest("hex");
			const unpackedDir = join(temporaryRoot, "unpacked");
			await mkdir(unpackedDir, { recursive: true });
			await this.extractArchive(archive.buffer, unpackedDir);
			const marketplaceRoot = await this.locateMarketplaceRoot(unpackedDir);
			const manifestRaw = await readMarketplaceManifest(
				marketplaceRoot,
				isExpertPresetRepository(this.repository),
				archiveSha256,
			);
			const manifest = parseMarketplaceManifest(manifestRaw);
			this.assertManifestCompatible(manifest);
			loadMarketplaceCatalog(marketplaceRoot, manifest, {
				allowSourceOnlyPluginAgents: isExpertPresetRepository(this.repository),
			});

			const discoveryVersion = sameSourceState?.discoveryVersion;

			if (
				sameSourceState?.marketplaceVersion === manifest.marketplaceVersion &&
				sameSourceState.archiveSha256 !== archiveSha256
			) {
				throw new Error("Marketplace content changed without a marketplaceVersion update");
			}
			const destination = join(this.snapshotsDir, manifest.marketplaceVersion);
			const canReuseDestination =
				sameSourceState?.marketplaceVersion === manifest.marketplaceVersion &&
				sameSourceState.archiveSha256 === archiveSha256 &&
				// 复用前必须全量校验目标目录：仅凭 existsSync 会把被外部改动或半途损坏的
				// 旧目录原样复用，304 恢复路径就永远换不掉坏目录。
				(await this.isSnapshotDirectoryUsable(destination, manifest, archiveSha256));
			if (!canReuseDestination) {
				// 旧目录先挪进临时区而不是直接 rm：换入失败时原样放回，好缓存不会被丢掉。
				const displaced = join(temporaryRoot, "displaced");
				const hasPreviousDestination = existsSync(destination);
				if (hasPreviousDestination) await rename(destination, displaced);
				try {
					await rename(marketplaceRoot, destination);
				} catch (error) {
					if (hasPreviousDestination) await rename(displaced, destination).catch(() => undefined);
					throw error;
				}
			}
			const state: OpenMarketplaceState = {
				schemaVersion: STATE_SCHEMA_VERSION,
				sourceId: this.sourceId,
				repository: this.repository,
				ref: this.sourceRef,
				archiveUrl: this.archiveUrl,
				marketplaceVersion: manifest.marketplaceVersion,
				discoveryVersion,
				archiveSha256,
				etag: supportsEtag ? archive.etag : undefined,
				syncedAt: this.now().toISOString(),
			};
			await this.writeState(state, temporaryRoot);
			if (discoveryVersion) await this.pruneDiscoverySnapshots(discoveryVersion);
			// presentation 中的本地图标 URL 包含绝对路径；激活后必须从正式快照目录重新解析，
			// 不能继续返回即将被 finally 删除的 temporaryRoot 路径。
			const activeSnapshot = await this.readCachedSnapshot();
			if (!activeSnapshot) throw new Error("Activated marketplace snapshot could not be read");
			return { ...activeSnapshot, stale: false };
		} finally {
			await rm(temporaryRoot, { recursive: true, force: true });
		}
	}

	/** 目标目录按即将激活的同一套校验（清单 + 全目录包）确认可用，坏目录会被替换。 */
	private async isSnapshotDirectoryUsable(
		directory: string,
		manifest: MarketplaceManifest,
		archiveSha256: string,
	): Promise<boolean> {
		try {
			const allowSourceIndex = isExpertPresetRepository(this.repository);
			const raw = await readMarketplaceManifest(directory, allowSourceIndex, archiveSha256);
			const candidate = parseMarketplaceManifest(raw);
			if (candidate.marketplaceVersion !== manifest.marketplaceVersion) return false;
			this.assertManifestCompatible(candidate);
			loadMarketplaceCatalog(directory, candidate, { allowSourceOnlyPluginAgents: allowSourceIndex });
			return true;
		} catch {
			return false;
		}
	}

	private async writeState(state: OpenMarketplaceState, temporaryRoot: string): Promise<void> {
		const temporaryStatePath = join(temporaryRoot, "state.json");
		await writeFile(temporaryStatePath, JSON.stringify(state, null, 2), "utf-8");
		await rename(temporaryStatePath, this.statePath);
	}
}

let desktopOpenMarketplaceService: OpenMarketplaceService | undefined;

export function getOpenMarketplaceService(appVersion: string): OpenMarketplaceService {
	desktopOpenMarketplaceService ??= new OpenMarketplaceService({ appVersion });
	return desktopOpenMarketplaceService;
}
