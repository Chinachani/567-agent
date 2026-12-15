// @vitest-environment jsdom
import { confirmDialogAtom, projectContextMenuAtom, runningSessionPathsAtom } from "@shared/store/atoms";
import { showToast } from "@shared/store/toast-atoms";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProjectsPanelModel } from "../components/sidebar/projects/panel/types";
import { useProjectsPanelMenusModel } from "./useProjectsPanelMenusModel";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@shared/store/toast-atoms", () => ({ showToast: vi.fn() }));

// 删除确认后还要摘掉该会话的标签标注，走 preload 的 conversationTags 通道。
const forgetConversations = vi.fn();
vi.stubGlobal("window", Object.assign(globalThis.window, { vetta: { conversationTags: { forgetConversations } } }));

const teamSession = {
	kind: "agent-team" as const,
	id: "team-session",
	path: "C:/sessions/team.jsonl",
	cwd: "C:/team-workspaces/team-session",
	firstMessage: "Team task",
	modifiedAt: 1,
	teamId: "team",
	teamSessionId: "team-session",
	sessionTitle: "Team task",
	memberAvatarUrls: [],
};

function model(deleteSession: ReturnType<typeof vi.fn>): ProjectsPanelModel {
	return {
		defaultConversationFilter: "conversation",
		imCwd: "C:/im",
		projectSessions: () => [],
		actions: { deleteSession },
	} as unknown as ProjectsPanelModel;
}

describe("useProjectsPanelMenusModel", () => {
	it.each(["claw", "conversation"] as const)(
		"checks the actual %s rows and hides clear while filtered or loading",
		(source) => {
			const store = createStore();
			store.set(projectContextMenuAtom, {
				x: 1,
				y: 1,
				project: { name: "home", type: "normal", cwd: "/home", isDefault: true, sessionCount: 1 },
			});
			store.set(runningSessionPathsAtom, new Set([teamSession.path]));
			const current = model(vi.fn());
			current.defaultSessions = [teamSession];
			current.defaultConversationFilter = source;
			const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
			const { result, rerender } = renderHook(() => useProjectsPanelMenusModel(current), { wrapper });
			expect(result.current.defaultScope).toBe(source);
			expect(result.current.clearClawDisabled).toBe(source === "claw");
			expect(result.current.clearConversationDisabled).toBe(source === "conversation");
			current.defaultSessionsLoading = true;
			rerender();
			expect(result.current.defaultScope).toBe(source);
			expect(result.current.actions.clearClaw).toBeUndefined();
			expect(result.current.actions.clearConversation).toBeUndefined();
			current.defaultSessionsLoading = false;
			current.defaultConversationFilter = "tag:work";
			rerender();
			expect(result.current.defaultScope).toBeUndefined();
		},
	);

	it("retains tags if deletion fails or the session starts running during confirmation", async () => {
		forgetConversations.mockClear();
		const store = createStore();
		const deleteSession = vi.fn().mockRejectedValueOnce(new Error("offline"));
		const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
		const { result } = renderHook(() => useProjectsPanelMenusModel(model(deleteSession)), { wrapper });
		act(() => result.current.actions.deleteSession(teamSession));
		await act(async () => {
			await store.get(confirmDialogAtom)?.onConfirm(false);
		});
		expect(showToast).toHaveBeenCalledWith({ variant: "error", message: "manageSessions.operationFailed" });
		act(() => {
			result.current.actions.deleteSession(teamSession);
			store.set(runningSessionPathsAtom, new Set([teamSession.path]));
		});
		await act(async () => {
			await store.get(confirmDialogAtom)?.onConfirm(false);
		});
		expect(deleteSession).toHaveBeenCalledTimes(1);
		expect(forgetConversations).not.toHaveBeenCalled();
	});

	it("asks for confirmation before deleting a Team session and deletes only after confirmation", async () => {
		const store = createStore();
		const deleteSession = vi.fn();
		const wrapper = ({ children }: PropsWithChildren): JSX.Element => <Provider store={store}>{children}</Provider>;
		const { result } = renderHook(() => useProjectsPanelMenusModel(model(deleteSession)), { wrapper });

		act(() => result.current.actions.deleteSession(teamSession));

		const confirmation = store.get(confirmDialogAtom);
		expect(deleteSession).not.toHaveBeenCalled();
		expect(confirmation).toMatchObject({
			title: "sidebar.dialogs.deleteSessionTitle",
			message: "sidebar.dialogs.deleteSessionMessage",
			confirmLabel: "sidebar.dialogs.deleteConfirm",
			variant: "danger",
		});

		await act(async () => {
			await confirmation?.onConfirm(false);
		});
		expect(deleteSession).toHaveBeenCalledWith(teamSession);
		expect(forgetConversations).toHaveBeenCalledWith([teamSession.path]);
	});
});
