import { useBatchTasks } from "@domains/batch-tasks/hooks/useBatchTasks";
import { externalSessionPath, externalSessionRoute } from "@shared/agent-bridge/external-project";
import { notifyTeamSessionsChanged } from "@shared/agent-teams/team-session-events";
import { pathBasename } from "@shared/lib/utils";
import type { SessionContextMenuSession, SessionInfo } from "@shared/store/atoms";
import {
	activeSessionAtom,
	batchProjectsAtom,
	confirmDialogAtom,
	conversationFilterSource,
	defaultConversationCwdAtom,
	defaultConversationFilterAtom,
	defaultImConversationCwdAtom,
	expandedBatchProjectsAtom,
	inlineFilePreviewAtom,
	pendingSessionOpenAtom,
	runningSessionPathsAtom,
} from "@shared/store/atoms";
import { showToast } from "@shared/store/toast-atoms";
import { useMatches, useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { selectAtom } from "jotai/utils";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { resolveProjectGoneCleanup } from "../../../../hooks/project-gone-cleanup";
import { resolveSessionOpenTarget } from "../../../../hooks/session-open-target";
import { forgetPendingSessions, useProjects } from "../../../../hooks/useProjects";
import { useTeamSidebarConversations } from "../../../../hooks/useTeamSidebarConversations";
import {
	projectSidebarConversations,
	type SidebarConversationInfo,
} from "../../../../services/sidebar-conversation-projection";
import { resolveSidebarSelectionState } from "./sidebar-selection-state";
import type { BatchProjectEntry, ProjectsPanelModel, ProjectsPanelProps } from "./types";
import { useSidebarSelectionIntent } from "./useSidebarSelectionIntent";
import { useSidebarWorkspaceFollow } from "./useSidebarWorkspaceFollow";

const EMPTY_SESSIONS: SessionInfo[] = [];

/**
 * 侧栏只关心当前会话的 path / cwd。订阅 activeSession 整个对象会让 session 上任何字段
 * 变动（token 计数、运行状态）都把整块项目面板重渲染一遍。
 */
const activeSessionPathAtom = selectAtom(activeSessionAtom, (session) => session?.sessionPath ?? "");
const activeSessionCwdAtom = selectAtom(activeSessionAtom, (session) => session?.cwd ?? "");
const activeSessionOwnerAtom = selectAtom(activeSessionAtom, (session) => session?.listCwd ?? session?.cwd ?? "");
const pendingSessionPathAtom = selectAtom(pendingSessionOpenAtom, (session) => session?.sessionPath ?? "");

export function useProjectsPanelModel({
	filter,
	onOpenSession,
}: Pick<ProjectsPanelProps, "filter" | "onOpenSession">): ProjectsPanelModel {
	const { t } = useTranslation("project");
	const {
		projects,
		projectsInitialized,
		sessionsMap,
		sessionLoadingCwds,
		expandedProjects,
		expandProject,
		collapseProject,
		deleteSession,
		renameSession,
		archiveProject,
		removeProject,
		deleteProjectFromDisk,
		loadSessions,
		removePinnedSessions,
	} = useProjects();
	const teamSidebar = useTeamSidebarConversations(projects.map((project) => project.cwd));
	const activeSessionPathValue = useAtomValue(activeSessionPathAtom);
	const pendingSessionPath = useAtomValue(pendingSessionPathAtom);
	const activeSessionCwd = useAtomValue(activeSessionCwdAtom);
	const sessionOwner = useAtomValue(activeSessionOwnerAtom);
	const store = useStore();
	const imCwd = useAtomValue(defaultImConversationCwdAtom);
	const setActiveSession = useSetAtom(activeSessionAtom);
	const setInlineFilePreview = useSetAtom(inlineFilePreviewAtom);
	const setConfirm = useSetAtom(confirmDialogAtom);
	const navigate = useNavigate();
	const matches = useMatches();
	const currentPath = matches[matches.length - 1]?.pathname ?? "/";
	const currentPathRef = useRef(currentPath);
	currentPathRef.current = currentPath;
	const routeParams = matches[matches.length - 1]?.params as
		| { path?: string; cwd?: string; sessionId?: string; targetId?: string }
		| undefined;
	const viewerSessionPath = routeParams?.path ? decodeURIComponent(routeParams.path) : "";
	/** `/project/$cwd` 与 `/new-session/$cwd` 的参数值本身是编码过的（见导航处的 encodeURIComponent）。 */
	const search = matches[matches.length - 1]?.search as { cwd?: string } | undefined;
	const routeCwd = routeParams?.cwd
		? decodeURIComponent(routeParams.cwd)
		: currentPath === "/new-session"
			? (search?.cwd ?? "")
			: "";
	const routeActiveTeamSessionId =
		currentPath.startsWith("/agent-teams/") && routeParams?.sessionId
			? decodeURIComponent(routeParams.sessionId)
			: "";
	const { fallbackSelection, settledSelection } = resolveSidebarSelectionState({
		currentPath,
		activeSessionPath: activeSessionPathValue,
		pendingSessionPath,
		viewerSessionPath,
		externalPath: routeParams?.targetId ? externalSessionPath(routeParams.targetId) : undefined,
		routeTeamSessionId: routeActiveTeamSessionId,
	});
	const { selectionIntent: sidebarSelectionIntent, selectAfterPaint } = useSidebarSelectionIntent(settledSelection);
	const selectedSession = sidebarSelectionIntent ?? fallbackSelection;
	const activeSessionPath = selectedSession && selectedSession.kind !== "agent-team" ? selectedSession.path : "";
	const activeTeamSessionId =
		selectedSession?.kind === "agent-team"
			? selectedSession.sessionId
			: (teamSidebar.conversations.find((item) => item.coordinationSessionPath === activeSessionPath)
					?.teamSessionId ?? "");
	const batchProjects = useAtomValue(batchProjectsAtom);
	const [expandedBatchProjects, setExpandedBatchProjects] = useAtom(expandedBatchProjectsAtom);
	const { deleteProject: deleteBatchProject } = useBatchTasks();
	const defaultConversationFilter = useAtomValue(defaultConversationFilterAtom);
	// 标签档只是「对话」的一个子集视图，会话来源仍取普通对话目录。
	const defaultConversationSource = conversationFilterSource(defaultConversationFilter);
	const defaultConversationCwd = useAtomValue(defaultConversationCwdAtom);

	const expandBatchProject = useCallback(
		(cwd: string) => {
			setExpandedBatchProjects((prev) => {
				if (prev.has(cwd)) return prev;
				const next = new Set(prev);
				next.add(cwd);
				return next;
			});
		},
		[setExpandedBatchProjects],
	);

	const collapseBatchProject = useCallback(
		(cwd: string) => {
			setExpandedBatchProjects((prev) => {
				if (!prev.has(cwd)) return prev;
				const next = new Set(prev);
				next.delete(cwd);
				return next;
			});
		},
		[setExpandedBatchProjects],
	);

	const projectRoute =
		currentPath.startsWith("/project/") ||
		currentPath.startsWith("/new-session") ||
		currentPath.startsWith("/external/");
	const selectedProject = projectRoute ? routeCwd : "";
	const visibleBatchProjects = useMemo(
		() =>
			batchProjects.filter(
				(project) => project.id === selectedProject || project.tasks.some((task) => task.sessionPath),
			),
		[batchProjects, selectedProject],
	);

	const batchAsProjects = useMemo<BatchProjectEntry[]>(
		() =>
			visibleBatchProjects.map((batchProject) => {
				const tasksWithSession = batchProject.tasks.filter((task) => task.sessionPath);
				return {
					project: {
						cwd: batchProject.id,
						name: batchProject.name,
						sessionCount: tasksWithSession.length,
						type: "batch",
					},
					sessions: tasksWithSession.map((task) => ({
						kind: "conversation" as const,
						id: task.id,
						path: task.sessionPath!,
						cwd: task.cwd,
						name: task.name || undefined,
						firstMessage: task.name || task.id,
						modifiedAt: task.updatedAt,
					})),
				};
			}),
		[visibleBatchProjects],
	);

	const showBatchGroup = filter === "all" || filter === "batch";
	const defaultProject = useMemo(() => projects.find((project) => project.isDefault), [projects]);
	// 默认区的会话来源 cwd：claw 过滤读 im-gateway 自己的 cwd（ADR-0005），
	// 与 defaultProject.cwd 是两个物理目录，选中 / 重命名都必须用这个值。
	const defaultSessionsCwd = defaultConversationSource === "claw" ? imCwd : defaultProject?.cwd;
	const filteredProjects = useMemo(() => {
		const visible = projects.filter((project) => project.type !== "batch" && !project.isDefault);
		if (filter === "all") return visible;
		return visible.filter((project) => project.type === filter);
	}, [projects, filter]);

	useSidebarWorkspaceFollow({
		project: selectedProject,
		session: settledSelection?.kind === "conversation" ? settledSelection.path : "",
		sessionOwner: currentPath === "/" ? sessionOwner : "",
		pendingSession: currentPath === "/" ? pendingSessionPath : "",
		projects,
		batchProjects,
		sessionsMap,
		defaultCwd: defaultProject?.cwd ?? defaultConversationCwd,
		imCwd,
		expandProject,
		expandBatchProject,
	});

	const navigateProject = useCallback(
		(cwd: string) => {
			void (async () => {
				setInlineFilePreview(null);
				await navigate({ to: "/project/$cwd", params: { cwd: encodeURIComponent(cwd) } });
				setActiveSession(null);
			})();
		},
		[navigate, setActiveSession, setInlineFilePreview],
	);

	const newSession = useCallback(
		(cwd: string) => {
			void navigate({ to: "/new-session/$cwd", params: { cwd: encodeURIComponent(cwd) } });
		},
		[navigate],
	);

	/**
	 * 标签档下新建的会话会继承当前标签（见 applyActiveTagFilterToNewConversation），
	 * 所以档位保持不动：切回「对话」反而会把用户从自己选的标签视图里踢出去。
	 */
	const defaultNewSession = newSession;

	// sessionsMap 每次 listSessions 回填都会换 Map 引用。openSessionByTarget 作为
	// onSelectSession 传进每个 memo 的 ProjectGroup，若直接依赖 sessionsMap，任意一次
	// 回填都会击穿所有项目组的 memo。事件回调只在点击时才需要最新值，走 ref 读取。
	const sessionsMapRef = useRef(sessionsMap);
	useEffect(() => {
		sessionsMapRef.current = sessionsMap;
	}, [sessionsMap]);
	const openInteractiveSession = useCallback(
		async (cwd: string, path: string, executionMode?: Parameters<ProjectsPanelProps["onOpenSession"]>[2]) => {
			const previousPath = store.get(activeSessionAtom)?.sessionPath;
			if (executionMode === undefined) await onOpenSession(cwd, path);
			else await onOpenSession(cwd, path, executionMode);
			const activePath = store.get(activeSessionAtom)?.sessionPath;
			if (!activePath) return false;
			return activePath === previousPath ? undefined : ({ kind: "conversation", path: activePath } as const);
		},
		[onOpenSession, store],
	);

	const openSessionByTarget = useCallback(
		(cwd: string, path: string) => {
			const target = resolveSessionOpenTarget(sessionsMapRef.current.get(cwd), path);
			if (target === "unavailable") return;
			if (target === "viewer") {
				selectAfterPaint({ kind: "conversation", path }, () =>
					navigate({ to: "/viewer/$path", params: { path: encodeURIComponent(path) } }),
				);
				return;
			}
			selectAfterPaint({ kind: "conversation", path }, () => openInteractiveSession(cwd, path));
		},
		[navigate, openInteractiveSession, selectAfterPaint],
	);

	const selectSidebarSession = useCallback(
		(cwd: string, session: SidebarConversationInfo) => {
			if (session.kind === "external") {
				selectAfterPaint({ kind: "external", path: session.path }, () =>
					navigate(externalSessionRoute(cwd, session.id)),
				);
				return;
			}
			if (session.kind === "agent-team") {
				selectAfterPaint({ kind: "agent-team", sessionId: session.teamSessionId }, () =>
					navigate({
						to: "/agent-teams/$teamId/sessions/$sessionId",
						params: { teamId: session.teamId, sessionId: session.teamSessionId },
					}),
				);
				return;
			}
			openSessionByTarget(cwd, session.path);
		},
		[navigate, openSessionByTarget, selectAfterPaint],
	);

	const selectBatchSession = useCallback(
		(projectId: string, session: SidebarConversationInfo) => {
			selectAfterPaint({ kind: "conversation", path: session.path }, async () => {
				const project = store.get(batchProjectsAtom).find((item) => item.id === projectId);
				const task = project?.tasks.find((item) => item.id === session.id && item.sessionPath === session.path);
				if (!task) {
					showToast({ variant: "error", message: t("manageSessions.operationFailed") });
					return false;
				}
				return openInteractiveSession(task.cwd, session.path, task.executionMode);
			});
		},
		[openInteractiveSession, selectAfterPaint, store, t],
	);

	// 默认区（含 claw）与项目区共用同一套判定；cwd 由 defaultSessionsCwd 逐层传下，
	// 保证查 access 用的是会话真正所属的 cwd。
	const defaultSelectSession = selectSidebarSession;

	const activeTeamSessionIdRef = useRef(activeTeamSessionId);
	activeTeamSessionIdRef.current = activeTeamSessionId;
	const deletePanelSession = useCallback(
		async (session: SessionContextMenuSession): Promise<void> => {
			if (session.access?.delete === false || store.get(runningSessionPathsAtom).has(session.path)) {
				throw new Error(t("manageSessions.operationFailed"));
			}
			if ("kind" in session && session.kind === "agent-team") {
				await window.agent567.agentTeams.deleteSession({
					id: session.teamSessionId,
					coordinationSessionPath: session.path,
				});
				notifyTeamSessionsChanged(session.teamId);
				if (activeTeamSessionIdRef.current === session.teamSessionId) void navigate({ to: "/" });
				return;
			}
			// 普通会话也可能与任务引用同一路径。确认删除会话不能授权删除任务或破坏任务引用。
			const belongsToBatch = store
				.get(batchProjectsAtom)
				.some((project) => project.tasks.some((task) => task.sessionPath === session.path));
			if (belongsToBatch) {
				throw new Error(t("manageSessions.operationFailed"));
			}
			await deleteSession(session.cwd, session.path);

			// 删除期间可能已经切换了会话，只有原会话仍处于前台时才返回项目。
			if (store.get(activeSessionAtom)?.sessionPath !== session.path) return;
			setActiveSession(null);
			if (currentPathRef.current === "/") {
				void navigate({
					to: "/new-session/$cwd",
					params: { cwd: encodeURIComponent(session.cwd) },
				});
			}
		},
		[deleteSession, navigate, setActiveSession, store, t],
	);

	const deletePanelConversation = useCallback(
		async (session: SidebarConversationInfo): Promise<void> => {
			if (session.kind === "conversation") await deletePanelSession(session);
		},
		[deletePanelSession],
	);

	const renamePanelSession = useCallback(
		(cwd: string, sessionPath: string, name: string) => {
			return renameSession(cwd, sessionPath, name);
		},
		[renameSession],
	);

	const cleanupAfterProjectGone = useCallback(
		(projectCwd: string, sessionPathsInProject: string[]) => {
			const { clearActiveSession, navigation } = resolveProjectGoneCleanup(projectCwd, sessionPathsInProject, {
				currentPath,
				routeCwd,
				routeSessionPath: viewerSessionPath,
				activeSessionCwd,
				activeSessionPath: activeSessionPathValue,
				defaultConversationCwd,
			});
			if (clearActiveSession) setActiveSession(null);
			if (navigation.kind === "new-session") {
				void navigate({ to: "/new-session/$cwd", params: { cwd: encodeURIComponent(navigation.cwd) } });
				return;
			}
			if (navigation.kind === "home") void navigate({ to: "/" });
		},
		[
			activeSessionCwd,
			activeSessionPathValue,
			setActiveSession,
			currentPath,
			routeCwd,
			viewerSessionPath,
			defaultConversationCwd,
			navigate,
		],
	);

	const confirmDeleteBatchProject = useCallback(
		(batch: (typeof batchProjects)[number]) => {
			const taskPaths = batch.tasks.map((task) => task.sessionPath).filter((path): path is string => Boolean(path));
			setConfirm({
				title: t("sidebar.dialogs.deleteBatchTitle"),
				message: t("sidebar.dialogs.deleteBatchMessage", { name: batch.name }),
				confirmLabel: t("sidebar.dialogs.deleteConfirm"),
				variant: "danger",
				onConfirm: async () => {
					await deleteBatchProject(batch.id);
					cleanupAfterProjectGone(batch.id, taskPaths);
				},
			});
		},
		[cleanupAfterProjectGone, deleteBatchProject, setConfirm, t],
	);

	const removePanelProject = useCallback(
		(cwd: string) => {
			const batch = batchProjects.find((project) => project.id === cwd);
			if (batch) {
				confirmDeleteBatchProject(batch);
				return;
			}
			const project = projects.find((item) => item.cwd === cwd);
			const displayName = project?.name ?? pathBasename(cwd);
			const sessionPaths = (sessionsMap.get(cwd) ?? []).map((session) => session.path);
			setConfirm({
				title: t("sidebar.dialogs.removeTitle"),
				message: t("sidebar.dialogs.removeMessage", { name: displayName }),
				confirmLabel: t("sidebar.dialogs.removeConfirm"),
				variant: "default",
				onConfirm: async () => {
					await removeProject(cwd);
					cleanupAfterProjectGone(cwd, sessionPaths);
				},
			});
		},
		[
			batchProjects,
			confirmDeleteBatchProject,
			projects,
			sessionsMap,
			setConfirm,
			t,
			removeProject,
			cleanupAfterProjectGone,
		],
	);

	const deletePanelProject = useCallback(
		(cwd: string) => {
			const batch = batchProjects.find((project) => project.id === cwd);
			if (batch) {
				confirmDeleteBatchProject(batch);
				return;
			}
			const project = projects.find((item) => item.cwd === cwd);
			const displayName = project?.name ?? pathBasename(cwd);
			const sessionPaths = (sessionsMap.get(cwd) ?? []).map((session) => session.path);
			setConfirm({
				title: t("sidebar.dialogs.deleteProjectTitle"),
				message: t("sidebar.dialogs.deleteProjectMessage", { name: displayName }),
				confirmLabel: t("sidebar.dialogs.deleteConfirm"),
				variant: "danger",
				onConfirm: async () => {
					await deleteProjectFromDisk(cwd);
					cleanupAfterProjectGone(cwd, sessionPaths);
				},
			});
		},
		[
			batchProjects,
			confirmDeleteBatchProject,
			projects,
			sessionsMap,
			setConfirm,
			t,
			deleteProjectFromDisk,
			cleanupAfterProjectGone,
		],
	);

	const clearDefaultSessions = useCallback(
		(scope: "conversation" | "claw", cwd: string) => {
			const claw = scope === "claw";
			const bucket = claw ? imCwd : cwd;
			const paths = new Set(sessionsMapRef.current.get(bucket)?.map((session) => session.path));
			if (!bucket || !paths.size) return;
			setConfirm({
				title: t(claw ? "sidebar.dialogs.clearClawTitle" : "sidebar.dialogs.clearConversationTitle"),
				message: t(claw ? "sidebar.dialogs.clearClawMessage" : "sidebar.dialogs.clearConversationMessage", {
					count: paths.size,
				}),
				confirmLabel: t("sidebar.dialogs.clearConfirm"),
				variant: "danger",
				onConfirm: async () => {
					// 宿主会清空整个目录。确认时若列表变动，让用户按实际范围重新确认。
					const current = sessionsMapRef.current.get(bucket) ?? [];
					if (current.length !== paths.size || current.some((session) => !paths.has(session.path))) {
						showToast({ variant: "error", message: t("manageSessions.listChanged") });
						return;
					}
					const running = store.get(runningSessionPathsAtom);
					if (current.some((session) => running.has(session.path))) {
						showToast({
							variant: "error",
							message: t(claw ? "contextMenu.clearClawDisabled" : "contextMenu.clearConversationDisabled"),
						});
						return;
					}
					try {
						await window.agent567.session.clearDefaultConversation(scope);
						forgetPendingSessions(bucket);
						removePinnedSessions(paths);
						const active = store.get(activeSessionAtom);
						if (active && paths.has(active.sessionPath)) {
							setActiveSession(null);
							if (currentPathRef.current === "/")
								void navigate({ to: "/new-session/$cwd", params: { cwd: encodeURIComponent(cwd) } });
						}
						await loadSessions(bucket);
					} catch {
						showToast({ variant: "error", message: t("manageSessions.operationFailed") });
					}
				},
			});
		},
		[imCwd, setConfirm, store, setActiveSession, navigate, loadSessions, removePinnedSessions, t],
	);

	const activeProjectCandidates = useMemo(() => {
		if (!currentPath.startsWith("/project/")) return new Set<string>();
		const raw = currentPath.slice("/project/".length);
		if (!raw) return new Set<string>();
		const variants = new Set<string>([raw]);
		let value = raw;
		for (let i = 0; i < 3; i++) {
			try {
				const decoded = decodeURIComponent(value);
				if (decoded === value) break;
				variants.add(decoded);
				value = decoded;
			} catch {
				break;
			}
		}
		return variants;
	}, [currentPath]);

	const isProjectActive = useCallback((cwd: string) => activeProjectCandidates.has(cwd), [activeProjectCandidates]);

	const noOtherProjects = filteredProjects.length === 0 && (!showBatchGroup || batchAsProjects.length === 0);

	useEffect(() => {
		if (defaultConversationSource === "claw" && imCwd) {
			void loadSessions(imCwd);
		}
	}, [defaultConversationSource, imCwd, loadSessions]);

	const ordinaryDefaultSessions = defaultSessionsCwd
		? (sessionsMap.get(defaultSessionsCwd) ?? EMPTY_SESSIONS)
		: EMPTY_SESSIONS;
	const defaultSessions = useMemo(
		() =>
			projectSidebarConversations(
				ordinaryDefaultSessions,
				defaultConversationSource === "conversation" ? teamSidebar.conversations : [],
				{ kind: "default" },
			),
		[defaultConversationSource, ordinaryDefaultSessions, teamSidebar.conversations],
	);
	const projectSidebarSessions = useMemo(() => {
		const result = new Map<string, SidebarConversationInfo[]>();
		for (const project of filteredProjects) {
			result.set(
				project.cwd,
				projectSidebarConversations(sessionsMap.get(project.cwd) ?? EMPTY_SESSIONS, teamSidebar.conversations, {
					kind: "project",
					projectPath: project.cwd,
				}),
			);
		}
		return result;
	}, [filteredProjects, sessionsMap, teamSidebar.conversations]);
	useEffect(() => {
		if (!activeTeamSessionId) return;
		for (const [cwd, sessions] of projectSidebarSessions) {
			if (
				!expandedProjects.has(cwd) &&
				sessions.some((session) => session.kind === "agent-team" && session.teamSessionId === activeTeamSessionId)
			) {
				expandProject(cwd);
				return;
			}
		}
	}, [activeTeamSessionId, expandProject, expandedProjects, projectSidebarSessions]);

	return {
		activeSessionPath,
		activeTeamSessionId,
		batchProjects: batchAsProjects,
		defaultConversationFilter,
		defaultProject,
		defaultSessions,
		defaultSessionsCwd: defaultSessionsCwd ?? "",
		defaultSessionsLoading:
			Boolean(
				defaultSessionsCwd && sessionLoadingCwds.has(defaultSessionsCwd) && !sessionsMap.has(defaultSessionsCwd),
			) ||
			(defaultConversationSource === "conversation" && teamSidebar.loading),
		expandedBatchProjects,
		expandedProjects,
		filteredProjects,
		imCwd,
		noOtherProjects,
		projectSessions: (cwd) => projectSidebarSessions.get(cwd) ?? [],
		projectSessionsLoading: (cwd) => (sessionLoadingCwds.has(cwd) && !sessionsMap.has(cwd)) || teamSidebar.loading,
		projectsLoading: !projectsInitialized,
		showBatchGroup,
		actions: {
			loadSessions,
			archiveProject: (cwd) => {
				void archiveProject(cwd);
			},
			batchNewSession: newSession,
			clearClaw: (cwd) => clearDefaultSessions("claw", cwd),
			clearConversation: (cwd) => clearDefaultSessions("conversation", cwd),
			collapseBatchProject,
			collapseProject,
			deleteProject: deletePanelProject,
			deleteConversation: deletePanelConversation,
			deleteSession: deletePanelSession,
			defaultNewSession,
			defaultSelectSession,
			expandBatchProject,
			expandProject,
			isProjectActive,
			navigateProject,
			openClawSettings: () => {
				void navigate({ to: "/settings/$tab", params: { tab: "im" } });
			},
			removeProject: removePanelProject,
			renameSession: renamePanelSession,
			selectBatchSession,
			selectSession: selectSidebarSession,
		},
	};
}
