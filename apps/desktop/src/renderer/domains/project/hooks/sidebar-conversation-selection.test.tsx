// @vitest-environment jsdom
import { renamingSessionPathAtom, runningSessionPathsAtom, sessionContextMenuAtom } from "@shared/store/atoms";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SidebarConversationInfo } from "../services/sidebar-conversation-projection";
import { useDefaultSessionListModel } from "./useDefaultSessionListModel";
import { useProjectGroupModel } from "./useProjectGroupModel";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }),
}));

const ordinarySession: SidebarConversationInfo = {
	kind: "conversation",
	id: "ordinary-session",
	path: "C:/sessions/ordinary.jsonl",
	cwd: "C:/project",
	firstMessage: "Continue unfinished work",
	modifiedAt: 2,
};

const teamSession: SidebarConversationInfo = {
	kind: "agent-team",
	id: "team-session",
	path: "C:/sessions/team.jsonl",
	cwd: "C:/team-workspaces/team-session",
	firstMessage: "Team task",
	modifiedAt: 3,
	teamId: "team",
	teamSessionId: "team-session",
	memberAvatarUrls: [],
	sessionTitle: "Team task",
};

const sessions = [ordinarySession, teamSession];
const noop = (): void => {};
const wrapper = ({ children }: PropsWithChildren): JSX.Element => <Provider>{children}</Provider>;

function runningWrapper(path: string): ({ children }: PropsWithChildren) => JSX.Element {
	const store = createStore();
	store.set(runningSessionPathsAtom, new Set([path]));
	return ({ children }: PropsWithChildren): JSX.Element => <Provider store={store}>{children}</Provider>;
}

describe("sidebar conversation selection", () => {
	it("numbers matching titles before sorting or collapsing and keeps rename and selection bound to the session", () => {
		const store = createStore();
		const select = vi.fn();
		const items = ["b", "a", "c"].map((id) => ({
			...ordinarySession,
			id,
			path: "/demo/" + id,
			name: id === "c" ? "1 · Draft" : "Draft",
		}));
		const { result, rerender } = renderHook(
			(list: SidebarConversationInfo[]) => {
				const props = {
					activeSessionPath: "/demo/b",
					activeTeamSessionId: "",
					onRenameSession: noop,
					onSelectSession: select,
					sessions: list,
				};
				const defaults = useDefaultSessionListModel({ ...props, cwd: "/demo", filter: "conversation" });
				const project = useProjectGroupModel({
					...props,
					isExpanded: true,
					onCollapse: noop,
					onExpand: noop,
					onNavigateProject: noop,
					onNewSession: noop,
					project: { cwd: "/demo", sessionCount: 3, type: "normal" },
				});
				return { defaults, project };
			},
			{ initialProps: items, wrapper: ({ children }) => <Provider store={store}>{children}</Provider> },
		);
		for (const rows of [result.current.defaults.sessions, result.current.project.sessionViews]) {
			expect(rows.find((row) => row.active)?.label).toBe("3 · Draft");
			expect(new Set(rows.map((row) => row.label)).size).toBe(3);
		}
		rerender([...items].reverse().map((item, i) => ({ ...item, modifiedAt: i })));
		const active = result.current.defaults.sessions.find((row) => row.active)!;
		expect(active.label).toBe("3 · Draft");
		result.current.defaults.actions.select(active.session);
		expect(select).toHaveBeenCalledWith("/demo", expect.objectContaining({ id: "b", name: "Draft" }));
		act(() => store.set(renamingSessionPathAtom, active.path));
		expect(result.current.project.sessionViews.find((row) => row.renaming)?.label).toBe("Draft");
		expect(result.current.defaults.sessions.find((row) => row.renaming)?.label).toBe("Draft");
	});

	it("selects only the Team conversation in the default conversation list when an ordinary path is stale", () => {
		const { result } = renderHook(
			() =>
				useDefaultSessionListModel({
					activeSessionPath: ordinarySession.path,
					activeTeamSessionId: teamSession.teamSessionId,
					cwd: ordinarySession.cwd,
					filter: "conversation",
					onRenameSession: noop,
					onSelectSession: noop,
					sessions,
				}),
			{ wrapper },
		);

		expect(result.current.sessions.filter((session) => session.active).map((session) => session.key)).toEqual([
			"agent-team:team-session",
		]);
	});

	it("selects only the Team conversation inside a project when an ordinary path is stale", () => {
		const { result } = renderHook(
			() =>
				useProjectGroupModel({
					activeSessionPath: ordinarySession.path,
					activeTeamSessionId: teamSession.teamSessionId,
					isExpanded: true,
					onCollapse: noop,
					onExpand: noop,
					onNavigateProject: noop,
					onNewSession: noop,
					onRenameSession: noop,
					onSelectSession: noop,
					project: { cwd: ordinarySession.cwd, name: "OpenVetta", sessionCount: sessions.length, type: "normal" },
					sessions,
				}),
			{ wrapper },
		);

		expect(result.current.sessionViews.filter((session) => session.active).map((session) => session.key)).toEqual([
			"agent-team:team-session",
		]);
	});

	it("marks Team conversations as running in both sidebar placements", () => {
		const defaultList = renderHook(
			() =>
				useDefaultSessionListModel({
					activeSessionPath: "",
					activeTeamSessionId: "",
					cwd: ordinarySession.cwd,
					filter: "conversation",
					onRenameSession: noop,
					onSelectSession: noop,
					sessions: [teamSession],
				}),
			{ wrapper: runningWrapper(teamSession.path) },
		);
		const projectList = renderHook(
			() =>
				useProjectGroupModel({
					activeSessionPath: "",
					activeTeamSessionId: "",
					isExpanded: true,
					onCollapse: noop,
					onExpand: noop,
					onNavigateProject: noop,
					onNewSession: noop,
					onRenameSession: noop,
					onSelectSession: noop,
					project: { cwd: ordinarySession.cwd, name: "OpenVetta", sessionCount: 1, type: "normal" },
					sessions: [teamSession],
				}),
			{ wrapper: runningWrapper(teamSession.path) },
		);

		expect(defaultList.result.current.sessions[0]?.running).toBe(true);
		expect(projectList.result.current.sessionViews[0]?.running).toBe(true);
	});

	it("opens a mutable Team context menu from the default conversation list", () => {
		const store = createStore();
		const { result } = renderHook(
			() =>
				useDefaultSessionListModel({
					activeSessionPath: "",
					activeTeamSessionId: "",
					cwd: ordinarySession.cwd,
					filter: "conversation",
					onRenameSession: noop,
					onSelectSession: noop,
					sessions: [teamSession],
				}),
			{ wrapper: ({ children }) => <Provider store={store}>{children}</Provider> },
		);
		act(() =>
			result.current.actions.openContextMenu(
				{ clientX: 24, clientY: 36 } as React.MouseEvent,
				teamSession,
			),
		);

		expect(store.get(sessionContextMenuAtom)).toEqual({
			x: 24,
			y: 36,
			session: teamSession,
			allowMutations: true,
			// 下方对话列表里的 Team 会话与普通会话一样可打标签。
			canTag: true,
		});
	});

	it("opens the same mutable Team context menu inside a project", () => {
		const store = createStore();
		const { result } = renderHook(
			() =>
				useProjectGroupModel({
					activeSessionPath: "",
					activeTeamSessionId: "",
					isExpanded: true,
					onCollapse: noop,
					onExpand: noop,
					onNavigateProject: noop,
					onNewSession: noop,
					onRenameSession: noop,
					onSelectSession: noop,
					project: { cwd: ordinarySession.cwd, name: "OpenVetta", sessionCount: 1, type: "normal" },
					sessions: [teamSession],
				}),
			{ wrapper: ({ children }) => <Provider store={store}>{children}</Provider> },
		);
		const preventDefault = vi.fn();

		act(() =>
			result.current.actions.openSessionContextMenu(
				{ clientX: 48, clientY: 72, preventDefault } as unknown as React.MouseEvent,
				teamSession,
			),
		);

		expect(preventDefault).toHaveBeenCalledOnce();
		expect(store.get(sessionContextMenuAtom)).toEqual({
			x: 48,
			y: 72,
			session: teamSession,
			allowMutations: true,
			// 项目内的会话行没有承载标签筛选的入口，不给打标。
			canTag: false,
		});
	});

	it("renames a Team session through the Team service from either sidebar placement", async () => {
		const renameSession = vi.fn(async () => ({}) as never);
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: { agentTeams: { renameSession } },
		});
		const { result } = renderHook(
			() =>
				useDefaultSessionListModel({
					activeSessionPath: "",
					activeTeamSessionId: "",
					cwd: ordinarySession.cwd,
					filter: "conversation",
					onRenameSession: noop,
					onSelectSession: noop,
					sessions: [teamSession],
				}),
			{ wrapper },
		);

		act(() => result.current.actions.rename(teamSession, "Renamed team"));
		await waitFor(() => expect(renameSession).toHaveBeenCalledWith(
			{ id: teamSession.teamSessionId, coordinationSessionPath: teamSession.path },
			"Renamed team",
		));
	});
});

it("mixes external sessions by update time only in expanded ordinary projects", async () => {
	const catalog = vi.fn(async () => ({
		sessions: [{ displayId: "thread", targetId: "stable", selectionId: "short", updatedAt: 5, title: "Review" }],
	}));
	vi.stubGlobal("agent567", {
		agentBridge: {
			sources: async () => ({
				projects: [{ path: ordinarySession.cwd, hostId: null }],
				clients: [{ id: "codex", label: "Codex" }], hosts: [],
			}),
			saved: async () => [],
			catalog,
		},
	});
	try {
		const { result, rerender, unmount } = renderHook(
			({ selectionMode, isDefault, isExpanded }) => useProjectGroupModel({
				activeSessionPath: "external:stable",
				activeTeamSessionId: "",
				isExpanded,
				selectionMode,
				onCollapse: noop,
				onExpand: noop,
				onNavigateProject: noop,
				onNewSession: noop,
				onRenameSession: noop,
				onSelectSession: noop,
				project: { cwd: ordinarySession.cwd, name: "Example", sessionCount: 1, type: "normal", isDefault },
				sessions: [ordinarySession],
			}),
			{ wrapper, initialProps: { selectionMode: false, isDefault: false, isExpanded: false } },
		);
		expect(catalog).not.toHaveBeenCalled();
		rerender({ selectionMode: false, isDefault: false, isExpanded: true });
		await waitFor(() => expect(result.current.sessionViews).toHaveLength(2));
		expect(result.current.sessionViews[0]).toMatchObject({ active: true, label: "Codex · Review" });
		expect(result.current.sessionViews[1]).toMatchObject({ showSource: true, path: ordinarySession.path });
		rerender({ selectionMode: true, isDefault: false, isExpanded: true });
		expect(result.current.sessionViews.map((row) => row.path)).toEqual([ordinarySession.path]);
		rerender({ selectionMode: false, isDefault: true, isExpanded: true });
		expect(result.current.sessionViews.map((row) => row.path)).toEqual([ordinarySession.path]);
		unmount();
	} finally {
		vi.unstubAllGlobals();
	}
});
