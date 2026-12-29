import type { InstalledPlugin, SkillInfo } from "@preload/api";
import { PLUGIN_HOSTED_ROUTE_PATH } from "@shared/hosted-routes/hosted-route-descriptors";
import { isMac, isWindows } from "@shared/lib/platform";
import { getEffectiveShortcut, loadShortcutBindings } from "@shared/lib/shortcuts";
import { useShortcutScope } from "@shared/shortcuts";
import {
	commandMenuOpenAtom,
	defaultImConversationCwdAtom,
	isPersonalModeAtom,
	type openSessionFnRef,
	pluginWorkspaceViewsAtom,
	projectsAtom,
	sessionSearchFocusAtom,
	sessionsMapAtom,
} from "@shared/store/atoms";
import { authUserAtom } from "@shared/store/auth-atoms";
import { useNavigate } from "@tanstack/react-router";
import type { CommandMenuGroupView, CommandMenuViewLabels } from "@vetta-org/theme-ui/overlays";
import { atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveDesktopSessionOpenTarget } from "@/shared/session-access";
import { prefetchCommandMenuAction } from "../../../root-layout/nav-route-prefetch";
import { usePluginTextResolver } from "../../plugins/runtime/plugin-i18n";
import { useSessionSearch } from "../../project/hooks/useSessionSearch";
import { buildCommandMenuGroups, type CommandMenuGroupLabels } from "../lib/build-groups";
import { pickLatestOpenableSession } from "../lib/latest-session";
import { tokenizeCommandMenuQuery } from "../lib/match";
import { listCachedRecentSessions } from "../lib/recent-sessions";
import {
	buildInstalledAbilityEntries,
	buildMarketplaceEscapeEntry,
	buildProjectEntries,
	buildSessionEntries,
	buildSettingsEntries,
	buildWorkspaceViewEntries,
	type CommandMenuSourceLabels,
} from "../lib/sources";
import type { CommandMenuAction, CommandMenuEntry } from "../types";

/** 会话组一次最多渲染几条；后端结果远多于此，截断在进 React 之前完成。 */
const SESSION_RESULT_LIMIT = 12;

const OPEN_COMMAND_MENU_ACTION = "open-command-menu";
const OPEN_COMMAND_MENU_DEFAULT_KEY = "mod+k";
// 派生结果只随侧栏数据失效。关闭菜单后解除订阅，再次打开仍可复用最近列表。
const recentSessionsAtom = atom((get) =>
	listCachedRecentSessions(get(projectsAtom), get(defaultImConversationCwdAtom), get(sessionsMapAtom)),
);
const cachedCommandMenuSessionsAtom = atom((get) => (get(commandMenuOpenAtom) ? get(recentSessionsAtom) : []));

/**
 * 面板内用来「再按一次关闭」的组合键。必须读生效绑定而不是写死 mod+k：
 * 这个动作在设置里可改键，写死会导致改键后旧键仍能关、新键反而无效。
 * 只在面板打开过之后才去读配置，避免为一个常驻组件在启动路径上多一次 IPC。
 */
function useCommandMenuToggleKey(enabled: boolean): string {
	const [key, setKey] = useState(OPEN_COMMAND_MENU_DEFAULT_KEY);
	useEffect(() => {
		if (!enabled) return;
		let active = true;
		const apply = (bindings: Parameters<typeof getEffectiveShortcut>[1]) => {
			if (!active) return;
			setKey(getEffectiveShortcut(OPEN_COMMAND_MENU_ACTION, bindings) || OPEN_COMMAND_MENU_DEFAULT_KEY);
		};
		void loadShortcutBindings().then(apply);
		const unsubscribe = window.agent567.config.onShortcutsChanged((event) => apply(event.bindings ?? {}));
		return () => {
			active = false;
			unsubscribe();
		};
	}, [enabled]);
	return key;
}

export interface CommandMenuModel {
	readonly open: boolean;
	readonly query: string;
	readonly groups: readonly CommandMenuGroupView[];
	readonly selectedId: string | null;
	readonly labels: CommandMenuViewLabels;
	readonly suppressSelectionAnimation: boolean;
	readonly onQueryChange: (value: string) => void;
	readonly onHoverItem: (id: string) => void;
	readonly onActivateItem: (id: string) => void;
	readonly onClose: () => void;
}

/**
 * 已装能力的目录。刻意**不在面板打开时就取**，而是等到第一次有查询词：
 * 空查询态下不产生任何 IPC 是既定约束，而这两个调用虽然是本地的，也没必要
 * 为一次「按了 ⌘K 又按 esc」付出代价。取到后在本次打开期间缓存。
 */
function useInstalledAbilities(open: boolean, hasQuery: boolean) {
	const [data, setData] = useState<{ skills: SkillInfo[]; plugins: InstalledPlugin[] } | null>(null);

	useEffect(() => {
		if (!open) {
			setData(null);
			return;
		}
		if (!hasQuery || data) return;
		let active = true;
		void Promise.all([
			window.agent567.skills.list().catch(() => []),
			window.agent567.plugins.listAll().catch(() => []),
		]).then(([skills, plugins]) => {
			if (active) setData({ skills, plugins });
		});
		return () => {
			active = false;
		};
	}, [open, hasQuery, data]);

	return data;
}

export interface UseCommandMenuModelArgs {
	readonly onOpenSession: NonNullable<typeof openSessionFnRef.current>;
}

export function useCommandMenuModel({ onOpenSession }: UseCommandMenuModelArgs): CommandMenuModel {
	const { t } = useTranslation("common");
	const { t: tSettings } = useTranslation("settings");
	const navigate = useNavigate();
	const setSearchFocus = useSetAtom(sessionSearchFocusAtom);

	const [open, setOpen] = useAtom(commandMenuOpenAtom);
	const previousFocus = useRef<HTMLElement | null>(null);
	useEffect(() => {
		// CommandMenu 在下一帧聚焦搜索框，先记住唤起面板的输入框或侧栏按钮。
		previousFocus.current = open && document.activeElement instanceof HTMLElement ? document.activeElement : null;
	}, [open]);
	const [query, setQuery] = useState("");
	// 输入框永远跟手：匹配与重排跑在延迟值上，击键本身只更新受控 input。
	const deferredQuery = useDeferredValue(query);

	const projects = useAtomValue(projectsAtom);
	const cachedSessions = useAtomValue(cachedCommandMenuSessionsAtom);
	const workspaceViews = useAtomValue(pluginWorkspaceViewsAtom);
	const isPersonal = useAtomValue(isPersonalModeAtom);
	const authUser = useAtomValue(authUserAtom);
	const resolvePluginText = usePluginTextResolver();

	const toggleKey = useCommandMenuToggleKey(open);
	const hasQuery = Boolean(deferredQuery.trim());
	const abilities = useInstalledAbilities(open, hasQuery);

	// 空查询只用侧栏已加载的会话，无需扫描历史。
	const sessionSearch = useSessionSearch(open && hasQuery, {
		query: deferredQuery,
		limit: SESSION_RESULT_LIMIT,
	});

	const sourceLabels = useMemo<CommandMenuSourceLabels>(
		() => ({
			sessionTypes: {
				conversation: t("commandMenu.sessionTypes.conversation"),
				claw: t("commandMenu.sessionTypes.claw"),
				project: t("commandMenu.sessionTypes.project"),
				batch: t("commandMenu.sessionTypes.batch"),
			},
			sessionUnavailable: t("commandMenu.sessionUnavailable"),
			settingsGroupHint: t("commandMenu.groups.settings"),
			abilitySkill: t("commandMenu.badges.skill"),
			abilityPlugin: t("commandMenu.badges.plugin"),
			searchMarketplace: t("commandMenu.searchMarketplace"),
		}),
		[t],
	);

	const groupLabels = useMemo<CommandMenuGroupLabels>(
		() => ({
			groups: {
				recentSessions: t("commandMenu.groups.recentSessions"),
				projects: t("commandMenu.groups.projects"),
				sessions: t("commandMenu.groups.sessions"),
				abilities: t("commandMenu.groups.abilities"),
				settings: t("commandMenu.groups.settings"),
				workspaceViews: t("commandMenu.groups.workspaceViews"),
			},
			overflow: (count: number) => t("commandMenu.overflow", { count }),
		}),
		[t],
	);

	// 目录只跟着源数据重建，击键不会重跑它——这是击键路径上最大的一块成本。
	const staticEntries = useMemo<CommandMenuEntry[]>(
		() =>
			open
				? [
						...buildProjectEntries(projects),
						...buildSettingsEntries({ isPersonal, hasAuthUser: Boolean(authUser), isMac, isWindows }, (key) =>
							tSettings(key),
						),
						...buildWorkspaceViewEntries(workspaceViews, (view, raw) => resolvePluginText(view.pluginId, raw)),
					]
				: [],
		[open, projects, workspaceViews, isPersonal, authUser, tSettings, resolvePluginText],
	);

	const abilityEntries = useMemo(
		() => (open && abilities ? buildInstalledAbilityEntries(abilities, sourceLabels) : []),
		[open, abilities, sourceLabels],
	);

	const sessionEntries = useMemo(() => {
		if (!open) return [];
		if (hasQuery) return buildSessionEntries(sessionSearch.results.slice(0, SESSION_RESULT_LIMIT), sourceLabels);
		return buildSessionEntries(cachedSessions, sourceLabels, "recentSessions");
	}, [open, hasQuery, sessionSearch.results, sourceLabels, cachedSessions]);

	const entries = useMemo<CommandMenuEntry[]>(() => {
		if (!open) return [];
		const all = [...staticEntries, ...abilityEntries, ...sessionEntries];
		if (!hasQuery) return all;
		if (sessionSearch.error || sessionSearch.skipped > 0) {
			all.push({
				id: "sessions:retry",
				groupKey: "sessions",
				title: t("commandMenu.retrySearch"),
				subtitle: t(sessionSearch.error ? "commandMenu.searchFailed" : "commandMenu.searchPartial"),
				icon: "icon-[solar--refresh-linear]",
				order: Number.MAX_SAFE_INTEGER,
				pinnedToBottom: true,
				action: { kind: "retrySessionSearch" },
			});
		}
		all.push(buildMarketplaceEscapeEntry(deferredQuery, sourceLabels));
		return all;
	}, [
		open,
		staticEntries,
		abilityEntries,
		sessionEntries,
		hasQuery,
		deferredQuery,
		sourceLabels,
		sessionSearch.error,
		sessionSearch.skipped,
		t,
	]);

	const tokens = useMemo(() => tokenizeCommandMenuQuery(deferredQuery), [deferredQuery]);

	const { groups, orderedIds, entryById } = useMemo(
		() =>
			buildCommandMenuGroups({
				entries,
				tokens,
				labels: groupLabels,
				loadingGroups: hasQuery && sessionSearch.loading ? ["sessions"] : [],
			}),
		[entries, tokens, groupLabels, hasQuery, sessionSearch.loading],
	);

	const [anchoredId, setAnchoredId] = useState<string | null>(null);
	// 只有方向键移动才播指示条位移；结果重算导致的选中变化一律不播。
	const [suppressSelectionAnimation, setSuppressSelectionAnimation] = useState(true);

	// 真实命中和用户主动选中的操作按 ID 锚定。等待结果时，回车不能误开能力市场。
	const firstMatch = orderedIds.find((id) => !entryById.get(id)?.pinnedToBottom) ?? null;
	const loading = hasQuery && (sessionSearch.loading || !abilities);
	const anchor = anchoredId && orderedIds.includes(anchoredId) ? anchoredId : firstMatch;
	const selectedId = anchor ?? (loading ? null : (orderedIds[0] ?? null));
	useEffect(() => {
		setAnchoredId(anchor);
	}, [anchor]);

	useEffect(() => {
		if (!open || !selectedId) return;
		const entry = entryById.get(selectedId);
		if (entry) prefetchCommandMenuAction(entry.action);
	}, [entryById, open, selectedId]);

	const close = useCallback(() => {
		setOpen(false);
		setQuery("");
		setAnchoredId(null);
		setSuppressSelectionAnimation(true);
	}, [setOpen]);

	// 取消搜索才恢复原焦点。执行命令后由目标页面接管焦点。
	const dismiss = useCallback(() => {
		if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
		close();
	}, [close]);

	const runAction = useCallback(
		(action: CommandMenuAction) => {
			switch (action.kind) {
				case "retrySessionSearch":
					sessionSearch.retry();
					return false;
				case "openProject": {
					// 用户选中项目是想继续干活，不是想看项目概览：落到最新一条会话上。
					// listSessions 是本地调用，且只在真的选中某个项目时才发一次。
					void (async () => {
						const sessions = await window.agent567.session.listSessions(action.cwd).catch(() => []);
						const latest = pickLatestOpenableSession(sessions);
						if (latest?.target === "interactive") {
							await onOpenSession(action.cwd, latest.session.path);
							return;
						}
						if (latest?.target === "viewer") {
							setSearchFocus(null);
							await navigate({
								to: "/viewer/$path",
								params: { path: encodeURIComponent(latest.session.path) },
							});
							return;
						}
						// 一条会话都没有（或都打不开）时回到项目页——与侧栏点项目的落点一致。
						await navigate({ to: "/project/$cwd", params: { cwd: encodeURIComponent(action.cwd) } });
					})();
					return true;
				}
				case "openSettingsSection":
					void navigate({
						to: "/settings/$tab",
						params: { tab: action.tab },
						search: { section: action.section },
					});
					return true;
				case "openAbilities":
					void navigate({
						to: "/abilities",
						search: {
							...(action.query ? { q: action.query } : {}),
							...(action.scope ? { scope: action.scope } : {}),
						},
					});
					return true;
				case "openWorkspaceView":
					void navigate({
						to: PLUGIN_HOSTED_ROUTE_PATH,
						params: { pluginId: action.pluginId, viewId: action.viewId },
					});
					return true;
				case "openSession": {
					const { result } = action;
					const target = resolveDesktopSessionOpenTarget(result.session.access);
					const entryId =
						result.session.access.readHistory && result.match?.field !== "title"
							? result.match?.entryId
							: undefined;
					if (target === "viewer") {
						setSearchFocus(entryId ? { entryId, sessionPath: result.session.path, runtimeId: null } : null);
						void navigate({
							to: "/viewer/$path",
							params: { path: encodeURIComponent(result.session.path) },
						});
						return true;
					}
					if (target === "interactive") {
						// batch 会话的落点是它自己的 cwd，其余取侧栏分桶的 sourceCwd。
						const cwd = result.sourceKind === "batch" ? result.session.cwd : result.sourceCwd;
						if (entryId)
							void onOpenSession(cwd, result.session.path, result.executionMode, { focusEntryId: entryId });
						else void onOpenSession(cwd, result.session.path, result.executionMode);
						return true;
					}
					return false;
				}
			}
		},
		[navigate, onOpenSession, setSearchFocus, sessionSearch.retry],
	);

	const activate = useCallback(
		(id: string) => {
			const entry = entryById.get(id);
			if (!entry || entry.disabled) return;
			if (runAction(entry.action)) close();
		},
		[entryById, runAction, close],
	);

	const move = useCallback(
		(delta: number) => {
			if (!orderedIds.length) return;
			setSuppressSelectionAnimation(false);
			const index = selectedId ? orderedIds.indexOf(selectedId) : delta > 0 ? -1 : 0;
			setAnchoredId(orderedIds[(index + delta + orderedIds.length) % orderedIds.length]);
		},
		[orderedIds, selectedId],
	);

	const selectedIdRef = useRef(selectedId);
	selectedIdRef.current = query === deferredQuery ? selectedId : null;

	/**
	 * exclusive：面板打开期间未匹配的键不下沉到 app 层，否则在面板里敲 mod+n
	 * 会在背后新建会话。mod+k 显式绑成关闭——app 层那条是 `when: "always"`，
	 * 不在这里拦下就会被再次「打开」，表现为按了没反应；用的是生效绑定而非默认键。
	 */
	useShortcutScope({
		id: "overlay:command-menu",
		kind: "overlay",
		active: open,
		exclusive: true,
		bindings: useMemo(
			() => [
				{ key: "arrowdown", run: () => move(1) },
				{ key: "arrowup", run: () => move(-1) },
				{ key: "tab", run: () => move(1) },
				{ key: "shift+tab", run: () => move(-1) },
				{ key: "enter", run: () => selectedIdRef.current && activate(selectedIdRef.current) },
				{ key: "escape", run: dismiss },
				{ key: toggleKey, run: dismiss },
			],
			[move, activate, dismiss, toggleKey],
		),
	});

	const onQueryChange = useCallback((value: string) => {
		setQuery(value);
		setAnchoredId(null);
		setSuppressSelectionAnimation(true);
	}, []);

	const onHoverItem = useCallback((id: string) => {
		setSuppressSelectionAnimation(false);
		setAnchoredId(id);
	}, []);

	const labels = useMemo<CommandMenuViewLabels>(
		() => ({
			placeholder: t("commandMenu.placeholder"),
			empty: t("commandMenu.empty"),
			emptyHint: t("commandMenu.emptyHint"),
			loading: t("commandMenu.loading"),
			title: t("commandMenu.title"),
			hintNavigate: t("commandMenu.hintNavigate"),
			hintSelect: t("commandMenu.hintSelect"),
			hintClose: t("commandMenu.hintClose"),
		}),
		[t],
	);

	const lastOpenGroups = useRef(groups);
	useEffect(() => {
		if (open) lastOpenGroups.current = groups;
	}, [open, groups]);

	return {
		open,
		query,
		groups: open ? groups : lastOpenGroups.current,
		selectedId,
		labels,
		suppressSelectionAnimation,
		onQueryChange,
		onHoverItem,
		onActivateItem: activate,
		onClose: dismiss,
	};
}
