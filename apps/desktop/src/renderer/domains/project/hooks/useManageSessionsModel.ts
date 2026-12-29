import { isSshProjectUri } from "@567agent/ssh-transport/project-uri";
import { useShortcutBinding } from "@shared/hooks/useShortcutBinding";
import { shortcutParts } from "@shared/lib/platform";
import { useShortcutScope } from "@shared/shortcuts";
import { dialogTabBindings } from "@shared/shortcuts/dialog-tab-bindings";
import {
	confirmDialogAtom,
	conversationFilterTagId,
	conversationTagEditorAtom,
	conversationTagsAtom,
	manageSessionsProjectAtom,
	type Project,
	pinnedSessionPathsAtom,
	runningSessionPathsAtom,
	setSessionPinnedAtom,
} from "@shared/store/atoms";
import { showToast } from "@shared/store/toast-atoms";
import type { CommandMenuItemView } from "@vetta-org/theme-ui/overlays";
import type {
	ManageSessionsMenuItemView,
	ManageSessionsSplashViewProps,
	ManageSessionsTabView,
} from "@vetta-org/theme-ui/project";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { conversationTagIds } from "../../../../shared/conversation-tags";
import type { ProjectsPanelModel } from "../components/sidebar/projects/panel/types";
import { filterManageSessions, moveSelection, selectionAfterRemoval } from "../services/manage-sessions";
import type { SidebarConversationInfo } from "../services/sidebar-conversation-projection";
import { buildSidebarSessionOrdering } from "../services/sidebar-session-order";
import { useSidebarConversationIdentities } from "./useSidebarConversationIdentities";

const isMac = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
const MODIFIER_LABEL = isMac ? "⌘" : "Ctrl";

type MenuKind = "actions" | "tags";

const ALL_TAB_ID = "all";
const EMPTY_SESSIONS: SidebarConversationInfo[] = [];

interface SessionView {
	readonly id: string;
	readonly label: string;
	readonly originalLabel: string;
	readonly searchText: string;
	readonly iconClassName?: string;
	readonly session: SidebarConversationInfo;
}

function manageSessionsSource(panel: ProjectsPanelModel, project: Project | null) {
	if (project?.type === "batch") {
		// 组目录只是标识，任务的实际工作目录和执行模式由批量打开动作解析。
		const group = panel.batchProjects.find((entry) => entry.project.cwd === project.cwd);
		return {
			sessionsCwd: project.cwd,
			rawSessions: group?.sessions ?? EMPTY_SESSIONS,
			sessionsLoading: false,
			selectSession: panel.actions.selectBatchSession,
		};
	}
	if (project?.isDefault) {
		return {
			sessionsCwd: panel.defaultSessionsCwd || project.cwd,
			rawSessions: panel.defaultSessions,
			sessionsLoading: panel.defaultSessionsLoading,
			selectSession: panel.actions.defaultSelectSession,
		};
	}
	return {
		sessionsCwd: project?.cwd ?? "",
		rawSessions: project ? panel.projectSessions(project.cwd) : EMPTY_SESSIONS,
		sessionsLoading: project ? panel.projectSessionsLoading(project.cwd) : false,
		selectSession: panel.actions.selectSession,
	};
}

/**
 * 「管理会话」面板的状态与动作。数据来自侧栏同一份 panel model（置顶排序、claw 只读等规则一致），
 * 单个会话的操作沿用侧栏右键菜单的同一批 atom / 接口，不另起一套。
 */
export function useManageSessionsModel(panel: ProjectsPanelModel): ManageSessionsSplashViewProps {
	const { t, i18n } = useTranslation("project");
	const { t: common } = useTranslation("common");
	const store = useStore();
	const moreShortcut = useShortcutBinding("manage-session-actions");
	const reportFailure = useCallback(() => {
		showToast({ variant: "error", message: t("manageSessions.operationFailed") });
	}, [t]);
	const [project, setProject] = useAtom(manageSessionsProjectAtom);
	const projectCwd = project?.cwd;
	const initialTab = project?.isDefault ? conversationFilterTagId(panel.defaultConversationFilter) : null;
	const dialogRef = useRef<HTMLDivElement>(null);
	const open = project !== null;
	// 关闭动画期间 project 已经是 null，保留最后一个，面板淡出时内容不会瞬间清空。
	const lastProjectRef = useRef(project);
	if (project) lastProjectRef.current = project;
	const shown = project ?? lastProjectRef.current;

	const pinnedPaths = useAtomValue(pinnedSessionPathsAtom);
	const runningPaths = useAtomValue(runningSessionPathsAtom);
	const tags = useAtomValue(conversationTagsAtom);
	const setPinned = useSetAtom(setSessionPinnedAtom);
	const [confirmation, setConfirm] = useAtom(confirmDialogAtom);
	const visible = open && !confirmation;
	const openTagEditor = useSetAtom(conversationTagEditorAtom);

	const [step, setStep] = useState<ManageSessionsSplashViewProps["step"]>("list");
	const [menuKind, setMenuKind] = useState<MenuKind>("actions");
	const [query, setQuery] = useState("");
	const [tabId, setTabId] = useState(ALL_TAB_ID);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [targetId, setTargetId] = useState<string | null>(null);
	const [menuActiveId, setMenuActiveId] = useState<string | null>(null);
	const [renameValue, setRenameValue] = useState("");
	const [renameStatus, setRenameStatus] = useState<"idle" | "saving" | "error">("idle");
	const renameRequest = useRef<symbol | null>(null);
	const previousFocus = useRef<HTMLElement | null>(null);

	useEffect(() => {
		previousFocus.current = open && document.activeElement instanceof HTMLElement ? document.activeElement : null;
	}, [open]);

	// 每次打开都从干净的列表开始，不带上次的搜索词与步骤。
	useEffect(() => {
		renameRequest.current = null;
		if (projectCwd === undefined) return;
		setStep("list");
		setMenuKind("actions");
		setQuery("");
		setTabId(initialTab ?? ALL_TAB_ID);
		setSelectedId(null);
		setTargetId(null);
		setRenameStatus("idle");
	}, [initialTab, projectCwd]);

	const isDefault = shown?.isDefault === true;
	const isBatch = shown?.type === "batch";
	const isClaw = isDefault && panel.defaultConversationFilter === "claw";
	// 批量行展示的是任务名，任务及运行记录由批量任务页管理。
	const allowMutations = !isClaw && !isBatch;
	const canTag = isDefault && allowMutations;
	const { sessionsCwd, rawSessions, sessionsLoading, selectSession } = manageSessionsSource(panel, shown);
	const loadSessionsRef = useRef(panel.actions.loadSessions);
	loadSessionsRef.current = panel.actions.loadSessions;
	useEffect(() => {
		if (open && !isBatch && sessionsCwd) loadSessionsRef.current(sessionsCwd);
	}, [open, isBatch, sessionsCwd]);

	const identities = useSidebarConversationIdentities(rawSessions, t("sidebar.session.untitledTeam"));
	const views = useMemo<SessionView[]>(() => {
		const ordered = buildSidebarSessionOrdering(rawSessions, pinnedPaths, Number.MAX_SAFE_INTEGER, true).all;
		return ordered.map((session) => {
			const identity = identities.get(session)!;
			return {
				id: identity.key,
				label: identity.displayLabel,
				originalLabel: identity.label,
				searchText: identity.displayLabel.toLowerCase(),
				iconClassName: identity.iconClassName,
				session,
			};
		});
	}, [rawSessions, pinnedPaths, identities]);

	// 标签页只给「对话」：项目内会话没有标签，且至少有一个标签才有切换的意义。
	const tabs = useMemo<ManageSessionsTabView[]>(
		() =>
			canTag && tags.tags.length > 0
				? [
						{ id: ALL_TAB_ID, label: t("manageSessions.tabAll") },
						...tags.tags.map((tag) => ({ id: tag.id, label: tag.name, dotColor: tag.color })),
					]
				: [],
		[canTag, t, tags.tags],
	);
	const activeTabId = tabs.some((tab) => tab.id === tabId) ? tabId : ALL_TAB_ID;
	const tabViews = useMemo(
		() =>
			activeTabId === ALL_TAB_ID
				? views
				: views.filter((view) => conversationTagIds(tags, view.session.path).includes(activeTabId)),
		[activeTabId, tags, views],
	);
	const matches = useMemo(() => filterManageSessions(tabViews, query), [tabViews, query]);
	const rowIds = useMemo(() => matches.map((match) => match.item.id), [matches]);
	const effectiveSelectedId = selectedId !== null && rowIds.includes(selectedId) ? selectedId : (rowIds[0] ?? null);
	const viewById = useMemo(() => new Map(views.map((view) => [view.id, view])), [views]);
	const targetView = targetId ? viewById.get(targetId) : undefined;
	const previousIds = useRef(rowIds);
	useEffect(() => {
		// 侧栏同步删除、取消标签或改名后，按原来的可见顺序继续浏览。
		if (selectedId && !rowIds.includes(selectedId)) {
			setSelectedId(selectionAfterRemoval(previousIds.current, selectedId));
		}
		previousIds.current = rowIds;
	}, [rowIds, selectedId]);

	const tagColorsOf = useCallback(
		(path: string): readonly string[] | undefined => {
			const colors = conversationTagIds(tags, path)
				.map((id) => tags.tags.find((tag) => tag.id === id)?.color)
				.filter((color): color is string => Boolean(color));
			return colors.length > 0 ? colors : undefined;
		},
		[tags],
	);

	const dateFormat = useMemo(
		() => new Intl.DateTimeFormat(i18n.language, { month: "numeric", day: "numeric" }),
		[i18n.language],
	);
	const rows = useMemo<CommandMenuItemView[]>(
		() =>
			matches.map(({ item, ranges }) => ({
				id: item.id,
				title: item.label,
				titleHighlights: ranges,
				subtitle: Number.isFinite(new Date(item.session.modifiedAt).getTime())
					? dateFormat.format(item.session.modifiedAt)
					: undefined,
				icon: pinnedPaths.has(item.session.path)
					? "icon-[solar--pin-bold]"
					: (item.iconClassName ?? "icon-[solar--chat-round-line-linear]"),
				tagColors: canTag ? tagColorsOf(item.session.path) : undefined,
				badge: runningPaths.has(item.session.path) ? t("manageSessions.running") : undefined,
			})),
		[canTag, dateFormat, matches, pinnedPaths, runningPaths, t, tagColorsOf],
	);

	const close = useCallback(() => setProject(null), [setProject]);
	const dismiss = useCallback(() => {
		if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
		close();
	}, [close]);

	const canDeleteSession = useCallback(
		(session: SidebarConversationInfo): boolean =>
			allowMutations && session.kind === "conversation" && session.access?.delete !== false,
		[allowMutations],
	);
	const canRenameSession = useCallback(
		(session: SidebarConversationInfo): boolean =>
			allowMutations && session.kind === "conversation" && session.access?.rename !== false,
		[allowMutations],
	);

	const deleteView = useCallback(
		(view: SessionView): void => {
			const { session } = view;
			if (!canDeleteSession(session) || runningPaths.has(session.path)) return;
			const run = (): void => {
				if (store.get(runningSessionPathsAtom).has(session.path)) {
					showToast({ variant: "error", message: t("contextMenu.clearConversationDisabled") });
					return;
				}
				// 会话没了，它留下的标注就是孤儿；与侧栏删除保持一致。
				void panel.actions
					.deleteConversation(session)
					.then(() => window.agent567.conversationTags.forgetConversations([session.path]))
					.catch(reportFailure);
			};
			setConfirm({
				title: t("sidebar.dialogs.deleteSessionTitle"),
				message: t("sidebar.dialogs.deleteSessionMessage", { name: view.label }),
				confirmLabel: t("sidebar.dialogs.deleteConfirm"),
				variant: "danger",
				onConfirm: run,
			});
		},
		[canDeleteSession, panel.actions, reportFailure, runningPaths, setConfirm, store, t],
	);

	const openRow = useCallback(
		(id: string): void => {
			const view = viewById.get(id);
			if (!view || store.get(confirmDialogAtom)) return;
			close();
			selectSession(sessionsCwd, view.session);
		},
		[close, selectSession, sessionsCwd, store, viewById],
	);

	const runningInScope = views.some((view) => runningPaths.has(view.session.path));
	// 清空针对整个项目。搜索或标签筛选隐藏了会话时，绝不能把它当成清空当前页。
	const showClearAll =
		!sessionsLoading &&
		!query.trim() &&
		activeTabId === ALL_TAB_ID &&
		views.some((view) => canDeleteSession(view.session));
	const clearAll = useCallback((): void => {
		if (!shown || !showClearAll || runningInScope) return;
		const sessions = views.filter((view) => canDeleteSession(view.session)).map((view) => view.session);
		if (sessions.length === 0) return;
		setConfirm({
			title: t("manageSessions.clearProjectTitle"),
			message: t("manageSessions.clearProjectMessage", { count: sessions.length, name: shown.name ?? shown.cwd }),
			confirmLabel: t("sidebar.dialogs.clearConfirm"),
			variant: "danger",
			onConfirm: () => {
				const running = store.get(runningSessionPathsAtom);
				if (sessions.some((session) => running.has(session.path))) {
					showToast({ variant: "error", message: t("contextMenu.clearConversationDisabled") });
					return;
				}
				close();
				void (async () => {
					for (const session of sessions) {
						if (store.get(runningSessionPathsAtom).has(session.path)) {
							showToast({ variant: "error", message: t("contextMenu.clearConversationDisabled") });
							return;
						}
						await panel.actions.deleteConversation(session);
						await window.agent567.conversationTags.forgetConversations([session.path]);
					}
				})().catch(reportFailure);
			},
		});
	}, [
		canDeleteSession,
		close,
		panel.actions,
		reportFailure,
		runningInScope,
		setConfirm,
		showClearAll,
		shown,
		store,
		t,
		views,
	]);

	const menuItems = useMemo<ManageSessionsMenuItemView[]>(() => {
		if (!targetView) return [];
		const { session } = targetView;
		if (menuKind === "tags") {
			const assigned = new Set(conversationTagIds(tags, session.path));
			return [
				...tags.tags.map((tag) => ({
					id: `tag:${tag.id}`,
					label: tag.name,
					dotColor: tag.color,
					checked: assigned.has(tag.id),
				})),
				{ id: "tag-new", label: t("contextMenu.tags.new"), icon: "icon-[solar--add-circle-linear]" },
			];
		}
		const pinned = pinnedPaths.has(session.path);
		const items: ManageSessionsMenuItemView[] = [
			{
				id: "pin",
				label: pinned ? t("contextMenu.unpin") : t("contextMenu.pin"),
				icon: "icon-[solar--pin-linear]",
			},
		];
		if (canRenameSession(session)) {
			items.push({ id: "rename", label: t("contextMenu.rename"), icon: "icon-[solar--pen-2-linear]" });
		}
		if (canTag) {
			items.push({ id: "tags", label: t("manageSessions.moveToTag"), icon: "icon-[solar--tag-linear]" });
		}
		// 远程项目下的会话，工作目录在远端，系统文件管理器无从显示。
		if (!isSshProjectUri(session.cwd)) {
			items.push({
				id: "open-in-folder",
				label: isMac ? t("contextMenu.openInFinder") : t("contextMenu.openInExplorer"),
				icon: "icon-[solar--folder-open-linear]",
			});
		}
		if (canDeleteSession(session)) {
			items.push({
				id: "delete",
				label: t("contextMenu.delete"),
				icon: "icon-[solar--trash-bin-trash-linear]",
				danger: true,
				disabled: runningPaths.has(session.path),
				disabledReason: t("contextMenu.clearConversationDisabled"),
			});
		}
		return items;
	}, [canDeleteSession, canRenameSession, canTag, menuKind, pinnedPaths, runningPaths, t, tags, targetView]);

	const menuIds = useMemo(() => menuItems.filter((item) => !item.disabled).map((item) => item.id), [menuItems]);
	const effectiveMenuActiveId =
		menuActiveId !== null && menuIds.includes(menuActiveId) ? menuActiveId : (menuIds[0] ?? null);

	const backToList = useCallback((): void => {
		renameRequest.current = null;
		setRenameStatus("idle");
		setStep("list");
		setMenuKind("actions");
	}, []);
	useEffect(() => {
		if (open && !sessionsLoading && step !== "list" && !targetView) backToList();
	}, [open, sessionsLoading, step, targetView, backToList]);

	const openMenuFor = useCallback(
		(id: string | null): void => {
			if (!id) return;
			const view = viewById.get(id);
			if (!view) return;
			setSelectedId(id);
			setTargetId(id);
			setMenuKind("actions");
			setMenuActiveId(null);
			setStep("menu");
		},
		[viewById],
	);

	const selectMenuItem = useCallback(
		(id: string): void => {
			if (!targetView) return;
			const { session } = targetView;
			if (menuKind === "tags") {
				if (id === "tag-new") {
					// 标签编辑是另一个对话框，层级在 Splash 之下，先收起面板再打开。
					close();
					openTagEditor({ mode: "create", sessionPath: session.path });
					return;
				}
				const tagId = id.slice("tag:".length);
				const assigned = new Set(conversationTagIds(tags, session.path)).has(tagId);
				void window.agent567.conversationTags
					.assign({ sessionPath: session.path, tagId, assigned: !assigned })
					.catch(reportFailure);
				backToList();
				return;
			}
			switch (id) {
				case "pin":
					setPinned({ path: session.path, pinned: !pinnedPaths.has(session.path) });
					backToList();
					return;
				case "rename":
					setRenameValue(targetView.originalLabel);
					setStep("rename");
					return;
				case "tags":
					setMenuKind("tags");
					setMenuActiveId(null);
					return;
				case "open-in-folder":
					void window.agent567.shell.showInFolder(session.cwd).catch(reportFailure);
					close();
					return;
				case "delete":
					deleteView(targetView);
					backToList();
					return;
			}
		},
		[backToList, close, deleteView, menuKind, openTagEditor, pinnedPaths, reportFailure, setPinned, tags, targetView],
	);

	const submitRename = useCallback(async () => {
		if (renameRequest.current) return;
		const name = renameValue.trim();
		if (!name) return;
		if (!targetView || name === targetView.originalLabel) {
			backToList();
			return;
		}
		const { session } = targetView;
		if (!canRenameSession(session)) return;
		const request = Symbol();
		renameRequest.current = request;
		setRenameStatus("saving");
		try {
			await panel.actions.renameSession(sessionsCwd, session.path, name);
			if (renameRequest.current === request) backToList();
		} catch {
			if (renameRequest.current !== request) return;
			renameRequest.current = null;
			setRenameStatus("error");
		}
	}, [backToList, canRenameSession, panel.actions, renameValue, sessionsCwd, targetView]);

	const goBack = useCallback((): void => {
		if (step === "menu" && menuKind === "tags") {
			setMenuKind("actions");
			setMenuActiveId(null);
			return;
		}
		backToList();
	}, [backToList, menuKind, step]);

	useShortcutScope({
		id: "overlay:manage-sessions",
		kind: "modal",
		active: visible,
		exclusive: true,
		bindings: [
			...dialogTabBindings(dialogRef),
			{ key: "escape", run: () => (step === "list" ? dismiss() : goBack()) },
			...(["arrowdown", "arrowup"] as const).map((key) => ({
				key,
				enabled: () => step !== "rename",
				run: () => {
					const delta = key === "arrowdown" ? 1 : -1;
					if (step === "list") {
						dialogRef.current?.querySelector<HTMLInputElement>("[role=combobox]")?.focus({ preventScroll: true });
						setSelectedId(moveSelection(rowIds, effectiveSelectedId, delta));
					} else if (step === "menu") setMenuActiveId(moveSelection(menuIds, effectiveMenuActiveId, delta));
				},
			})),
			{ key: moreShortcut, run: () => (step === "list" ? openMenuFor(effectiveSelectedId) : goBack()) },
			{
				key: "arrowleft",
				when: "not-editable",
				enabled: () => step === "menu",
				run: goBack,
			},
		],
	});

	return {
		dialogRef,
		open: visible,
		step,
		modifierLabel: MODIFIER_LABEL,
		moreShortcutKeys: moreShortcut ? shortcutParts(moreShortcut) : [],
		onClose: dismiss,
		labels: {
			title: t("manageSessions.title"),
			searchPlaceholder: t("manageSessions.searchPlaceholder"),
			searchLabel: t("manageSessions.searchLabel"),
			empty: sessionsLoading
				? t("manageSessions.loading")
				: tabViews.length === 0 && !query.trim() && activeTabId === ALL_TAB_ID
					? t("manageSessions.emptyAll")
					: t("manageSessions.emptyQuery"),
			back: t("addProjectSplash.back"),
			renamePlaceholder: t("manageSessions.renamePlaceholder"),
			renameLabel: t("contextMenu.rename"),
			clearAll: t("manageSessions.clearAll"),
			clearAllDisabled: t("contextMenu.clearConversationDisabled"),
			hintMore: t("manageSessions.hintMore"),
			hintClose: t("addProjectSplash.hintClose"),
			hintBack: t("addProjectSplash.hintBack"),
			hintSelect: t("addProjectSplash.hintSelect"),
			hintRename: t("manageSessions.hintRename"),
			save: common("actions.save"),
			saving: t("manageSessions.saving"),
		},
		tabs,
		activeTabId,
		onSelectTab: (id) => {
			setTabId(id);
			setSelectedId(null);
		},
		query,
		onQueryChange: (value) => {
			setQuery(value);
			setSelectedId(null);
		},
		rows,
		selectedId: effectiveSelectedId,
		onHoverRow: setSelectedId,
		onOpenRow: openRow,
		onMoreRow: openMenuFor,
		clearAllVisible: showClearAll,
		clearAllDisabled: runningInScope,
		clearAllDisabledReason: t("contextMenu.clearConversationDisabled"),
		onClearAll: clearAll,
		menuTitle: menuKind === "tags" ? t("manageSessions.moveToTag") : (targetView?.label ?? ""),
		menuItems,
		menuActiveId: effectiveMenuActiveId,
		onHoverMenuItem: setMenuActiveId,
		onSelectMenuItem: selectMenuItem,
		renameValue,
		renamePending: renameStatus === "saving",
		renameError: renameStatus === "error" ? t("manageSessions.renameFailed") : undefined,
		onRenameChange: setRenameValue,
		onRenameSubmit: submitRename,
		onBack: goBack,
	};
}
