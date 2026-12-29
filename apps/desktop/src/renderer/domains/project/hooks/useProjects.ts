import { i18n } from "@shared/i18n";
import { ipcErrorMessage } from "@shared/lib/ipc-error";
import {
	automationSessionLinksAtom,
	confirmDialogAtom,
	DEFAULT_CONVERSATION_PROJECT_NAME,
	defaultConversationCwdAtom,
	defaultImConversationCwdAtom,
	expandedProjectsAtom,
	NO_MESSAGES_SENTINEL,
	type Project,
	type ProjectType,
	projectsAtom,
	projectsInitializedAtom,
	removePinnedSessionsAtom,
	type SessionInfo,
	scheduledRecordsVersionAtom,
	sessionLoadingCwdsAtom,
	sessionsMapAtom,
} from "@shared/store/atoms";
import { getDefaultStore, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { FILE_EXPLORER_ENTRY_EXISTS_ERROR } from "@/preload/file-explorer-entry-name";

/** firstMessage 是否可直接当展示名（排除空串与 coding-agent 占位）。 */
function isUsableFirstMessage(text: string | undefined): boolean {
	const t = (text ?? "").trim();
	return t.length > 0 && t !== NO_MESSAGES_SENTINEL;
}

// Module-level flag so auto-expand only happens once per app session
let didAutoExpand = false;

// Module-level guard so the IM session-changed subscription only runs once
// per renderer (useProjects is called from many components). The subscriber
// reloads the default "对话" project's session list whenever the sidecar
// emits a state_patch (i.e. an IM message just created or updated a session).
let imSubscribed = false;
let sessionListSubscribed = false;
/**
 * 项目列表变更广播的订阅同样每个 renderer 只装一次。它补的是「不经过本进程的写入」：
 * 插件与 Action 走主进程的 ProjectService 改项目，渲染进程这份快照不会自己发现。
 */
let projectsChangedSubscribed = false;
const sessionLoadPromises = new Map<string, Promise<void>>();
// A newly created session can precede its first durable catalog entry. Keep it visible
// through listSessions reloads until the catalog confirms it.
const pendingLocalSessions = new Map<string, Map<string, SessionInfo>>();

export function forgetPendingSessions(cwd: string): void {
	pendingLocalSessions.delete(cwd);
}

/**
 * `onSessionsChanged` 每轮对话至少触发 2~3 次（turn 开始 / 结束 / auto-title），
 * 每次都要一趟全量 listSessions + 整表复制 + 全侧栏重渲染。合并成一次。
 */
const SESSION_RELOAD_DEBOUNCE_MS = 300;
const pendingSessionReloads = new Map<string, number>();

function scheduleSessionReload(cwd: string, run: (cwd: string) => void): void {
	const pending = pendingSessionReloads.get(cwd);
	if (pending !== undefined) window.clearTimeout(pending);
	pendingSessionReloads.set(
		cwd,
		window.setTimeout(() => {
			pendingSessionReloads.delete(cwd);
			run(cwd);
		}, SESSION_RELOAD_DEBOUNCE_MS),
	);
}

/** 两份会话列表在展示层面是否等价——相等时不换引用，避免下游整树重渲染。 */
function sessionListsEqual(a: readonly SessionInfo[], b: readonly SessionInfo[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const left = a[i];
		const right = b[i];
		if (
			left.path !== right.path ||
			left.id !== right.id ||
			left.name !== right.name ||
			left.firstMessage !== right.firstMessage ||
			left.modifiedAt !== right.modifiedAt ||
			left.cwd !== right.cwd ||
			left.access?.readHistory !== right.access?.readHistory ||
			left.access?.resume !== right.access?.resume ||
			left.access?.rename !== right.access?.rename ||
			left.access?.delete !== right.access?.delete
		) {
			return false;
		}
	}
	return true;
}

/**
 * 项目 / 会话的**动作**集合，不订阅任何 state atom。
 *
 * `useProjects()` 被 8 处调用，其中 RootLayout 与 useSessionManager 都在里面——它们只用
 * 几个 action，却因为订阅了 `sessionsMapAtom` / `sessionLoadingCwdsAtom` 等高频 atom，
 * 导致每次会话列表回填都把整棵应用树（含侧栏）重渲染。动作内部需要的 atom 值改为调用
 * 时用 store 现读，订阅面因此降到零。
 */
export function useProjectActions() {
	const store = getDefaultStore();
	const setProjects = useSetAtom(projectsAtom);
	const setProjectsInitialized = useSetAtom(projectsInitializedAtom);
	const setSessionsMap = useSetAtom(sessionsMapAtom);
	const setSessionLoadingCwds = useSetAtom(sessionLoadingCwdsAtom);
	const setAutomationSessionLinks = useSetAtom(automationSessionLinksAtom);
	const setScheduledRecordsVersion = useSetAtom(scheduledRecordsVersionAtom);
	const setExpandedProjects = useSetAtom(expandedProjectsAtom);
	const removePinnedSessions = useSetAtom(removePinnedSessionsAtom);

	const loadSessions = useCallback(
		(cwd: string): Promise<void> => {
			const activeLoad = sessionLoadPromises.get(cwd);
			if (activeLoad) return activeLoad;
			setSessionLoadingCwds((prev) => new Set(prev).add(cwd));
			const loadPromise = window.agent567.session
				.listSessions(cwd)
				.then((sessions: SessionInfo[]) =>
					setSessionsMap((prev) => {
						const pending = pendingLocalSessions.get(cwd);
						for (const session of sessions) pending?.delete(session.path);
						if (pending?.size === 0) pendingLocalSessions.delete(cwd);
						const confirmedPaths = new Set(sessions.map((session) => session.path));
						const visible = [
							...sessions,
							...(pending ? [...pending.values()].filter((session) => !confirmedPaths.has(session.path)) : []),
						];
						// Preserve the known title while the first message is being written.
						const prevByPath = new Map((prev.get(cwd) ?? []).map((s) => [s.path, s]));
						const merged = visible.map((s) => {
							const known = prevByPath.get(s.path);
							if (!known) return s;
							let next = s;
							if (!s.name && known.name) next = { ...next, name: known.name };
							if (!isUsableFirstMessage(s.firstMessage) && isUsableFirstMessage(known.firstMessage)) {
								next = { ...next, firstMessage: known.firstMessage };
							}
							return next;
						});
						if (sessionListsEqual(prev.get(cwd) ?? [], merged)) return prev;
						return new Map([...prev, [cwd, merged]]);
					}),
				)
				.finally(() => {
					sessionLoadPromises.delete(cwd);
					setSessionLoadingCwds((prev) => {
						const next = new Set(prev);
						next.delete(cwd);
						return next;
					});
				});
			sessionLoadPromises.set(cwd, loadPromise);
			return loadPromise;
		},
		[setSessionLoadingCwds, setSessionsMap],
	);

	// 订阅在 renderer 生命周期内只装一次（模块级 guard），因此这里不能闭包捕获会变的值，
	// 需要的 cwd 一律调用时从 store 现读。
	const loadSessionsRef = useRef(loadSessions);
	loadSessionsRef.current = loadSessions;
	useEffect(() => {
		if (!imSubscribed) {
			imSubscribed = true;
			window.agent567.im.onSessionChanged(() => {
				// Claw 会话写在独立的 IM cwd 下（ADR-0005），fs watcher 监听的也是它；
				// 桌面「对话」cwd 不会被 sidecar 写，但保留刷新以兼容历史路径。
				const imCwd = store.get(defaultImConversationCwdAtom);
				if (imCwd) void loadSessionsRef.current(imCwd);
				const cwd = store.get(defaultConversationCwdAtom);
				if (cwd && cwd !== imCwd) void loadSessionsRef.current(cwd);
			});
		}
		if (!sessionListSubscribed) {
			sessionListSubscribed = true;
			window.agent567.session.onSessionsChanged(({ cwd, sessionPath, session }) => {
				if (session && isUsableFirstMessage(session.firstMessage)) {
					setSessionsMap((prev) => {
						const sessions = prev.get(cwd) ?? [];
						const existingIndex = sessions.findIndex((item) => item.path === sessionPath);
						const nextSessions = sessions.slice();
						if (existingIndex === -1) {
							nextSessions.unshift({
								id: session.id,
								path: sessionPath,
								cwd: session.cwd,
								firstMessage: session.firstMessage,
								modifiedAt: session.modifiedAt,
							});
							const pending = pendingLocalSessions.get(cwd) ?? new Map<string, SessionInfo>();
							pending.set(sessionPath, nextSessions[0]);
							pendingLocalSessions.set(cwd, pending);
						} else {
							const existing = nextSessions[existingIndex];
							nextSessions[existingIndex] = {
								...existing,
								firstMessage: isUsableFirstMessage(existing.firstMessage)
									? existing.firstMessage
									: session.firstMessage,
								modifiedAt: Math.max(existing.modifiedAt, session.modifiedAt),
							};
						}
						return new Map([...prev, [cwd, nextSessions]]);
					});
				}
				// 上面已经就地补过了；全量重拉合并到一次，别每个事件都拉一趟。
				scheduleSessionReload(cwd, (target) => void loadSessionsRef.current(target));
			});
		}
		// Intentionally no cleanup: the listener lives for the renderer's
		// lifetime, mirroring the singleton-style hooks (useAppInit, etc.).
		// loadSessionsRef 刻意不进 deps：订阅只装一次，靠 ref 拿最新闭包。
	}, [setSessionsMap, store]);

	const refreshProjects = useCallback(async () => {
		try {
			// Read project list from app-specific config file (not shared with CLI)
			const config = await window.agent567.config.get();
			const entries = config.projects.map((entry) => ({ cwd: entry.path, name: entry.name, sessionCount: 0 }));

			// Read meta.json for each project in parallel to determine type
			const metaResults = await Promise.all(
				entries.map(async (entry) => {
					const meta = await window.agent567.project.readMeta(entry.cwd);
					const rawType = meta?.type as string | undefined;
					const type: ProjectType = rawType === "batch" ? rawType : "normal";
					return { ...entry, type };
				}),
			);

			// 虚拟注入默认「对话」项目，置于最前，且过滤掉用户误手动加入的同名条目。
			const defaultCwd = config.defaultConversationCwd ?? "";
			const filtered = defaultCwd ? metaResults.filter((p) => p.cwd !== defaultCwd) : metaResults;
			const all: Project[] = defaultCwd
				? [
						{
							cwd: defaultCwd,
							name: DEFAULT_CONVERSATION_PROJECT_NAME,
							sessionCount: 0,
							type: "normal" as const,
							isDefault: true,
						},
						...filtered,
					]
				: filtered;
			setProjects(all);

			// 首屏只加载默认会话与已展开项目；其它项目在展开时局部加载。
			const projectCwds = new Set(all.map((project) => project.cwd));
			const cwdsToLoad = new Set([...store.get(expandedProjectsAtom)].filter((cwd) => projectCwds.has(cwd)));
			if (defaultCwd) cwdsToLoad.add(defaultCwd);

			if (!didAutoExpand && all.length > 0) {
				didAutoExpand = true;
				setExpandedProjects(new Set<string>([all[0].cwd]));
				cwdsToLoad.add(all[0].cwd);
			}
			for (const cwd of cwdsToLoad) void loadSessions(cwd);
		} finally {
			setProjectsInitialized(true);
		}
	}, [loadSessions, setExpandedProjects, setProjects, setProjectsInitialized, store]);

	// 订阅只装一次，靠 ref 拿到最新的 refreshProjects（与上面的会话订阅同一套写法）。
	const refreshProjectsRef = useRef(refreshProjects);
	refreshProjectsRef.current = refreshProjects;
	useEffect(() => {
		if (projectsChangedSubscribed) return;
		projectsChangedSubscribed = true;
		window.agent567.config.onProjectsChanged(() => {
			void refreshProjectsRef.current();
		});
		// 同上：刻意不退订，订阅与 renderer 同寿命。
	}, []);

	/** Register all project changes through the main-process service. */
	const createProject = useCallback(
		async (name: string): Promise<string> => {
			const project = await window.agent567.project.create({ name, ifExists: "reject" }).catch((cause: unknown) => {
				const message = ipcErrorMessage(cause);
				switch (message) {
					case "PROJECT_PATH_ARCHIVED":
						throw new Error(i18n.t("project:newProjectDialog.archived"));
					case "PROJECT_PATH_REGISTERED":
						throw new Error(i18n.t("project:newProjectDialog.registered"));
					case FILE_EXPLORER_ENTRY_EXISTS_ERROR:
						throw new Error(i18n.t("project:newProjectDialog.folderExists"));
					default:
						throw new Error(message);
				}
			});
			await refreshProjects();
			setExpandedProjects((prev) => new Set([...prev, project.path]));
			return project.path;
		},
		[refreshProjects, setExpandedProjects],
	);

	const openProjectPath = useCallback(
		async (path: string): Promise<string> => {
			const project = await window.agent567.project.open({ path });
			await refreshProjects();
			setExpandedProjects((prev) => new Set([...prev, project.path]));
			void loadSessions(project.path);
			return project.path;
		},
		[refreshProjects, setExpandedProjects, loadSessions],
	);

	const openProject = useCallback(async () => {
		try {
			const cwd = await window.agent567.dialog.selectFolder();
			return cwd ? await openProjectPath(cwd) : null;
		} catch (cause) {
			store.set(confirmDialogAtom, {
				title: i18n.t("project:addProjectSplash.openFailed"),
				message: ipcErrorMessage(cause),
				confirmLabel: i18n.t("common:actions.close"),
				variant: "danger",
				onConfirm: () => {},
			});
			return null;
		}
	}, [openProjectPath, store]);

	const expandProject = useCallback(
		(cwd: string) => {
			setExpandedProjects((prev) => {
				if (prev.has(cwd)) return prev;
				void loadSessions(cwd);
				const next = new Set(prev);
				next.add(cwd);
				return next;
			});
		},
		[setExpandedProjects, loadSessions],
	);

	const collapseProject = useCallback(
		(cwd: string) => {
			setExpandedProjects((prev) => {
				if (!prev.has(cwd)) return prev;
				const next = new Set(prev);
				next.delete(cwd);
				return next;
			});
		},
		[setExpandedProjects],
	);

	const toggleProject = useCallback(
		(cwd: string) => {
			setExpandedProjects((prev) => {
				if (prev.has(cwd)) {
					const next = new Set(prev);
					next.delete(cwd);
					return next;
				}
				void loadSessions(cwd);
				const next = new Set(prev);
				next.add(cwd);
				return next;
			});
		},
		[setExpandedProjects, loadSessions],
	);

	const removeProject = useCallback(
		async (cwd: string) => {
			// 默认「对话」项目不允许从列表中移除。
			if (cwd === store.get(defaultConversationCwdAtom)) return;
			const config = await window.agent567.config.get();
			config.projects = config.projects.filter((p) => p.path !== cwd);
			await window.agent567.config.set({ projects: config.projects });
			forgetPendingSessions(cwd);
			await refreshProjects();
		},
		[refreshProjects, store],
	);

	const archiveProject = useCallback(
		async (cwd: string) => {
			if (cwd === store.get(defaultConversationCwdAtom)) return;
			const config = await window.agent567.config.get();
			const entry = config.projects.find((p) => p.path === cwd);
			config.projects = config.projects.filter((p) => p.path !== cwd);
			const archived = config.archivedProjects ?? [];
			if (!archived.some((p) => p.path === cwd)) {
				archived.push(entry ?? { path: cwd });
			}
			await window.agent567.config.set({ projects: config.projects, archivedProjects: archived });
			forgetPendingSessions(cwd);
			await refreshProjects();
		},
		[refreshProjects, store],
	);

	const unarchiveProject = useCallback(
		async (cwd: string) => {
			const config = await window.agent567.config.get();
			const archived = (config.archivedProjects ?? []).filter((p) => p.path !== cwd);
			const projects = config.projects.some((p) => p.path === cwd)
				? config.projects
				: [...config.projects, { path: cwd }];
			await window.agent567.config.set({ projects, archivedProjects: archived });
			await refreshProjects();
		},
		[refreshProjects],
	);

	const deleteArchivedProject = useCallback(async (cwd: string) => {
		const config = await window.agent567.config.get();
		const archived = (config.archivedProjects ?? []).filter((p) => p.path !== cwd);
		await window.agent567.config.set({ archivedProjects: archived });
	}, []);

	/** Remove project from config AND delete from disk */
	const deleteProjectFromDisk = useCallback(
		async (cwd: string) => {
			if (cwd === store.get(defaultConversationCwdAtom)) return;
			// 会话存储在按 cwd 算出的全局分片目录里，不在项目目录内：先清会话再删目录，
			// 否则同路径重建同名项目时旧会话会连同产物一起复活。清理必须发生在项目仍
			// 注册于 config 时——分片 root 由 config.projects 推导（composition.ts）。
			await window.agent567.session.deleteAllForCwd(cwd);
			const config = await window.agent567.config.get();
			config.projects = config.projects.filter((p) => p.path !== cwd);
			const archived = (config.archivedProjects ?? []).filter((p) => p.path !== cwd);
			await window.agent567.config.set({ projects: config.projects, archivedProjects: archived });
			await window.agent567.fs.delete(cwd);
			await refreshProjects();
		},
		[refreshProjects, store],
	);

	const deleteSession = useCallback(
		async (_cwd: string, sessionPath: string) => {
			await window.agent567.session.delete(sessionPath);
			for (const pending of pendingLocalSessions.values()) pending.delete(sessionPath);
			removePinnedSessions([sessionPath]);
			// 定时任务 session：同步删掉「自动化」里的执行记录，否则历史列表会残留。
			if (store.get(automationSessionLinksAtom).has(sessionPath)) {
				setAutomationSessionLinks((prev) => {
					if (!prev.has(sessionPath)) return prev;
					const next = new Map(prev);
					next.delete(sessionPath);
					return next;
				});
				// 驱动正在展示的执行历史重新拉取。
				setScheduledRecordsVersion((v) => v + 1);
			}
			setSessionsMap((prev) => {
				// ADR-0007: 「对话」项目下的 session.cwd 是 per-session 子目录，但
				// sessionsMap 的 key 仍是项目根。这里不再用传入的 cwd 反查，而是
				// 遍历所有桶把命中 sessionPath 的条目摘掉，避免侧栏不刷新。
				const next = new Map(prev);
				for (const [key, sessions] of prev) {
					const filtered = sessions.filter((s) => s.path !== sessionPath);
					if (filtered.length !== sessions.length) next.set(key, filtered);
				}
				return next;
			});
		},
		[removePinnedSessions, setSessionsMap, store, setAutomationSessionLinks, setScheduledRecordsVersion],
	);

	/**
	 * 保证本地 sessionsMap 有该 session 条目。
	 * - 不存在：插入（用于首条 prompt 发出时，JSONL 尚未含用户消息）。
	 * - 已存在但 name/firstMessage 仍是空或 "(no messages)"：用 info 补齐，
	 *   避免侧栏/标题卡在「未命名会话」（openSession 后 listSessions 常先写占位行）。
	 * 已有真实 name 的条目不覆盖。
	 */
	const ensureLocalSession = useCallback(
		(cwd: string, info: SessionInfo) => {
			setSessionsMap((prev) => {
				const sessions = prev.get(cwd) ?? [];
				const idx = sessions.findIndex((s) => s.path === info.path);
				if (idx < 0) {
					const pending = pendingLocalSessions.get(cwd) ?? new Map<string, SessionInfo>();
					pending.set(info.path, info);
					pendingLocalSessions.set(cwd, pending);
					const next = new Map(prev);
					next.set(cwd, [...sessions, info]);
					return next;
				}
				const existing = sessions[idx];
				const patchFirst = !isUsableFirstMessage(existing.firstMessage) && isUsableFirstMessage(info.firstMessage);
				const patchName = !existing.name && !!info.name;
				if (!patchFirst && !patchName) {
					// 仍刷新 modifiedAt，让侧栏排序贴近「刚发过消息」。
					if (info.modifiedAt <= existing.modifiedAt) return prev;
					const updated = sessions.slice();
					updated[idx] = { ...existing, modifiedAt: info.modifiedAt };
					const next = new Map(prev);
					next.set(cwd, updated);
					return next;
				}
				const updated = sessions.slice();
				updated[idx] = {
					...existing,
					firstMessage: patchFirst ? info.firstMessage : existing.firstMessage,
					name: patchName ? info.name : existing.name,
					modifiedAt: Math.max(existing.modifiedAt, info.modifiedAt),
				};
				const next = new Map(prev);
				next.set(cwd, updated);
				return next;
			});
		},
		[setSessionsMap],
	);

	const applyLocalRename = useCallback(
		(cwd: string, sessionPath: string, name: string) => {
			setSessionsMap((prev) => {
				const next = new Map(prev);
				const sessions = next.get(cwd);
				if (sessions) {
					next.set(
						cwd,
						sessions.map((s) => (s.path === sessionPath ? { ...s, name } : s)),
					);
				}
				return next;
			});
		},
		[setSessionsMap],
	);

	const renameSession = useCallback(
		async (cwd: string, sessionPath: string, name: string) => {
			await window.agent567.session.rename(sessionPath, name);
			applyLocalRename(cwd, sessionPath, name);
		},
		[applyLocalRename],
	);

	return {
		refreshProjects,
		loadSessions,
		createProject,
		openProject,
		openProjectPath,
		removeProject,
		archiveProject,
		unarchiveProject,
		deleteArchivedProject,
		deleteProjectFromDisk,
		expandProject,
		collapseProject,
		toggleProject,
		deleteSession,
		renameSession,
		applyLocalRename,
		ensureLocalSession,
		removePinnedSessions,
		forgetPendingSessions,
	};
}

/**
 * 动作 + 项目/会话状态。只给真的要渲染列表的调用方用（侧栏面板）；
 * 只需要动作的地方用 {@link useProjectActions}，避免被高频 atom 唤醒。
 */
export function useProjects() {
	const actions = useProjectActions();
	const projects = useAtomValue(projectsAtom);
	const projectsInitialized = useAtomValue(projectsInitializedAtom);
	const sessionsMap = useAtomValue(sessionsMapAtom);
	const sessionLoadingCwds = useAtomValue(sessionLoadingCwdsAtom);
	const expandedProjects = useAtomValue(expandedProjectsAtom);

	return {
		...actions,
		projects,
		projectsInitialized,
		sessionsMap,
		sessionLoadingCwds,
		expandedProjects,
	};
}
