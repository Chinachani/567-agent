import { createHash } from "node:crypto";
import { join } from "node:path";
import type {
	AddMarketplaceSourceInput,
	MarketplaceSource,
	OpenMarketplaceAbility,
	OpenMarketplaceCatalog,
	OpenMarketplaceDiscoverySearch,
	OpenMarketplaceMcpRuntimeProgress,
	OpenMarketplacePreparedMcp,
	OpenMarketplaceSnapshot,
	OpenMarketplaceSourceSnapshot,
	UpdateMarketplaceSourceInput,
} from "../../../preload/api-types/abilities.js";
import type { McpDiscoveryQuery, McpDiscoveryReference } from "../../../shared/mcp-discovery.js";
import type { AgentPresetPackage } from "../../agent-teams/plugin-agent-presets.js";
import { getApplicationCacheService } from "../../cache/application-cache-service.js";
import { getAppLogger } from "../../logger.js";
import {
	type GitHubMarketplaceCredentialStore,
	getGitHubMarketplaceCredentialStore,
} from "./github-marketplace-credentials.js";
import { MarketplaceSourceStore } from "./marketplace-source-store.js";
import { DEFAULT_MARKETPLACE_SOURCE_ID, isExpertPresetRepository } from "./official-marketplace-source.js";
import { migrateMarketplaceCache, OpenMarketplaceService } from "./open-marketplace-service.js";

const log = getAppLogger("open-marketplace");

interface MarketplaceWorker {
	searchDiscovery?(
		requestId: string,
		query: McpDiscoveryQuery,
		signal: AbortSignal,
		update: (result: OpenMarketplaceDiscoverySearch) => void,
	): Promise<OpenMarketplaceDiscoverySearch>;
	getDiscoveryDetail?(
		slug: string,
		version: string,
		reference?: McpDiscoveryReference,
	): Promise<OpenMarketplaceAbility>;
	list(): Promise<OpenMarketplaceSnapshot>;
	listCached(): Promise<OpenMarketplaceSnapshot>;
	refresh(): Promise<OpenMarketplaceSnapshot>;
	install(type: "skill" | "plugin", slug: string): Promise<void>;
	prepareMcp(
		slug: string,
		onProgress?: (progress: OpenMarketplaceMcpRuntimeProgress) => void,
	): Promise<OpenMarketplacePreparedMcp>;
	mcpSetupStatus(): Promise<Record<string, boolean>>;
	listExpertPresetPackages?(): Promise<AgentPresetPackage[]>;
}

type MarketplaceWorkerFactory = (
	source: MarketplaceSource,
	cacheRoot: string,
	onBackgroundUpdate: () => void,
) => MarketplaceWorker;

export interface OpenMarketplaceManagerOptions {
	appVersion: string;
	store?: MarketplaceSourceStore;
	cacheRoot?: string;
	workerFactory?: MarketplaceWorkerFactory;
	credentialStore?: GitHubMarketplaceCredentialStore;
}

export class OpenMarketplaceManager {
	private readonly store: MarketplaceSourceStore;
	private readonly cacheRoot: string;
	private readonly workerFactory: MarketplaceWorkerFactory;
	private readonly credentialStore: GitHubMarketplaceCredentialStore;
	private readonly workers = new Map<string, { fingerprint: string; worker: MarketplaceWorker }>();
	private readonly searches = new Map<string, Set<AbortController>>();
	private readonly updateListeners = new Set<(sourceId: string) => void>();

	constructor(options: OpenMarketplaceManagerOptions) {
		const marketplaceCache = getApplicationCacheService().namespace("marketplace");
		this.store = options.store ?? new MarketplaceSourceStore();
		this.credentialStore = options.credentialStore ?? getGitHubMarketplaceCredentialStore();
		this.cacheRoot = options.cacheRoot ?? marketplaceCache.rootDir;
		this.workerFactory =
			options.workerFactory ??
			((source, cacheRoot, onBackgroundUpdate) => {
				const storageId = this.store.storageId(source);
				return new OpenMarketplaceService({
					runtimeSourceId: storageId,
					rootDir: cacheRoot,
					sourceId: source.id,
					sourceRef: source.ref,
					repository: source.repository,
					archiveUrl: source.archiveUrl,
					getAccessToken: () => this.credentialStore.get(storageId),
					appVersion: options.appVersion,
					onBackgroundUpdate,
					createTemporaryDirectory: options.cacheRoot
						? undefined
						: () => marketplaceCache.createTemporaryDirectory("sync"),
				});
			});
	}

	subscribeToUpdates(listener: (sourceId: string) => void): () => void {
		this.updateListeners.add(listener);
		return () => this.updateListeners.delete(listener);
	}

	listSources(): MarketplaceSource[] {
		return this.store.list().map((source) => this.withCredentialState(source));
	}

	addSource(input: AddMarketplaceSourceInput): MarketplaceSource {
		const source = this.store.add(input);
		try {
			if (input.credential?.trim()) this.credentialStore.set(source.id, input.credential);
			this.notifySourceUpdated(source.id);
			return this.withCredentialState(source);
		} catch (error) {
			this.store.remove(source.id);
			throw error;
		}
	}

	updateSource(id: string, input: UpdateMarketplaceSourceInput): MarketplaceSource {
		// workerFor replaces workers only when their cache identity changes, preserving in-flight syncs.
		const source = this.store.update(this.requireSource(id).id, input);
		id = source.id;
		this.cancelSearches(id);
		this.notifySourceUpdated(id);
		if (input.credential?.trim()) this.credentialStore.set(this.store.storageId(source), input.credential);
		return this.withCredentialState(source);
	}

	removeSource(id: string): void {
		const current = this.store.resolve(id);
		if (!current) return;
		this.store.remove(current.id);
		this.cancelSearches(id);
		this.workers.delete(id);
		this.credentialStore.remove(id);
		this.notifySourceUpdated(id);
	}

	clearSourceCredential(id: string): void {
		const source = this.requireSource(id);
		this.credentialStore.remove(this.store.storageId(source));
		this.notifySourceUpdated(source.id);
	}

	async list(): Promise<OpenMarketplaceCatalog> {
		return this.collect(false);
	}

	async refresh(): Promise<OpenMarketplaceCatalog> {
		const catalog = await this.collect(true);
		for (const snapshot of catalog.snapshots) this.notifySourceUpdated(snapshot.sourceId);
		return catalog;
	}

	async listSource(id: string, forceRefresh = false): Promise<OpenMarketplaceSourceSnapshot> {
		const source = this.requireSource(id);
		const worker = this.workerFor(source);
		const snapshot = forceRefresh
			? await worker.refresh()
			: source.autoUpdate
				? await worker.list()
				: await worker.listCached();
		return { ...snapshot, source: this.withCredentialState(source) };
	}

	async refreshSource(id: string): Promise<OpenMarketplaceSourceSnapshot> {
		const snapshot = await this.listSource(id, true);
		this.notifySourceUpdated(snapshot.source.id);
		return snapshot;
	}

	private notifySourceUpdated(sourceId: string): void {
		for (const listener of this.updateListeners) listener(sourceId);
	}

	async install(type: "skill" | "plugin", slug: string, sourceId?: string): Promise<void> {
		const source = this.requireSource(sourceId);
		if (!source.enabled) throw new Error(`Marketplace source is disabled: ${sourceId}`);
		await this.workerFor(source).install(type, slug);
	}

	async getDiscoveryDetail(
		sourceId: string,
		slug: string,
		version: string,
		reference?: McpDiscoveryReference,
	): Promise<OpenMarketplaceAbility> {
		const source = this.requireSource(sourceId);
		if (!source.enabled) throw new Error("Marketplace source is disabled");
		const worker = this.workerFor(source);
		if (!worker.getDiscoveryDetail) throw new Error("Discovery details are unavailable");
		return worker.getDiscoveryDetail(slug, version, reference);
	}

	private cancelSearches(sourceId: string): void {
		for (const controller of this.searches.get(sourceId) ?? []) controller.abort();
		this.searches.delete(sourceId);
	}
	async searchDiscovery(
		requestId: string,
		sourceId: string,
		query: McpDiscoveryQuery,
		signal: AbortSignal,
		update: (result: OpenMarketplaceDiscoverySearch) => void,
	): Promise<OpenMarketplaceDiscoverySearch> {
		const source = this.requireSource(sourceId);
		if (!source.enabled) throw new Error("Marketplace source is disabled");
		const worker = this.workerFor(source);
		if (!worker.searchDiscovery) throw new Error("Discovery search is unavailable");
		sourceId = source.id;
		const controller = new AbortController();
		const searches = this.searches.get(sourceId) ?? new Set<AbortController>();
		this.searches.set(sourceId, searches);
		searches.add(controller);
		const combined = AbortSignal.any([signal, controller.signal]);
		try {
			const result = await worker.searchDiscovery(requestId, query, combined, (result) => {
				combined.throwIfAborted();
				update(result);
			});
			combined.throwIfAborted();
			return result;
		} finally {
			searches.delete(controller);
			if (!searches.size && this.searches.get(sourceId) === searches) this.searches.delete(sourceId);
		}
	}

	async prepareMcp(
		slug: string,
		sourceId?: string,
		onProgress?: (progress: OpenMarketplaceMcpRuntimeProgress) => void,
	): Promise<OpenMarketplacePreparedMcp> {
		const source = this.requireSource(sourceId);
		if (!source.enabled) throw new Error(`Marketplace source is disabled: ${sourceId}`);
		const worker = this.workerFor(source);
		return onProgress ? worker.prepareMcp(slug, onProgress) : worker.prepareMcp(slug);
	}

	/**
	 * 各源里声明了安装后步骤的 MCP 能力的完成情况，键为 `sourceId:slug`。
	 * 只读本地标志文件，禁用的源直接跳过。
	 */
	async mcpSetupStatus(): Promise<Record<string, boolean>> {
		const status: Record<string, boolean> = {};
		for (const source of this.store.list()) {
			if (!source.enabled) continue;
			try {
				for (const [slug, completed] of Object.entries(await this.workerFor(source).mcpSetupStatus())) {
					status[`${source.id}:${slug}`] = completed;
				}
			} catch {
				// 单个源读不出来时保留其它源的结果
			}
		}
		return status;
	}

	async readExpertPresets(mode: "cached" | "auto" | "refresh" = "auto"): Promise<{
		source?: MarketplaceSource;
		snapshot?: OpenMarketplaceSnapshot;
		packages?: AgentPresetPackage[];
	}> {
		const source = this.store.list().find((item) => isExpertPresetRepository(item.repository));
		if (!source) return {};
		const worker = this.workerFor(source);
		const snapshot =
			!source.enabled || mode === "cached" || (mode === "auto" && !source.autoUpdate)
				? await worker.listCached()
				: mode === "refresh"
					? await worker.refresh()
					: await worker.list();
		const assertCurrentSource = () => {
			const current = this.store.list().find((item) => item.id === source.id);
			if (
				!current ||
				current.updatedAt !== source.updatedAt ||
				current.repository !== source.repository ||
				current.ref !== source.ref ||
				current.enabled !== source.enabled
			)
				throw new Error("Expert source changed during synchronization");
		};
		assertCurrentSource();
		if (!snapshot.marketplaceVersion) return { source, snapshot };
		const packages = await worker.listExpertPresetPackages?.();
		assertCurrentSource();
		return { source, snapshot, packages: packages?.map((item) => ({ ...item, enabled: source.enabled })) };
	}

	async removeMcpRuntime(slug: string, sourceId = DEFAULT_MARKETPLACE_SOURCE_ID): Promise<void> {
		const { removeOpenMarketplaceMcpRuntimeInDesktop } = await import("./open-marketplace-production.js");
		const source = this.store.resolve(sourceId);
		await removeOpenMarketplaceMcpRuntimeInDesktop(source ? this.store.storageId(source) : sourceId, slug);
	}

	private async collect(forceRefresh: boolean): Promise<OpenMarketplaceCatalog> {
		const storedSources = this.store.list();
		const sources = storedSources.map((source) => this.withCredentialState(source));
		const enabled = sources
			.filter((source) => source.enabled && !isExpertPresetRepository(source.repository))
			.sort((a, b) => a.priority - b.priority);
		const settled = await Promise.allSettled(
			enabled.map(async (source) => {
				const worker = this.workerFor(source);
				const snapshot = forceRefresh
					? await worker.refresh()
					: source.autoUpdate
						? await worker.list()
						: await worker.listCached();
				return { ...snapshot, source } satisfies OpenMarketplaceSourceSnapshot;
			}),
		);
		const snapshots: OpenMarketplaceSourceSnapshot[] = [];
		const failedSourceIds: string[] = [];
		for (const [index, result] of settled.entries()) {
			const source = enabled[index];
			if (!source) continue;
			if (result.status === "rejected") {
				log.error(
					"marketplace source collection failed",
					{
						sourceId: source.id,
						sourceName: source.name,
						repository: source.repository,
						operation: forceRefresh ? "refresh" : "list",
					},
					result.reason,
				);
				failedSourceIds.push(source.id);
				continue;
			}
			snapshots.push(result.value);
			if (result.value.error) failedSourceIds.push(source.id);
		}
		return {
			sources,
			snapshots,
			abilities: snapshots.flatMap((snapshot) => snapshot.abilities),
			failedSourceIds,
		};
	}

	private requireSource(id: string | undefined): MarketplaceSource {
		const source = this.store.resolve(id ?? DEFAULT_MARKETPLACE_SOURCE_ID);
		if (!source || (id === undefined && !source.builtin))
			throw new Error(`Marketplace source not found: ${id ?? DEFAULT_MARKETPLACE_SOURCE_ID}`);
		return source;
	}

	private withCredentialState(source: MarketplaceSource): MarketplaceSource {
		return this.credentialStore.has(this.store.storageId(source))
			? { ...source, credentialConfigured: true }
			: source;
	}

	private workerFor(source: MarketplaceSource): MarketplaceWorker {
		const fingerprint = `${source.repository}\n${source.archiveUrl}\n${source.ref}`;
		const existing = this.workers.get(source.id);
		if (existing?.fingerprint === fingerprint) return existing.worker;
		const digest = createHash("sha256").update(fingerprint).digest("hex");
		const cacheRoot = join(this.cacheRoot, source.id, digest);
		const storageId = this.store.storageId(source);
		if (storageId !== source.id) {
			migrateMarketplaceCache(join(this.cacheRoot, storageId, digest), cacheRoot, source);
		}
		const worker = this.workerFactory(source, cacheRoot, () => {
			for (const listener of this.updateListeners) listener(source.id);
		});
		this.workers.set(source.id, { fingerprint, worker });
		return worker;
	}
}

let desktopOpenMarketplaceManager: OpenMarketplaceManager | undefined;

import { isValidAppVersion } from "./marketplace-compatibility.js";

export function getOpenMarketplaceManager(appVersion: string): OpenMarketplaceManager {
	const version = isValidAppVersion(appVersion) ? appVersion : "1.0.0";
	desktopOpenMarketplaceManager ??= new OpenMarketplaceManager({ appVersion: version });
	return desktopOpenMarketplaceManager;
}
