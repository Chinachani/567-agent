import type { OpenMarketplaceDiscoverySearch } from "@preload/api";
import type { McpDiscoveryQuery } from "../../../../shared/mcp-discovery";
// @vitest-environment jsdom
import type {
	LanguageState,
	InstalledPlugin,
	InstalledSkill,
	MarketplaceSource,
	OpenMarketplaceCatalog,
	OpenMarketplaceSourceSnapshot,
} from "@preload/api";
import { i18n, initI18n } from "@shared/i18n";
import { abilityUpdateCountAtom } from "@shared/store/atoms";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getDefaultStore } from "jotai";
import { expect, it, vi } from "vitest";

if (!HTMLElement.prototype.hasPointerCapture) HTMLElement.prototype.hasPointerCapture = () => false;
if (!HTMLElement.prototype.releasePointerCapture) HTMLElement.prototype.releasePointerCapture = () => {};
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => {};

async function selectFilterOption(
	user: ReturnType<typeof userEvent.setup>,
	comboboxName: string,
	optionName: string | RegExp,
): Promise<void> {
	await user.click(screen.getByRole("combobox", { name: comboboxName }));
	await user.click(await screen.findByRole("option", { name: optionName }));
}

import { resolveAbilityDetailContent } from "../lib/ability-presentation";
import { AbilitiesPageView } from "../components/AbilitiesPageView";
import { BundleMembersSection } from "../components/detail/BundleMembersSection";
import { BundleInstallDialog } from "../components/detail/BundleInstallDialog";
import { useAbilitiesModel } from "./useAbilitiesModel";

vi.mock("@shared/components/cloud-slots", () => ({ cloudEnabled: false }));
vi.mock("@shared/tour", () => ({ CapabilitiesTour: () => null }));
vi.mock("../../settings/ai-assist", () => ({ SettingsAiAssist: () => null }));
vi.mock("../components/AbilityMcpDialogs", () => ({ AbilityMcpDialogs: () => null }));
const navigation = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigation }));
// Isolate unrelated application stores, keeping real React/Jotai/i18next and ability hooks.
vi.mock("@shared/store/atoms", async () => {
	const { atom } = await import("jotai");
	return {
		abilityUpdateCountAtom: atom(0),
		authTokenAtom: atom(null),
		languageAtom: atom("en"),
		pluginI18nByIdAtom: atom({}),
		defaultConversationCwdAtom: atom("/work"),
		pluginInputActionsAtom: atom([
			{ pluginId: "plugin-workbench", actionId: "plugin-workbench:mode", label: "Workbench" },
		]),
	};
});

it("keeps an installed plugin package icon visible while the marketplace is offline", async () => {
	const packageIcon = "vetta-plugin://feishu/versions/1.0.0/assets/icon.png?v=1.0.0";
	const plugin: InstalledPlugin = {
		id: "feishu",
		name: "Feishu",
		version: "1.0.0",
		activeVersion: "1.0.0",
		pluginApiVersion: "^2.0.0",
		entryUrl: "vetta-plugin://feishu/versions/1.0.0/mf-manifest.json",
		moduleFederation: { remoteName: "feishu", expose: "./plugin" },
		styleUrls: [],
		permissions: [],
		grantedPermissions: [],
		allowedNetworkHosts: [],
		allowedBrowserHosts: [],
		declaredCommands: [],
		grantedCommandNames: [],
		defaultLocale: "zh-CN",
		locales: {},
		enabled: true,
		required: false,
		installedAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		source: "archive",
		trustLevel: "official",
		rootPath: "C:/plugins/feishu/versions/1.0.0",
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			abilities: {
				getLedger: async () => ({}),
				listLocalPresentations: async () => ({ "plugin:feishu": { icon: packageIcon } }),
				getOpenMcpSetupStatus: async () => ({}),
				listOpenMarketplaces: async () => ({ sources: [], snapshots: [], abilities: [], failedSourceIds: [] }),
				refreshOpenMarketplaces: async () => {
					throw new Error("offline");
				},
				onOpenMarketplacesUpdated: () => () => undefined,
			},
			skills: { getMarketManifest: async () => ({}), list: async () => [] },
			plugins: { listAll: async () => [plugin] },
			mcp: { get: async () => ({ mcpServers: {} }) },
		},
	});
	initI18n();

	const { result } = renderHook(() => useAbilitiesModel({ initialScope: "mine" }));
	await waitFor(() => expect(result.current.loading).toBe(false));

	expect(result.current.items).toMatchObject([{ slug: "feishu", installed: true, icon: packageIcon }]);
});

it("opens a saved GitHub release source from Updates and checks it without installing", async () => {
	const repository = "https://github.com/org/demo";
	const inspectGitHub = vi.fn(async () => ({ repository, candidates: [] }));
	const installGitHub = vi.fn();
	const origin = {
		kind: "github-repository",
		repository,
		repositoryId: 22,
		releaseTag: "v2",
		directory: "",
		fingerprint: "a".repeat(64),
	};
	const catalog = { sources: [], snapshots: [], abilities: [], failedSourceIds: [] };
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			abilities: {
				getLedger: async () => ({ "plugin:addon": { version: "2.0.0", catalogId: "repository:22:plugin:addon", origin } }),
				listLocalPresentations: async () => ({}),
				getOpenMcpSetupStatus: async () => ({}),
				listOpenMarketplaces: async () => catalog,
				refreshOpenMarketplaces: async () => catalog,
				onOpenMarketplacesUpdated: () => () => undefined,
				inspectGitHub,
				installGitHub,
				discardGitHub: async () => {},
			},
			skills: { getMarketManifest: async () => ({}), list: async () => [] },
			plugins: {
				listAll: async () => [
					{ id: "addon", name: "Addon", activeVersion: "2.0.0", source: "remote", permissions: [], declaredCommands: [] },
				],
			},
			mcp: { get: async () => ({ mcpServers: {} }) },
		},
	});
	initI18n();
	await i18n.changeLanguage("en");
	function Page() {
		return <AbilitiesPageView model={useAbilitiesModel({ initialScope: "updates" })} />;
	}
	const view = render(<Page />);
	const button = await screen.findByRole("button", { name: "Review repository updates" });
	expect(await screen.findByText("No marketplace updates available")).toBeTruthy();
	expect(inspectGitHub).not.toHaveBeenCalled();
	await userEvent.click(button);
	await waitFor(() => expect(inspectGitHub).toHaveBeenCalledWith(expect.any(String), repository + "/releases"));
	expect(installGitHub).not.toHaveBeenCalled();
	view.unmount();
});

it("keeps bundle-only members out of discovery while preserving their details, selection and installed management", async () => {
	const repository = "https://github.com/example/market";
	const source: MarketplaceSource = {
		id: "bundle-source",
		name: "Bundles",
		type: "github",
		repository,
		archiveUrl: `${repository}/archive/main.zip`,
		ref: "main",
		enabled: true,
		builtin: false,
		autoUpdate: false,
		priority: 100,
		createdAt: "2026-08-30",
		updatedAt: "2026-08-30",
	};
	const base = {
		description: "",
		version: "2.0.0",
		configVersion: 1,
		author: "",
		license: "",
		category: "Social",
		icon: "",
		tags: [],
		origin: {
			kind: "github-marketplace" as const,
			sourceId: source.id,
			marketplace: "test",
			marketplaceVersion: "2",
			repository,
		},
	};
	const snapshot: OpenMarketplaceSourceSnapshot = {
		source,
		sourceId: source.id,
		marketplaceVersion: "2",
		repository,
		syncedAt: "2026-08-30",
		stale: false,
		abilities: [
			{
				...base,
				type: "bundle",
				slug: "research",
				name: "Research",
				listed: true,
				config: {
					members: [
						{ type: "skill", slug: "guide", name: "Guide", icon: "", version: "2.0.0", exists: true },
						{ type: "mcp", slug: "search", name: "Search", icon: "", version: "2.0.0", exists: true },
					],
				},
				detail: { i18n: { zh: { name: "调研" } } },
			},
			{
				...base,
				type: "skill",
				slug: "guide",
				name: "Guide",
				listed: false,
				config: {},
				detail: { content: "English guide", i18n: { zh: { name: "检索指南", content: "中文指南" } } },
			},
			{
				...base,
				type: "mcp",
				slug: "search",
				name: "Search",
				listed: false,
				config: {
					mcp: { command: "uvx" },
					mcp_parameters: [{ key: "TOKEN", label: "Token", secret: true, required: true }],
				},
				detail: {},
			},
		],
	};
	const catalog: OpenMarketplaceCatalog = {
		sources: [source],
		snapshots: [snapshot],
		abilities: snapshot.abilities,
		failedSourceIds: [],
	};
	let installed: Record<string, InstalledSkill> = {};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			abilities: {
				getLedger: async () => ({}),
				listLocalPresentations: async () => ({}),
				getOpenMcpSetupStatus: async () => ({}),
				listOpenMarketplaces: async () => structuredClone(catalog),
				refreshOpenMarketplaces: async () => structuredClone(catalog),
				onOpenMarketplacesUpdated: () => () => undefined,
			},
			skills: { getMarketManifest: async () => installed, list: async () => [] },
			plugins: { listAll: async () => [] },
			mcp: { get: async () => ({ mcpServers: {} }) },
		},
	});
	initI18n();
	await i18n.changeLanguage("en");
	const { result } = renderHook(() => useAbilitiesModel());
	await waitFor(() => expect(result.current.refreshing).toBe(false));
	const guideId = "github:bundle-source:skill:guide";
	const bundleId = "github:bundle-source:bundle:research";
	expect(result.current.items.filter((item) => item.fromMarket).map((item) => item.id)).toEqual([bundleId]);
	const bundle = result.current.findById(bundleId);
	if (!bundle || bundle.type !== "bundle") throw new Error("Bundle missing");
	expect(bundle.memberItems.map((item) => item.slug)).toEqual(["guide", "search"]);
	expect(bundle.memberItems[1].market?.config).toMatchObject({
		mcp_parameters: [{ key: "TOKEN", secret: true, required: true }],
	});
	const members = render(<BundleMembersSection item={bundle} />);
	await userEvent.click(screen.getByRole("button", { name: /Guide/ }));
	expect(navigation).toHaveBeenLastCalledWith({ to: "/abilities", search: { detail: guideId } });
	members.unmount();
	const confirm = vi.fn();
	const dialog = render(
		<BundleInstallDialog bundle={bundle} open onOpenChange={() => undefined} onConfirm={confirm} />,
	);
	await userEvent.click(screen.getByRole("checkbox", { name: /Search/ }));
	await userEvent.click(screen.getByRole("button", { name: /Install 1/ }));
	expect(confirm.mock.calls[0][0].map((item: { id: string }) => item.id)).toEqual([guideId]);
	dialog.unmount();
	act(() => result.current.setSearchQuery("Guide"));
	expect(result.current.items).toHaveLength(0);
	await act(async () => {
		await i18n.changeLanguage("zh");
	});
	await waitFor(() => expect(result.current.findById(guideId)?.title).toBe("检索指南"));
	expect(resolveAbilityDetailContent(result.current.findById(guideId)?.market?.detail, "zh").content).toBe("中文指南");
	await waitFor(() => expect(result.current.refreshing).toBe(false));
	installed = {
		guide: {
			name: "guide",
			version: "1.0.0",
			installedAt: "2026-08-30",
			enabled: false,
			source: "market",
			type: "skill",
		},
	};
	// Supply the stable source identity of an already installed member, as recorded before unlisting.
	window.agent567.abilities.getLedger = async () => ({
		"skill:guide": {
			type: "skill",
			version: installed.guide.version,
			configVersion: 1,
			installedAt: "2026-08-30",
			origin: base.origin,
			catalogId: guideId,
			slug: "guide",
		},
	});
	act(() => {
		result.current.setSearchQuery("");
		result.current.setScope("mine");
		result.current.refresh();
	});
	await waitFor(() =>
		expect(result.current.findById(guideId)).toMatchObject({
			id: guideId,
			installed: true,
			enabled: false,
			needsUpdate: true,
		}),
	);
	expect(result.current.items).toContainEqual(expect.objectContaining({ id: guideId, enabled: false }));
	act(() => result.current.setScope("discover"));
	expect(result.current.items.filter((item) => item.fromMarket).map((item) => item.id)).toEqual([bundleId]);
	// Independently listing the same package changes visibility, not its catalog identity.
	snapshot.abilities = snapshot.abilities.map((item) => (item.slug === "guide" ? { ...item, listed: true } : item));
	act(() => result.current.refresh());
	await waitFor(() => expect(result.current.items.some((item) => item.id === guideId)).toBe(true));
	expect(result.current.findById(guideId)).toMatchObject({ installed: true, enabled: false, needsUpdate: true });
	act(() => result.current.setScope("updates"));
	expect(result.current.items.map((item) => item.id)).toEqual([guideId]);
	expect(result.current.updateItems.map((item) => item.id)).toEqual([guideId]);
	const store = getDefaultStore();
	await waitFor(() => expect(store.get(abilityUpdateCountAtom)).toBe(1));
	act(() => result.current.setSearchQuery("no match"));
	expect(result.current.items).toHaveLength(0);
	expect(store.get(abilityUpdateCountAtom)).toBe(1);
	act(() => result.current.setSearchQuery(""));
	const refreshMarket = vi.spyOn(window.agent567.abilities, "refreshOpenMarketplaces");
	window.agent567.abilities.installOpenAbility = vi.fn(async () => {
		installed = { guide: { ...installed.guide, version: "2.0.0" } };
	});
	const updatesView = render(<AbilitiesPageView model={result.current} />);
	await userEvent.click(screen.getByRole("button", { name: "全部更新" }));
	await waitFor(() => expect(store.get(abilityUpdateCountAtom)).toBe(0));
	expect(result.current.updateItems).toHaveLength(0);
	expect(window.agent567.abilities.installOpenAbility).toHaveBeenCalledWith("skill", "guide", source.id);
	expect(refreshMarket).not.toHaveBeenCalled();
	updatesView.unmount();
	await act(async () => {
		await i18n.changeLanguage("en");
	});
});

it("follows the application language broadcast for cached GitHub names, descriptions, groups, search and details", async () => {
	const repository = "https://github.com/example/abilities";
	const source: MarketplaceSource = {
		id: "official",
		name: "Official",
		type: "github",
		repository,
		archiveUrl: `${repository}/archive/refs/heads/main.zip`,
		ref: "main",
		enabled: true,
		builtin: true,
		autoUpdate: false,
		priority: 100,
		createdAt: "2026-08-30T00:00:00.000Z",
		updatedAt: "2026-08-30T00:00:00.000Z",
	};
	const snapshot: OpenMarketplaceSourceSnapshot = {
		source,
		sourceId: source.id,
		marketplaceVersion: "2026.08.30",
		repository,
		stale: false,
		syncedAt: source.updatedAt,
		abilities: [
			{
				type: "mcp",
				slug: "xiaohongshu-mcp",
				name: "Xiaohongshu MCP",
				description: "Search social content",
				version: "1.0.0",
				configVersion: 1,
				license: "",
				author: "",
				icon: "",
				category: "Social",
				tags: [],
				categoryI18n: { "zh-CN": "社交", en: "Social" },
				config: { mcp: { type: "http", url: "https://example.com/mcp" } },
				origin: {
					kind: "github-marketplace",
					sourceId: source.id,
					marketplace: "example-marketplace",
					marketplaceVersion: "2026.08.30",
					repository,
				},
				detail: {
					blocks: [{ type: "hero", title: "English detail" }],
					i18n: {
						zh: {
							name: "小红书 MCP",
							description: "搜索小红书内容",
							blocks: [{ type: "hero", title: "中文详情" }],
						},
					},
				},
			},
		],
	};
	const listOpenMarketplaces = async (): Promise<OpenMarketplaceCatalog> => {
		return { sources: [source], snapshots: [snapshot], abilities: snapshot.abilities, failedSourceIds: [] };
	};
	const refreshOpenMarketplaces = vi.fn(async () => {
		throw new Error("offline");
	});
	let languageChanged!: (state: LanguageState) => void;
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			i18n: {
				initialState: { preference: "en", language: "en" },
				onLanguageChanged: (listener: typeof languageChanged) => {
					languageChanged = listener;
					return () => undefined;
				},
			},
			abilities: {
				getLedger: async () => ({}),
				listLocalPresentations: async () => ({}),
				getOpenMcpSetupStatus: async () => ({}),
				listOpenMarketplaces,
				refreshOpenMarketplaces,
				onOpenMarketplacesUpdated: () => () => undefined,
			},
			skills: { getMarketManifest: async () => ({}), list: async () => [] },
			plugins: { listAll: async () => [] },
			mcp: { get: async () => ({ mcpServers: {} }) },
		},
	});
	initI18n();
	const { result } = renderHook(() => useAbilitiesModel());
	await waitFor(() => expect(result.current.refreshing).toBe(false));
	const itemId = "github:official:mcp:xiaohongshu-mcp";
	expect(result.current.findById(itemId)).toMatchObject({
		title: "Xiaohongshu MCP",
		description: "Search social content",
	});
	const categoryIds = result.current.groups.map((group) => group.category);
	render(<AbilitiesPageView model={result.current} categorized={true} />);
	expect(screen.getByRole("heading", { name: "Social" })).toBeTruthy();
	act(() => result.current.setSearchQuery("小红书"));
	expect(result.current.items).toHaveLength(0);

	act(() => languageChanged({ preference: "zh", language: "zh" }));
	await waitFor(() =>
		expect(result.current.items).toMatchObject([{ id: itemId, title: "小红书 MCP", description: "搜索小红书内容" }]),
	);
	expect(screen.getByRole("heading", { name: "社交" })).toBeTruthy();
	expect(result.current.findById(itemId)?.category).toBe("Social");
	let item = result.current.findById(itemId);
	expect(resolveAbilityDetailContent(item?.detail ?? item?.market?.detail, i18n.language)).toMatchObject({
		name: "小红书 MCP",
		description: "搜索小红书内容",
		blocks: [{ type: "hero", title: "中文详情" }],
	});
	await waitFor(() => expect(result.current.refreshing).toBe(false));

	act(() => languageChanged({ preference: "en", language: "en" }));
	await waitFor(() => expect(result.current.items).toHaveLength(0));
	expect(screen.getByRole("heading", { name: "Social" })).toBeTruthy();
	act(() => result.current.setSearchQuery("social content"));
	expect(result.current.items).toMatchObject([
		{ id: itemId, title: "Xiaohongshu MCP", description: "Search social content" },
	]);
	item = result.current.findById(itemId);
	expect(resolveAbilityDetailContent(item?.detail ?? item?.market?.detail, i18n.language).blocks).toEqual([
		{ type: "hero", title: "English detail" },
	]);
	await waitFor(() => expect(result.current.refreshing).toBe(false));
	act(() => languageChanged({ preference: "system", language: "zh" }));
	await waitFor(() => expect(result.current.findById(itemId)?.title).toBe("小红书 MCP"));
	await waitFor(() => expect(result.current.refreshing).toBe(false));
	expect(refreshOpenMarketplaces).not.toHaveBeenCalled();
	act(() => result.current.setSearchQuery(""));
	expect(result.current.groups.map((group) => group.category)).toEqual(categoryIds);
});

it("seeds the search keyword from an external deep link and lets the page take over afterwards", async () => {
	const repository = "https://github.com/example/deeplink";
	const source: MarketplaceSource = {
		id: "deeplink",
		name: "Deeplink",
		type: "github",
		repository,
		archiveUrl: `${repository}/archive/main.zip`,
		ref: "main",
		enabled: true,
		builtin: false,
		autoUpdate: false,
		priority: 100,
		createdAt: "2026-08-30T00:00:00.000Z",
		updatedAt: "2026-08-30T00:00:00.000Z",
	};
	const base = {
		type: "mcp" as const,
		description: "",
		version: "1.0.0",
		configVersion: 1,
		author: "",
		license: "",
		category: "Social",
		icon: "",
		tags: [],
		config: { mcp: { type: "http" as const, url: "https://example.com/mcp" } },
		origin: {
			kind: "github-marketplace" as const,
			sourceId: source.id,
			marketplace: "deeplink",
			marketplaceVersion: "1",
			repository,
		},
		detail: {},
	};
	const snapshot: OpenMarketplaceSourceSnapshot = {
		source,
		sourceId: source.id,
		marketplaceVersion: "1",
		repository,
		syncedAt: source.updatedAt,
		stale: false,
		abilities: [
			{ ...base, slug: "notion-mcp", name: "Notion" },
			{ ...base, slug: "figma-mcp", name: "Figma" },
		],
	};
	const catalog: OpenMarketplaceCatalog = {
		sources: [source],
		snapshots: [snapshot],
		abilities: snapshot.abilities,
		failedSourceIds: [],
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			abilities: {
				getLedger: async () => ({}),
				listLocalPresentations: async () => ({}),
				getOpenMcpSetupStatus: async () => ({}),
				listOpenMarketplaces: async () => structuredClone(catalog),
				refreshOpenMarketplaces: async () => structuredClone(catalog),
				onOpenMarketplacesUpdated: () => () => undefined,
			},
			skills: { getMarketManifest: async () => ({}), list: async () => [] },
			plugins: { listAll: async () => [] },
			mcp: { get: async () => ({ mcpServers: {} }) },
		},
	});
	initI18n();
	await i18n.changeLanguage("en");

	const { result } = renderHook(() => useAbilitiesModel({ initialSearchQuery: "Notion" }));
	await waitFor(() => expect(result.current.refreshing).toBe(false));
	expect(result.current.searchQuery).toBe("Notion");
	await waitFor(() => expect(result.current.items.map((item) => item.title)).toEqual(["Notion"]));

	// 播种之后由页面状态接管：清空搜索框应恢复整表，而不是被 URL 值粘住。
	act(() => result.current.setSearchQuery(""));
	await waitFor(() => expect(result.current.items.map((item) => item.title).sort()).toEqual(["Figma", "Notion"]));

	// 未带 q 的深链不应残留上一次的搜索词。
	const plain = renderHook(() => useAbilitiesModel());
	await waitFor(() => expect(plain.result.current.refreshing).toBe(false));
	expect(plain.result.current.searchQuery).toBe("");
	// 缺省仍落在「发现」。
	expect(plain.result.current.scope).toBe("discover");

	// Command Menu 里列出的都是已装能力，深链要能直接落到「我的」分区。
	const mine = renderHook(() => useAbilitiesModel({ initialSearchQuery: "Notion", initialScope: "mine" }));
	await waitFor(() => expect(mine.result.current.refreshing).toBe(false));
	expect(mine.result.current.scope).toBe("mine");
});

it("groups abilities by category by default while preserving both rows", async () => {
	const repository = "https://github.com/example/flat";
	const source: MarketplaceSource = {
		id: "flat-source",
		name: "Flat",
		type: "github",
		repository,
		archiveUrl: `${repository}/archive/main.zip`,
		ref: "main",
		enabled: true,
		builtin: false,
		autoUpdate: false,
		priority: 100,
		createdAt: "2026-08-30T00:00:00.000Z",
		updatedAt: "2026-08-30T00:00:00.000Z",
	};
	const snapshot: OpenMarketplaceSourceSnapshot = {
		source,
		sourceId: source.id,
		marketplaceVersion: "1",
		repository,
		syncedAt: source.updatedAt,
		stale: false,
		abilities: [
			{
				type: "skill",
				slug: "skill-a",
				name: "Skill A",
				description: "",
				icon: "",
				version: "1.0.0",
				configVersion: 1,
				author: "",
				license: "",
				category: "CategoryA",
				tags: [],
				config: {},
				detail: {},
				origin: {
					kind: "github-marketplace",
					sourceId: source.id,
					marketplace: "flat",
					marketplaceVersion: "1",
					repository,
				},
			},
			{
				type: "skill",
				slug: "skill-b",
				name: "Skill B",
				description: "",
				icon: "",
				version: "1.0.0",
				configVersion: 1,
				author: "",
				license: "",
				category: "CategoryB",
				tags: [],
				config: {},
				detail: {},
				origin: {
					kind: "github-marketplace",
					sourceId: source.id,
					marketplace: "flat",
					marketplaceVersion: "1",
					repository,
				},
			},
		],
	};
	const catalog: OpenMarketplaceCatalog = {
		sources: [source],
		snapshots: [snapshot],
		abilities: snapshot.abilities,
		failedSourceIds: [],
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			abilities: {
				getLedger: async () => ({}),
				listLocalPresentations: async () => ({}),
				getOpenMcpSetupStatus: async () => ({}),
				listOpenMarketplaces: async () => structuredClone(catalog),
				refreshOpenMarketplaces: async () => structuredClone(catalog),
				onOpenMarketplacesUpdated: () => () => undefined,
			},
			skills: { getMarketManifest: async () => ({}), list: async () => [] },
			plugins: { listAll: async () => [] },
			mcp: { get: async () => ({ mcpServers: {} }) },
		},
	});
	initI18n();
	const { result } = renderHook(() => useAbilitiesModel());
	await waitFor(() => expect(result.current.refreshing).toBe(false));
	const view = render(<AbilitiesPageView model={result.current} />);
	expect(screen.getByRole("heading", { name: "categorya" })).toBeTruthy();
	expect(screen.getByRole("heading", { name: "categoryb" })).toBeTruthy();
	expect(screen.getByRole("button", { name: "View Skill A details" })).toBeTruthy();
	expect(screen.getByRole("button", { name: "View Skill B details" })).toBeTruthy();
	await userEvent.click(screen.getByRole("button", { name: "categoryb" }));
	view.rerender(<AbilitiesPageView model={result.current} />);
	expect(screen.getByRole("button", { name: "categoryb", pressed: true })).toBeTruthy();
	expect(screen.queryByRole("button", { name: "View Skill A details" })).toBeNull();
	await userEvent.click(screen.getByRole("button", { name: "All categories" }));
	view.rerender(<AbilitiesPageView model={result.current} />);
	expect(screen.getByRole("button", { name: "View Skill A details" })).toBeTruthy();
	await userEvent.click(screen.getByRole("button", { name: "Make my plugin" }));
	expect(await screen.findByRole("textbox", { name: /Plugin name/ })).toBeTruthy();
	await userEvent.click(screen.getByText("How do I export and publish?"));
	expect(screen.getByText(/Find the .567plugin file/)).toBeTruthy();
	expect(screen.getByText(/Attach the package to a GitHub Release/)).toBeTruthy();
	await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
	await userEvent.click(screen.getByRole("button", { name: "Add ability" }));
	await userEvent.click(await screen.findByRole("menuitem", { name: /Install from GitHub/ }));
	expect(await screen.findByRole("textbox", { name: "GitHub address" })).toBeTruthy();
	view.unmount();
});

it("refreshes discovery, hides empty filter options, merges aliases and exposes safety information", async () => {
	const repository = "https://github.com/example/discovery";
	const source: MarketplaceSource = {
		id: "discovery",
		name: "Discovery",
		type: "github",
		repository,
		archiveUrl: `${repository}/archive/main.zip`,
		ref: "main",
		enabled: true,
		builtin: false,
		autoUpdate: true,
		priority: 100,
		createdAt: "2026-10-04",
		updatedAt: "2026-10-04",
	};
	const base = {
		type: "mcp" as const,
		description: "SQL storage",
		version: "1",
		configVersion: 1,
		author: "",
		license: "",
		icon: "",
		tags: [],
		config: {},
		detail: {},
		origin: {
			kind: "github-marketplace" as const,
			sourceId: source.id,
			marketplace: "demo",
			marketplaceVersion: "1",
			repository,
		},
		categoryI18n: { en: "Data and databases", zh: "数据与数据库" },
	};
	const snapshot: OpenMarketplaceSourceSnapshot = {
		source,
		sourceId: source.id,
		marketplaceVersion: "1",
		repository,
		syncedAt: source.updatedAt,
		stale: false,
		abilities: [
			{
				...base,
				slug: "postgres",
				name: "Postgres",
				category: "Database",
				config: { mcp: { type: "http", url: "https://example.com/mcp" } },
			},
			{
				...base,
				slug: "sqlite",
				name: "SQLite",
				category: "data-databases",
				installable: false,
				reviewStatus: "unreviewed",
				classificationSource: "automatic",
			},
		],
	};
	const catalog: OpenMarketplaceCatalog = {
		sources: [source],
		snapshots: [snapshot],
		abilities: snapshot.abilities,
		failedSourceIds: [],
	};
	const refresh = vi.fn(async () => structuredClone(catalog));
	const setMcp = vi.fn();
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			abilities: {
				getLedger: async () => ({
					"mcp:postgres": { type: "mcp", version: "1", configVersion: 1, origin: base.origin },
				}),
				listLocalPresentations: async () => ({}),
				getOpenMcpSetupStatus: async () => ({}),
				listOpenMarketplaces: async () => structuredClone(catalog),
				refreshOpenMarketplaces: refresh,
				onOpenMarketplacesUpdated: () => () => undefined,
			},
			skills: { getMarketManifest: async () => ({}), list: async () => [] },
			plugins: { listAll: async () => [] },
			mcp: {
				get: async () => ({ mcpServers: { postgres: { type: "http", url: "https://example.com/mcp" } } }),
				set: setMcp,
			},
		},
	});
	initI18n();
	await i18n.changeLanguage("en");
	function Page() {
		return <AbilitiesPageView model={useAbilitiesModel()} />;
	}
	render(<Page />);
	await waitFor(() => expect(screen.getByRole("button", { name: "View SQLite details" })).toBeTruthy());
	const user = userEvent.setup();
	await user.click(screen.getByRole("button", { name: "Refresh" }));
	await waitFor(() => expect(refresh).toHaveBeenCalled());
	expect(screen.queryByText("Explore the marketplace")).toBeNull();
	expect(screen.queryByRole("combobox", { name: "Filter abilities by type" })).toBeNull();
	await user.click(screen.getByRole("button", { name: "Filter" }));
	const typeSelect = screen.getByRole("combobox", { name: "Filter abilities by type" });
	await user.click(typeSelect);
	expect(screen.getAllByRole("option")).toHaveLength(2);
	await user.keyboard("{Escape}");
	const categorySelect = screen.getByRole("combobox", { name: "Filter abilities by category" });
	await user.click(categorySelect);
	expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
		"All categories",
		"Data and databases",
	]);
	await user.keyboard("{Escape}");
	expect(screen.getByRole("button", { name: "View Postgres details" })).toBeTruthy();
	expect(screen.getByRole("button", { name: "View SQLite details" })).toBeTruthy();
	await selectFilterOption(user, "Filter abilities by type", "MCP");
	await selectFilterOption(user, "Filter abilities by category", "Data and databases");
	await user.type(screen.getByRole("textbox", { name: "Search abilities" }), "sqlite");
	expect(screen.queryByRole("button", { name: "View Postgres details" })).toBeNull();
	expect(screen.getByText("Unreviewed · Safety unknown")).toBeTruthy();
	await user.clear(screen.getByRole("textbox", { name: "Search abilities" }));
	await user.click(screen.getByRole("button", { name: "Personal" }));
	expect(screen.getByRole("button", { name: "View Postgres details" })).toBeTruthy();
	expect(screen.queryByRole("button", { name: "View SQLite details" })).toBeNull();
	await user.click(screen.getByRole("button", { name: "Updates" }));
	expect(refresh).toHaveBeenCalledOnce();
	expect(screen.getByText("No updates available")).toBeTruthy();
	refresh.mockRejectedValueOnce(new Error("Offline"));
	await user.click(screen.getByRole("button", { name: "Check for updates" }));
	expect(await screen.findByText("Some sources could not be checked")).toBeTruthy();
	let finishCheck!: (updatedCatalog: OpenMarketplaceCatalog) => void;
	refresh.mockImplementationOnce(() => new Promise((resolve) => { finishCheck = resolve; }));
	await user.click(screen.getByRole("button", { name: "Check for updates" }));
	expect((screen.getByRole("button", { name: "Checking for updates…" }) as HTMLButtonElement).disabled).toBe(true);
	const newerCatalog = structuredClone(catalog);
	newerCatalog.snapshots[0].abilities[0].configVersion = 2;
	await act(async () => finishCheck(newerCatalog));
	expect(await screen.findByRole("button", { name: "View Postgres details" })).toBeTruthy();
	expect(screen.getByText("1 available")).toBeTruthy();
	expect(setMcp).not.toHaveBeenCalled();
});

it("searches unloaded MCP ranges with progress, filters, paging and retry without admitting late results or installation", async () => {
	const repository = "https://github.com/Chinachani/567-agent-marketplace";
	const source: MarketplaceSource = {
		id: "v2",
		name: "Official",
		type: "github",
		repository,
		archiveUrl: `${repository}/archive/main.zip`,
		ref: "main",
		enabled: true,
		builtin: true,
		autoUpdate: false,
		priority: 0,
		createdAt: "2026-11-03",
		updatedAt: "2026-11-03",
	};
	const facets = {
		tags: { cad: 65 },
		runtimeMode: { stdio: 65 },
		platforms: { linux: 65 },
		permissionScopes: { unknown: 65 },
		authentication: { "future-auth": 65 },
		publisherType: { unknown: 65 },
	};
	const snapshot: OpenMarketplaceSourceSnapshot = {
		source,
		sourceId: "v2",
		repository,
		marketplaceVersion: "1",
		syncedAt: "2026-11-03",
		stale: false,
		abilities: [],
		discovery: {
			protocol: 2,
			revision: "a".repeat(40),
			version: "v2",
			total: 65,
			loaded: 0,
			failedShards: 0,
			invalidRecords: 0,
			syncing: false,
			categories: { "cad-3d": { recordCount: 65, facets } },
		},
	};
	const catalog = { sources: [source], snapshots: [snapshot], abilities: [], failedSourceIds: [] };
	const listeners = new Set<(result: OpenMarketplaceDiscoverySearch) => void>();
	const requests: Array<{
		id: string;
		query: McpDiscoveryQuery;
		resolve: (result: OpenMarketplaceDiscoverySearch) => void;
	}> = [];
	const cancelled = vi.fn(async () => {});
	const search = vi.fn(
		(id: string, _source: string, query: McpDiscoveryQuery) =>
			new Promise<OpenMarketplaceDiscoverySearch>((resolve) => requests.push({ id, query, resolve })),
	);
	const install = vi.fn();
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			abilities: {
				getLedger: async () => ({}),
				listLocalPresentations: async () => ({}),
				getOpenMcpSetupStatus: async () => ({}),
				listOpenMarketplaces: async () => catalog,
				refreshOpenMarketplaces: async () => catalog,
				onOpenMarketplacesUpdated: () => () => {},
				searchDiscovery: search,
				cancelDiscoverySearch: cancelled,
				onDiscoverySearchUpdated: (listener: (result: OpenMarketplaceDiscoverySearch) => void) => {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				installOpenAbility: install,
			},
			skills: { getMarketManifest: async () => ({}), list: async () => [] },
			plugins: { listAll: async () => [] },
			mcp: { get: async () => ({ mcpServers: {} }) },
		},
	});
	initI18n();
	await i18n.changeLanguage("en");
	function Page() {
		return <AbilitiesPageView model={useAbilitiesModel()} />;
	}
	const view = render(<Page />);
	const user = userEvent.setup();
	await waitFor(() => expect(requests).toHaveLength(1));
	expect(screen.getByText("0 found · Searching")).toBeTruthy();
	const event = (index: number, name: string, complete = false, failed = false): OpenMarketplaceDiscoverySearch => ({
		requestId: requests[index].id,
		sourceId: "v2",
		abilities: [
			{
				type: "mcp",
				slug: "needle",
				name,
				description: "中文摘要",
				version: "1",
				configVersion: 1,
				license: "",
				author: "",
				icon: "",
				category: "cad-3d",
				tags: ["cad"],
				detail: {},
				config: {},
				installable: false,
				reviewStatus: "unreviewed",
				detailDeferred: true,
				mcpMetadata: {
					installable: false,
					runtimeMode: "stdio",
					platforms: ["linux"],
					permissionScopes: ["unknown"],
					authentication: "future-auth",
					publisherType: "unknown",
				},
				discoveryReference: {
					revision: "a".repeat(40),
					category: "cad-3d",
					searchPath: "v2/search/mcp-cad-3d-000001.json",
				},
				origin: {
					kind: "github-marketplace",
					sourceId: "v2",
					repository,
					marketplace: "MCP",
					marketplaceVersion: "v2",
				},
			},
		],
		progress: {
			revision: "a".repeat(40),
			version: "v2",
			matched: 65,
			scanned: complete ? 65 : 10,
			total: 65,
			complete,
			running: !complete && !failed,
			failures: failed ? [{ path: "later-page", code: "network" }] : [],
		},
	});
	await user.type(screen.getByRole("textbox", { name: "Search abilities" }), "needle");
	await waitFor(() => expect(requests.at(-1)?.query.keyword).toBe("needle"));
	const current = requests.length - 1;
	await act(async () => {
		requests[0].resolve(event(0, "Old result", true));
		for (const listener of listeners) listener(event(current, "中文匹配"));
	});
	expect(screen.queryByText("Old result")).toBeNull();
	expect(screen.getByText("中文匹配")).toBeTruthy();
	expect(screen.getByText("65 found · Searching")).toBeTruthy();
	await act(async () => requests[current].resolve(event(current, "中文匹配", false, true)));
	await user.click(screen.getByRole("button", { name: "Retry incomplete ranges" }));
	await waitFor(() => expect(requests.length).toBeGreaterThan(current + 1));
	const retry = requests.length - 1;
	await act(async () => requests[retry].resolve(event(retry, "中文匹配", true)));
	expect(screen.getByText("65 found · Search complete")).toBeTruthy();
	expect(screen.queryByText(/Checked ranges/)).toBeNull();
	await user.click(screen.getByRole("button", { name: "Next page" }));
	expect(screen.getByText("Loading page 2")).toBeTruthy();
	expect(screen.getByText("Page 1")).toBeTruthy();
	expect(screen.getByText("中文匹配")).toBeTruthy();
	expect(screen.queryByText(/· Searching/)).toBeNull();
	expect(screen.getByRole<HTMLButtonElement>("button", { name: "Next page" }).disabled).toBe(true);
	await waitFor(() => expect(requests.at(-1)?.query.offset).toBe(60));
	const pageTwo = requests.length - 1;
	await user.click(screen.getByRole("button", { name: "Cancel" }));
	expect(cancelled).toHaveBeenCalledWith(requests[pageTwo].id);
	expect(screen.getByText("Page 2 loading cancelled. The current page is still shown.")).toBeTruthy();
	expect(screen.getByText("Page 1")).toBeTruthy();
	expect(screen.getByText("中文匹配")).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "Retry page 2" }));
	await waitFor(() => expect(requests.length).toBeGreaterThan(pageTwo + 1));
	const failedPage = requests.length - 1;
	expect(requests[failedPage].query.offset).toBe(60);
	await act(async () => requests[failedPage].resolve(event(failedPage, "Incomplete page two", false, true)));
	expect(screen.getByText("Could not load page 2. The current page is still shown.")).toBeTruthy();
	expect(screen.getByText("Page 1")).toBeTruthy();
	expect(screen.getByText("中文匹配")).toBeTruthy();
	expect(screen.queryByText("Incomplete page two")).toBeNull();
	await user.click(screen.getByRole("button", { name: "Retry page 2" }));
	await waitFor(() => expect(requests.length).toBeGreaterThan(failedPage + 1));
	const recoveredPage = requests.length - 1;
	expect(requests[recoveredPage].query.offset).toBe(60);
	await act(async () => requests[recoveredPage].resolve(event(recoveredPage, "Page two", true)));
	expect(screen.queryByText("中文匹配")).toBeNull();
	expect(screen.getByText("Page two")).toBeTruthy();
	expect(screen.queryByText("Loading page 2")).toBeNull();
	expect(screen.getByText("Page 2")).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "View details" }));
	expect(install).not.toHaveBeenCalled();
	await user.click(screen.getByRole("button", { name: "Filter" }));
	await selectFilterOption(user, "Authentication", "future-auth");
	await waitFor(() =>
		expect(requests.at(-1)?.query).toMatchObject({ offset: 0, filters: { authentication: ["future-auth"] } }),
	);
	await user.click(screen.getByRole("combobox", { name: "Permission scope" }));
	expect(screen.getAllByRole("option", { name: "Unknown" }).length).toBeGreaterThan(0);
	await user.keyboard("{Escape}");
	view.unmount();
	expect(cancelled).toHaveBeenCalledWith(requests.at(-1)?.id);
	expect(listeners.size).toBe(0);
});
