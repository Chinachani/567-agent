// @vitest-environment jsdom
import {
	activeSessionAtom,
	batchProjectsAtom,
	conversationTagsAtom,
	defaultConversationFilterAtom,
	expandedBatchProjectsAtom,
	sidebarFilterAtom,
	confirmDialogAtom,
	defaultImConversationCwdAtom,
	pendingSessionOpenAtom,
	runningSessionPathsAtom,
	type SessionInfo,
} from "@shared/store/atoms";
import { showToast } from "@shared/store/toast-atoms";
import { act, renderHook } from "@testing-library/react";
import { getDefaultStore, useAtomValue } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 性能合同：selectSession（openSessionByTarget）的身份必须在 sessionsMap 换引用后
 * 保持稳定。它被传进每个 memo 的 ProjectGroup；任何一次 listSessions 回填都会换
 * Map 引用，若回调跟着换身份，所有项目组的 memo 会被整排击穿。
 * 同时点击时必须读到最新的 sessionsMap（不能因为身份稳定而闭包住旧值）。
 */

const navigateSpy = vi.fn();
const waitForCommittedPaintSpy = vi.fn();
let routeMatches: Array<{ pathname: string; params: Record<string, string> }> = [{ pathname: "/", params: {} }];
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigateSpy,
	useMatches: () => routeMatches,
}));

vi.mock("@shared/lib/committed-paint", () => ({
	waitForCommittedPaint: (options?: unknown) => waitForCommittedPaintSpy(options),
}));

vi.mock("@domains/batch-tasks/hooks/useBatchTasks", () => ({
	useBatchTasks: () => ({ deleteTask: vi.fn(), deleteProject: vi.fn() }),
}));

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }),
}));

const useProjectsMock = vi.fn();
vi.mock("@shared/store/toast-atoms", () => ({ showToast: vi.fn() }));
vi.mock("../../../../hooks/useProjects", () => ({
	useProjects: () => useProjectsMock(),
	forgetPendingSessions: vi.fn(),
}));
vi.mock("../../../../hooks/useTeamSidebarConversations", () => ({
	useTeamSidebarConversations: () => ({ conversations: [], loading: false }),
}));

const { useProjectsPanelModel } = await import("./useProjectsPanelModel.js");

function makeSession(path: string, cwd: string): SessionInfo {
	return {
		id: path,
		path,
		cwd,
		firstMessage: "hi",
		modifiedAt: 1,
		access: { readHistory: true, resume: true, rename: true, delete: true },
	} as SessionInfo;
}

function projectsState(sessionsMap: Map<string, SessionInfo[]>) {
	return {
		projects: [],
		projectsInitialized: true,
		sessionsMap,
		sessionLoadingCwds: new Set<string>(),
		expandedProjects: new Set<string>(),
		expandProject: vi.fn(),
		collapseProject: vi.fn(),
		deleteSession: vi.fn(),
		renameSession: vi.fn(),
		archiveProject: vi.fn(),
		removeProject: vi.fn(),
		deleteProjectFromDisk: vi.fn(),
		loadSessions: vi.fn(),
		removePinnedSessions: vi.fn(),
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

describe("useProjectsPanelModel.selectSession", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		getDefaultStore().set(runningSessionPathsAtom, new Set<string>());
		getDefaultStore().set(confirmDialogAtom, null);
		getDefaultStore().set(defaultImConversationCwdAtom, "");
	});

	beforeEach(() => {
		navigateSpy.mockClear();
		navigateSpy.mockResolvedValue(undefined);
		waitForCommittedPaintSpy.mockReset();
		waitForCommittedPaintSpy.mockResolvedValue("painted");
		routeMatches = [{ pathname: "/", params: {} }];
		useProjectsMock.mockReset();
		getDefaultStore().set(activeSessionAtom, null);
		getDefaultStore().set(pendingSessionOpenAtom, null);
	});

	it("sessionsMap 换引用后 selectSession 身份不变", () => {
		const cwd = "/repo/a";
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [makeSession("s1", cwd)]]])));
		const onOpenSession = vi.fn().mockResolvedValue(undefined);
		const { result, rerender } = renderHook(() =>
			useProjectsPanelModel({ filter: "all", onOpenSession }),
		);
		const first = result.current.actions.selectSession;

		useProjectsMock.mockReturnValue(
			projectsState(new Map([[cwd, [makeSession("s1", cwd), makeSession("s2", cwd)]]])),
		);
		rerender();

		expect(result.current.actions.selectSession).toBe(first);
	});

	it("身份稳定的同时读取的是最新 sessionsMap", async () => {
		const cwd = "/repo/a";
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [makeSession("s1", cwd)]]])));
		const onOpenSession = vi.fn().mockResolvedValue(undefined);
		const { result, rerender } = renderHook(() =>
			useProjectsPanelModel({ filter: "all", onOpenSession }),
		);
		const select = result.current.actions.selectSession;

		// 新回填的列表里 s2 只允许只读查看：应走 viewer 而不是交互式打开。
		const readOnly = makeSession("s2", cwd);
		(readOnly as { access: SessionInfo["access"] }).access = {
			readHistory: true,
			resume: false,
			rename: false,
			delete: false,
		};
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [makeSession("s1", cwd), readOnly]]])));
		rerender();

		await act(async () => {
			select(cwd, { ...readOnly, kind: "conversation" });
			await Promise.resolve();
		});
		expect(onOpenSession).not.toHaveBeenCalled();
		expect(navigateSpy).toHaveBeenCalledWith({
			to: "/viewer/$path",
			params: { path: encodeURIComponent("s2") },
		});

		await act(async () => {
			select(cwd, { ...makeSession("s1", cwd), kind: "conversation" });
			await Promise.resolve();
		});
		expect(onOpenSession).toHaveBeenCalledWith(cwd, "s1");
	});

	it("opens an external session by stable target after painting the selection", async () => {
		const cwd = "/repo/work #1";
		const paint = deferred<"painted">();
		waitForCommittedPaintSpy.mockReturnValueOnce(paint.promise);
		useProjectsMock.mockReturnValue(projectsState(new Map()));
		const onOpenSession = vi.fn();
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession }));
		act(() => result.current.actions.selectSession(cwd, {
			kind: "external", id: "target", path: "external:target", cwd, firstMessage: "Codex · Review", modifiedAt: 1,
		}));
		expect(result.current.activeSessionPath).toBe("external:target");
		expect(navigateSpy).not.toHaveBeenCalled();
		await act(async () => paint.resolve("painted"));
		expect(navigateSpy).toHaveBeenCalledWith({
			to: "/external/$cwd/$targetId", params: { cwd: encodeURIComponent(cwd), targetId: "target" },
		});
		expect(onOpenSession).not.toHaveBeenCalled();
	});

	it("Team 会话直接进入 Team 路由，不走普通会话恢复", async () => {
		const cwd = "/repo/a";
		const paint = deferred<"painted">();
		waitForCommittedPaintSpy.mockReturnValueOnce(paint.promise);
		useProjectsMock.mockReturnValue(projectsState(new Map()));
		const onOpenSession = vi.fn().mockResolvedValue(undefined);
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession }));

		act(() => {
			result.current.actions.selectSession(cwd, {
				kind: "agent-team",
				id: "team-session-1",
				path: "/team/session.jsonl",
				cwd: "/team/workspace",
				firstMessage: "Ship it",
				modifiedAt: 1,
				teamId: "team-1",
				teamSessionId: "team-session-1",
				memberAvatarUrls: ["/master.webp", "/executor.webp"],
				sessionTitle: "Ship it",
			});
		});

		expect(result.current.activeTeamSessionId).toBe("team-session-1");
		expect(result.current.activeSessionPath).toBe("");
		expect(onOpenSession).not.toHaveBeenCalled();
		expect(navigateSpy).not.toHaveBeenCalled();

		await act(async () => {
			paint.resolve("painted");
			await paint.promise;
			await Promise.resolve();
		});

		expect(navigateSpy).toHaveBeenCalledWith({
			to: "/agent-teams/$teamId/sessions/$sessionId",
			params: { teamId: "team-1", sessionId: "team-session-1" },
		});
	});

	it("点击普通会话时先切换高亮，首帧绘制后才开始恢复内容", async () => {
		const cwd = "/repo/a";
		const target = makeSession("s1", cwd);
		const paint = deferred<"painted">();
		const opened = deferred<void>();
		waitForCommittedPaintSpy.mockReturnValueOnce(paint.promise);
		routeMatches = [
			{
				pathname: "/agent-teams/team-old/sessions/team-session-old",
				params: { sessionId: "team-session-old" },
			},
		];
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [target]]])));
		const onOpenSession = vi.fn().mockReturnValue(opened.promise);
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession }));

		act(() => {
			result.current.actions.selectSession(cwd, { ...target, kind: "conversation" });
		});

		expect(result.current.activeSessionPath).toBe("s1");
		expect(result.current.activeTeamSessionId).toBe("");
		expect(waitForCommittedPaintSpy).toHaveBeenCalledWith({ timeoutMs: null });
		expect(onOpenSession).not.toHaveBeenCalled();

		await act(async () => {
			paint.resolve("painted");
			await paint.promise;
			await Promise.resolve();
		});

		expect(onOpenSession).toHaveBeenCalledWith(cwd, "s1");
		// `openSession` may spend time before its canonical pending/active state reaches
		// this tree. The click-owned selection must not be released in that gap.
		expect(result.current.activeSessionPath).toBe("s1");
		expect(result.current.activeTeamSessionId).toBe("");

		await act(async () => {
			getDefaultStore().set(activeSessionAtom, { cwd, sessionPath: "s1", runtimeId: "runtime-s1" });
			opened.resolve();
			await opened.promise;
		});
		expect(result.current.activeSessionPath).toBe("s1");
	});

	it("打开操作先结束而活动会话稍后提交时，高亮不会退回旧会话", async () => {
		const cwd = "/repo/a";
		const paint = deferred<"painted">();
		waitForCommittedPaintSpy.mockReturnValueOnce(paint.promise);
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [makeSession("old", cwd), makeSession("next", cwd)]]])));
		getDefaultStore().set(activeSessionAtom, { cwd, sessionPath: "old", runtimeId: "runtime-old" });
		const onOpenSession = vi.fn().mockResolvedValue(undefined);
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession }));

		act(() => result.current.actions.selectSession(cwd, { ...makeSession("next", cwd), kind: "conversation" }));
		expect(result.current.activeSessionPath).toBe("next");
		await act(async () => {
			paint.resolve("painted");
			await paint.promise;
			await Promise.resolve();
		});
		expect(result.current.activeSessionPath).toBe("next");

		act(() => getDefaultStore().set(activeSessionAtom, { cwd, sessionPath: "next", runtimeId: "runtime-next" }));
		expect(result.current.activeSessionPath).toBe("next");
	});

	it("上一会话的待打开状态尚未清理时，切换普通会话不会出现新旧新高亮", async () => {
		const cwd = "/repo/a";
		const paint = deferred<"painted">();
		waitForCommittedPaintSpy.mockReturnValueOnce(paint.promise);
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [makeSession("old", cwd), makeSession("next", cwd)]]])));
		getDefaultStore().set(activeSessionAtom, { cwd, sessionPath: "old", runtimeId: "runtime-old" });
		getDefaultStore().set(pendingSessionOpenAtom, { cwd, sessionPath: "old", interactionId: "old-open" });
		const onOpenSession = vi.fn(async () => {
			getDefaultStore().set(activeSessionAtom, { cwd, sessionPath: "next", runtimeId: "runtime-next" });
		});
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession }));
		expect(result.current.activeSessionPath).toBe("old");

		act(() => result.current.actions.selectSession(cwd, { ...makeSession("next", cwd), kind: "conversation" }));
		expect(result.current.activeSessionPath).toBe("next");
		await act(async () => {
			paint.resolve("painted");
			await paint.promise;
			await Promise.resolve();
		});
		expect(result.current.activeSessionPath).toBe("next");
		act(() => getDefaultStore().set(pendingSessionOpenAtom, null));
		expect(result.current.activeSessionPath).toBe("next");
	});

	it("旧会话迁移到新路径后，高亮跟随实际打开的会话路径", async () => {
		const cwd = "/repo/a";
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [makeSession("legacy", cwd)]]])));
		getDefaultStore().set(activeSessionAtom, { cwd, sessionPath: "old", runtimeId: "runtime-old" });
		const onOpenSession = vi.fn(async () => {
			getDefaultStore().set(pendingSessionOpenAtom, { cwd, sessionPath: "legacy", interactionId: "migration" });
			getDefaultStore().set(activeSessionAtom, { cwd, sessionPath: "canonical", runtimeId: "runtime-canonical" });
		});
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession }));
		await act(async () => {
			result.current.actions.selectSession(cwd, { ...makeSession("legacy", cwd), kind: "conversation" });
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(result.current.activeSessionPath).toBe("legacy");
		act(() => getDefaultStore().set(pendingSessionOpenAtom, null));
		expect(result.current.activeSessionPath).toBe("canonical");
	});

	it("旧普通会话待打开时切换 Team，会一直高亮目标 Team 会话", async () => {
		const cwd = "/repo/a";
		useProjectsMock.mockReturnValue(projectsState(new Map()));
		getDefaultStore().set(activeSessionAtom, { cwd, sessionPath: "old", runtimeId: "runtime-old" });
		getDefaultStore().set(pendingSessionOpenAtom, { cwd, sessionPath: "old", interactionId: "old-open" });
		const { result, rerender } = renderHook(() =>
			useProjectsPanelModel({ filter: "all", onOpenSession: vi.fn().mockResolvedValue(undefined) }),
		);
		act(() => result.current.actions.selectSession(cwd, {
			kind: "agent-team", id: "next", path: "/team/next.jsonl", cwd,
			firstMessage: "Next", modifiedAt: 2, teamId: "team-1", teamSessionId: "next",
			memberAvatarUrls: [], sessionTitle: "Next",
		}));
		expect(result.current.activeTeamSessionId).toBe("next");
		await act(async () => Promise.resolve());
		routeMatches = [{ pathname: "/agent-teams/team-1/sessions/next", params: { sessionId: "next" } }];
		rerender();
		expect(result.current.activeTeamSessionId).toBe("next");
		expect(result.current.activeSessionPath).toBe("");
		act(() => getDefaultStore().set(pendingSessionOpenAtom, null));
		expect(result.current.activeTeamSessionId).toBe("next");
		expect(result.current.activeSessionPath).toBe("");
	});

	it("打开会话失败后清除临时高亮", async () => {
		const cwd = "/repo/a";
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [makeSession("next", cwd)]]])));
		const onOpenSession = vi.fn(async () => {
			getDefaultStore().set(activeSessionAtom, null);
		});
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession }));
		await act(async () => {
			result.current.actions.selectSession(cwd, { ...makeSession("next", cwd), kind: "conversation" });
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(result.current.activeSessionPath).toBe("");
	});

	it("Team 跳转先结束而路由稍后提交时，高亮不会退回旧会话", async () => {
		const paint = deferred<"painted">();
		waitForCommittedPaintSpy.mockReturnValueOnce(paint.promise);
		routeMatches = [{ pathname: "/agent-teams/team-1/sessions/old", params: { sessionId: "old" } }];
		useProjectsMock.mockReturnValue(projectsState(new Map()));
		const { result, rerender } = renderHook(() =>
			useProjectsPanelModel({ filter: "all", onOpenSession: vi.fn().mockResolvedValue(undefined) }),
		);
		act(() => result.current.actions.selectSession("/repo/a", {
			kind: "agent-team", id: "next", path: "/team/next.jsonl", cwd: "/repo/a",
			firstMessage: "Next", modifiedAt: 2, teamId: "team-1", teamSessionId: "next",
			memberAvatarUrls: [], sessionTitle: "Next",
		}));
		await act(async () => {
			paint.resolve("painted");
			await paint.promise;
			await Promise.resolve();
		});
		expect(result.current.activeTeamSessionId).toBe("next");
		routeMatches = [{ pathname: "/agent-teams/team-1/sessions/next", params: { sessionId: "next" } }];
		rerender();
		expect(result.current.activeTeamSessionId).toBe("next");
	});

	it("点击下方对话区域的会话时同样立即切换高亮", async () => {
		const cwd = "/default/conversations";
		const target = makeSession("default-s1", cwd);
		const paint = deferred<"painted">();
		const opened = deferred<void>();
		waitForCommittedPaintSpy.mockReturnValueOnce(paint.promise);
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [target]]])));
		const onOpenSession = vi.fn().mockReturnValue(opened.promise);
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession }));

		act(() => {
			result.current.actions.defaultSelectSession(cwd, { ...target, kind: "conversation" });
		});

		expect(result.current.activeSessionPath).toBe("default-s1");
		expect(onOpenSession).not.toHaveBeenCalled();

		await act(async () => {
			paint.resolve("painted");
			await paint.promise;
			await Promise.resolve();
		});

		expect(onOpenSession).toHaveBeenCalledWith(cwd, "default-s1");
		expect(result.current.activeSessionPath).toBe("default-s1");

		await act(async () => {
			getDefaultStore().set(activeSessionAtom, {
				cwd,
				sessionPath: "default-s1",
				runtimeId: "runtime-default-s1",
			});
			opened.resolve();
			await opened.promise;
		});
		expect(result.current.activeSessionPath).toBe("default-s1");
	});

	it("连续点击多个会话时只打开最后一次选择", async () => {
		const cwd = "/repo/a";
		const first = makeSession("s1", cwd);
		const second = makeSession("s2", cwd);
		const firstPaint = deferred<"painted">();
		const secondPaint = deferred<"painted">();
		waitForCommittedPaintSpy.mockReturnValueOnce(firstPaint.promise).mockReturnValueOnce(secondPaint.promise);
		useProjectsMock.mockReturnValue(projectsState(new Map([[cwd, [first, second]]])));
		const onOpenSession = vi.fn().mockResolvedValue(undefined);
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession }));

		act(() => {
			result.current.actions.selectSession(cwd, { ...first, kind: "conversation" });
			result.current.actions.selectSession(cwd, { ...second, kind: "conversation" });
		});

		expect(result.current.activeSessionPath).toBe("s2");
		await act(async () => {
			firstPaint.resolve("painted");
			secondPaint.resolve("painted");
			await Promise.all([firstPaint.promise, secondPaint.promise]);
			await Promise.resolve();
		});

		expect(onOpenSession).toHaveBeenCalledTimes(1);
		expect(onOpenSession).toHaveBeenCalledWith(cwd, "s2");
	});

	it.each(["conversation", "claw"] as const)(
		"清空 %s 时复核列表和运行状态，完成后保留后来打开的会话",
		async (scope) => {
			const store = getDefaultStore();
			const cwd = "/chat";
			const bucket = scope === "claw" ? "/im" : cwd;
			store.set(defaultImConversationCwdAtom, "/im");
			const sessions = new Map([[bucket, [makeSession("first", bucket)]]]);
			const state = projectsState(sessions);
			useProjectsMock.mockReturnValue(state);
			const deletion = deferred<void>();
			const clear = vi.fn(() => deletion.promise);
			vi.stubGlobal("vetta", { session: { clearDefaultConversation: clear } });
			const { result, rerender } = renderHook(() =>
				useProjectsPanelModel({ filter: "all", onOpenSession: vi.fn() }),
			);
			const request = () => {
				const actions = result.current.actions;
				act(() => (scope === "claw" ? actions.clearClaw(cwd) : actions.clearConversation(cwd)));
				return store.get(confirmDialogAtom)!;
			};
			const first = request();
			state.sessionsMap = new Map([[bucket, [makeSession("first", bucket), makeSession("new", bucket)]]]);
			rerender();
			await first.onConfirm(false);
			expect(showToast).toHaveBeenCalledWith({ variant: "error", message: "manageSessions.listChanged" });
			const second = request();
			store.set(runningSessionPathsAtom, new Set(["new"]));
			await second.onConfirm(false);
			expect(clear).not.toHaveBeenCalled();
			store.set(runningSessionPathsAtom, new Set<string>());
			act(() => store.set(activeSessionAtom, { cwd: bucket, sessionPath: "first", runtimeId: "old" }));
			const clearing = request().onConfirm(false);
			expect(clear).toHaveBeenCalledWith(scope);
			act(() => store.set(activeSessionAtom, { cwd: "/another", sessionPath: "other", runtimeId: "current" }));
			deletion.resolve();
			await clearing;
			expect(state.removePinnedSessions).toHaveBeenCalledWith(new Set(["first", "new"]));
			expect(state.loadSessions).toHaveBeenCalledWith(bucket);
			expect(store.get(activeSessionAtom)?.sessionPath).toBe("other");
			expect(navigateSpy).not.toHaveBeenCalled();
		},
	);

	it("运行中及只读会话在多选删除时仍会受保护", async () => {
		const state = projectsState(new Map());
		useProjectsMock.mockReturnValue(state);
		const { result } = renderHook(() => useProjectsPanelModel({ filter: "all", onOpenSession: vi.fn() }));
		const session = makeSession("s1", "/project");
		getDefaultStore().set(runningSessionPathsAtom, new Set(["s1"]));
		await expect(result.current.actions.deleteConversation({ ...session, kind: "conversation" })).rejects.toThrow();
		getDefaultStore().set(runningSessionPathsAtom, new Set<string>());
		await expect(
			result.current.actions.deleteConversation({
				...session,
				kind: "conversation",
				access: { readHistory: true, resume: false, rename: false, delete: false },
			}),
		).rejects.toThrow();
		expect(state.deleteSession).not.toHaveBeenCalled();
	});

	it("批量删除完成时不会清空用户已经切换到的会话", async () => {
		const cwdA = "/repo/a";
		const cwdB = "/repo/b";
		const deletion = deferred<void>();
		const state = projectsState(new Map());
		state.deleteSession.mockReturnValue(deletion.promise);
		useProjectsMock.mockReturnValue(state);
		getDefaultStore().set(activeSessionAtom, {
			cwd: cwdA,
			sessionPath: "session-a",
			runtimeId: "runtime-a",
		});
		const { result, rerender } = renderHook(() =>
			useProjectsPanelModel({ filter: "all", onOpenSession: vi.fn() }),
		);
		let deletionTask!: Promise<void>;
		act(() => {
			deletionTask = result.current.actions.deleteConversation({
				...makeSession("session-a", cwdA),
				kind: "conversation",
			});
		});

		getDefaultStore().set(activeSessionAtom, {
			cwd: cwdB,
			sessionPath: "session-b",
			runtimeId: "runtime-b",
		});
		routeMatches = [{ pathname: "/session/$path", params: { path: "session-b" } }];
		rerender();
		navigateSpy.mockClear();

		await act(async () => {
			deletion.resolve();
			await deletionTask;
		});

		expect(getDefaultStore().get(activeSessionAtom)?.sessionPath).toBe("session-b");
		expect(navigateSpy).not.toHaveBeenCalled();
	});
});

describe("workspace follow", () => {
	const store = getDefaultStore();
	const project = { cwd: "/repo", type: "normal" as const, name: "repo", sessionCount: 2 };
	const home = { ...project, isDefault: true, cwd: "/chat" };
	const state = {
		...projectsState(new Map([["/chat", [makeSession("tagged", "/chat"), makeSession("plain", "/chat")]]])),
		projects: [project, home],
	};
	const task = {
		id: "task",
		name: "Task",
		cwd: "/repo",
		sessionPath: "batch-session",
		sourcePath: "/input",
		status: "completed" as const,
		createdAt: 1,
		updatedAt: 2,
	};
	const batch = {
		id: "batch-id",
		name: "Batch",
		createdAt: 1,
		updatedAt: 2,
		prompt: "",
		concurrency: 1,
		tasks: [task],
	};
	const mount = () =>
		renderHook(() => useProjectsPanelModel({ filter: useAtomValue(sidebarFilterAtom), onOpenSession: vi.fn() }));
	beforeEach(() => {
		state.expandProject.mockClear();
		useProjectsMock.mockReturnValue(state);
		routeMatches = [{ pathname: "/", params: {} }];
		store.set(activeSessionAtom, null);
		store.set(pendingSessionOpenAtom, null);
		store.set(defaultImConversationCwdAtom, "/im");
		store.set(batchProjectsAtom, [batch]);
		store.set(expandedBatchProjectsAtom, new Set());
		store.set(defaultConversationFilterAtom, "conversation");
		store.set(sidebarFilterAtom, "all");
	});
	afterEach(() => {
		store.set(activeSessionAtom, null);
		store.set(batchProjectsAtom, []);
		store.set(defaultConversationFilterAtom, "conversation");
		store.set(defaultImConversationCwdAtom, "");
		store.set(sidebarFilterAtom, "all");
		store.set(conversationTagsAtom, { tags: [], assignments: {} });
	});

	it("reveals the history owner of a worktree once and respects the user's subsequent filter and collapse", () => {
		store.set(sidebarFilterAtom, "batch");
		store.set(activeSessionAtom, { cwd: "/worktrees/branch", listCwd: "/repo", sessionPath: "s", runtimeId: "r" });
		const { result, rerender } = mount();
		expect(result.current.filteredProjects).toEqual([project]);
		expect(state.expandProject).toHaveBeenCalledExactlyOnceWith("/repo");
		act(() => store.set(sidebarFilterAtom, "batch"));
		useProjectsMock.mockReturnValue({ ...state, sessionsMap: new Map(state.sessionsMap) });
		rerender();
		expect(result.current.filteredProjects).toEqual([]);
		expect(state.expandProject).toHaveBeenCalledOnce();
		act(() => store.set(activeSessionAtom, { cwd: "/repo", sessionPath: "next", runtimeId: "r2" }));
		expect(result.current.filteredProjects).toEqual([project]);
	});

	it("prefers the matching task path over an ordinary cwd and preserves a compatible filter", () => {
		store.set(sidebarFilterAtom, "normal");
		store.set(activeSessionAtom, { cwd: "/repo", sessionPath: "batch-session", runtimeId: "r" });
		const { result } = mount();
		expect(result.current.showBatchGroup).toBe(true);
		expect(result.current.expandedBatchProjects.has(batch.id)).toBe(true);
		expect(state.expandProject).not.toHaveBeenCalled();
		act(() => store.set(sidebarFilterAtom, "normal"));
		act(() => store.set(activeSessionAtom, { cwd: "/repo", sessionPath: "other", runtimeId: "r2" }));
		expect(store.get(sidebarFilterAtom)).toBe("normal");
	});

	it("follows project routes including an empty batch and does not follow stale sessions on settings", () => {
		store.set(activeSessionAtom, { cwd: "/im", sessionPath: "im-session", runtimeId: "r" });
		store.set(batchProjectsAtom, [{ ...batch, tasks: [] }]);
		store.set(sidebarFilterAtom, "normal");
		routeMatches = [{ pathname: "/project/batch-id", params: { cwd: batch.id } }];
		const { result, rerender } = mount();
		expect(result.current.showBatchGroup).toBe(true);
		expect(result.current.batchProjects[0].project.cwd).toBe(batch.id);
		act(() => store.set(sidebarFilterAtom, "batch"));
		routeMatches = [{ pathname: "/project/%252Frepo", params: { cwd: "%2Frepo" } }];
		rerender();
		expect(result.current.filteredProjects).toEqual([project]);
		routeMatches = [{ pathname: "/settings", params: {} }];
		rerender();
		expect(store.get(defaultConversationFilterAtom)).toBe("conversation");
	});

	it("switches Claw and default buckets, keeping matching tags and new chat inheritance", () => {
		store.set(conversationTagsAtom, {
			tags: [{ id: "abc", name: "tag", color: "#ff0000", createdAt: 1 }],
			assignments: { tagged: ["abc"] },
		});
		store.set(defaultConversationFilterAtom, "tag:abc");
		store.set(activeSessionAtom, { cwd: "/chat/private", sessionPath: "tagged", runtimeId: "r" });
		const { result, rerender } = mount();
		expect(result.current.defaultConversationFilter).toBe("tag:abc");
		act(() => store.set(activeSessionAtom, { cwd: "/chat/new", sessionPath: "brand-new", runtimeId: "r2" }));
		expect(result.current.defaultConversationFilter).toBe("tag:abc");
		act(() => store.set(activeSessionAtom, { cwd: "/chat/private", sessionPath: "plain", runtimeId: "r3" }));
		expect(result.current.defaultConversationFilter).toBe("conversation");
		act(() => store.set(activeSessionAtom, { cwd: "/im", sessionPath: "im-session", runtimeId: "r4" }));
		expect(result.current.defaultSessionsCwd).toBe("/im");
		act(() => store.set(defaultConversationFilterAtom, "conversation"));
		rerender();
		expect(result.current.defaultSessionsCwd).toBe("/chat");
		act(() => store.set(defaultConversationFilterAtom, "claw"));
		routeMatches = [{ pathname: "/viewer/plain", params: { path: "plain" } }];
		rerender();
		expect(result.current.defaultSessionsCwd).toBe("/chat");
	});

	it("waits for the project list and avoids overriding a newer filter during loading", () => {
		store.set(activeSessionAtom, { cwd: "/repo", sessionPath: "s", runtimeId: "r" });
		useProjectsMock.mockReturnValue({ ...state, projects: [], projectsInitialized: false });
		const { rerender } = mount();
		act(() => store.set(sidebarFilterAtom, "batch"));
		useProjectsMock.mockReturnValue(state);
		rerender();
		expect(store.get(sidebarFilterAtom)).toBe("batch");
		expect(state.expandProject).not.toHaveBeenCalled();
	});

	it("keeps manual filters changed during an in-flight open and resolves legacy worktrees from the history bucket", () => {
		const session = makeSession("branch", "/trees/feature");
		useProjectsMock.mockReturnValue({ ...state, sessionsMap: new Map([["/repo", [session]]]) });
		store.set(pendingSessionOpenAtom, { cwd: "/repo", sessionPath: "opening", interactionId: "open" });
		const { result } = mount();
		act(() => store.set(sidebarFilterAtom, "batch"));
		act(() => {
			store.set(activeSessionAtom, { cwd: "/repo", sessionPath: "opening", runtimeId: "r" });
			store.set(pendingSessionOpenAtom, null);
		});
		expect(result.current.filteredProjects).toEqual([]);
		act(() => store.set(activeSessionAtom, { cwd: "/trees/feature", sessionPath: "branch", runtimeId: "branch" }));
		expect(result.current.filteredProjects).toEqual([project]);
		expect(state.expandProject).toHaveBeenCalledExactlyOnceWith("/repo");
	});
});
