// @vitest-environment jsdom
import {
	type BatchProject,
	batchProjectsAtom,
	manageSessionsProjectAtom,
	projectsAtom,
	type SessionInfo,
} from "@shared/store/atoms";
import { showToast } from "@shared/store/toast-atoms";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectGroupsSection } from "./ProjectGroupsSection";
import { ProjectsPanelMenus } from "./ProjectsPanelMenus";
import type { ProjectsPanelProps } from "./types";
import { useProjectsPanelModel } from "./useProjectsPanelModel";

vi.mock("@tanstack/react-router", () => ({ useMatches: () => [], useNavigate: () => vi.fn() }));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({ i18n: { language: "zh" }, t: (key: string) => key }),
}));
vi.mock("@shared/hooks/useShortcutBinding", () => ({ useShortcutBinding: () => "mod+k" }));
vi.mock("@shared/lib/committed-paint", () => ({ waitForCommittedPaint: async () => "painted" }));
vi.mock("@shared/store/toast-atoms", () => ({ showToast: vi.fn() }));

const task: BatchProject["tasks"][number] = {
	id: "target",
	name: "Target task",
	cwd: "/batch/target",
	sourcePath: "/input",
	sessionPath: "/sessions/target.jsonl",
	executionMode: "sandbox",
	status: "completed",
	createdAt: 1,
	updatedAt: 2,
};
const batch: BatchProject = {
	id: "/batch",
	name: "Batch group",
	prompt: "",
	concurrency: 1,
	createdAt: 1,
	updatedAt: 2,
	tasks: [task, { ...task, id: "pending", name: "Pending task", status: "pending", sessionPath: undefined }],
};
const other: BatchProject = {
	...batch,
	id: "/other",
	name: "Other group",
	tasks: [{ ...task, id: "other", name: "Other task", cwd: "/other/task", executionMode: "full-access" }],
};

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

function setup() {
	const store = createStore();
	store.set(batchProjectsAtom, [other, batch]);
	store.set(projectsAtom, [{ type: "batch", cwd: batch.id, name: batch.name, sessionCount: 0 }]);
	const api = {
		im: { onSessionChanged: vi.fn() },
		config: { onProjectsChanged: vi.fn() },
		session: { onSessionsChanged: vi.fn(), listSessions: vi.fn(async () => [] as SessionInfo[]), delete: vi.fn() },
		batchTasks: { onTaskEvent: vi.fn(), deleteTask: vi.fn() },
		agentTeams: { listSidebarConversations: vi.fn(async () => []) },
	};
	vi.stubGlobal("agent567", api);
	const onOpenSession = vi.fn<ProjectsPanelProps["onOpenSession"]>().mockResolvedValue(undefined);
	const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
	return { store, api, onOpenSession, wrapper };
}

function Panel({ onOpenSession }: Pick<ProjectsPanelProps, "onOpenSession">) {
	const model = useProjectsPanelModel({ filter: "all", onOpenSession });
	return (
		<>
			<ProjectGroupsSection model={model} scrollParent={null} />
			<ProjectsPanelMenus model={model} />
		</>
	);
}

async function manageBatch() {
	const context = setup();
	const user = userEvent.setup();
	render(<Panel onOpenSession={context.onOpenSession} />, { wrapper: context.wrapper });
	fireEvent.contextMenu(screen.getByRole("button", { name: batch.name }));
	await user.click(screen.getByRole("button", { name: "manageSessions.title" }));
	return { ...context, user };
}

it("从折叠的批量任务组管理会话，只列出本组已有会话的任务，搜索后按任务目录和执行模式打开", async () => {
	const { user, api, store, onOpenSession } = await manageBatch();
	expect(api.session.listSessions).not.toHaveBeenCalled();
	expect(screen.getByRole("option").textContent).toContain(task.name);
	await user.type(screen.getByRole("combobox"), "target");
	await user.keyboard("{Enter}");
	expect(store.get(manageSessionsProjectAtom)).toBeNull();
	await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith(task.cwd, task.sessionPath, "sandbox"));
});

it("批量任务会话保留置顶，隐藏改名、删除和清空，组消失后显示空列表", async () => {
	const { user, store, api } = await manageBatch();
	expect(screen.queryByText("manageSessions.clearAll")).toBeNull();
	await user.click(screen.getByRole("button", { name: /: Target task/ }));
	expect(screen.getByText("contextMenu.pin")).toBeTruthy();
	expect(screen.queryByText("contextMenu.rename")).toBeNull();
	expect(screen.queryByText("contextMenu.delete")).toBeNull();
	act(() => store.set(batchProjectsAtom, [other]));
	expect(await screen.findByText("manageSessions.emptyAll")).toBeTruthy();
	expect(screen.queryByRole("option")).toBeNull();
	expect(api.session.listSessions).not.toHaveBeenCalled();
});

it("展开批量组后，行菜单和多选都不提供删除任务的入口", async () => {
	const { wrapper, onOpenSession } = setup();
	const user = userEvent.setup();
	render(<Panel onOpenSession={onOpenSession} />, { wrapper });
	await user.click(screen.getByRole("button", { name: batch.name }));
	fireEvent.contextMenu(screen.getByText(task.name));
	expect(screen.getByText("contextMenu.pin")).toBeTruthy();
	expect(screen.queryByText("contextMenu.delete")).toBeNull();
	expect(screen.queryByText("contextMenu.rename")).toBeNull();
	await user.keyboard("{Escape}");
	await user.click(screen.getByRole("button", { name: "sidebar.defaultConversation.batchSelect" }));
	await user.click(screen.getByRole("checkbox", { name: task.name }));
	expect(screen.getByText("sidebar.defaultConversation.batchExport")).toBeTruthy();
	expect(screen.queryByText("sidebar.defaultConversation.batchDelete")).toBeNull();
});

it("首帧绘制前任务已重置时，不能改为打开其他组同路径的任务", async () => {
	const { store, wrapper, onOpenSession } = setup();
	const { result } = renderHook(() => useProjectsPanelModel({ filter: "batch", onOpenSession }), { wrapper });
	const entry = result.current.batchProjects.find(({ project }) => project.cwd === batch.id)!;
	await act(async () => {
		result.current.actions.selectBatchSession(batch.id, entry.sessions[0]);
		store.set(batchProjectsAtom, [other, { ...batch, tasks: [{ ...task, sessionPath: "/new.jsonl" }] }]);
	});
	expect(onOpenSession).not.toHaveBeenCalled();
	expect(result.current.activeSessionPath).toBe("");
	expect(showToast).toHaveBeenCalledWith({ variant: "error", message: "manageSessions.operationFailed" });
});

it("会话删除动作不能按路径删除批量任务或其会话文件", async () => {
	const { wrapper, api, onOpenSession } = setup();
	const { result } = renderHook(() => useProjectsPanelModel({ filter: "batch", onOpenSession }), { wrapper });
	const entry = result.current.batchProjects.find(({ project }) => project.cwd === batch.id)!;
	await act(async () => {
		await expect(result.current.actions.deleteConversation(entry.sessions[0])).rejects.toThrow();
	});
	expect(api.batchTasks.deleteTask).not.toHaveBeenCalled();
	expect(api.session.delete).not.toHaveBeenCalled();
});

it("普通项目即使与任务工作目录相同，仍加载并打开自己的会话", async () => {
	const { store, api, wrapper, onOpenSession } = setup();
	const user = userEvent.setup();
	store.set(projectsAtom, [{ type: "normal", cwd: task.cwd, name: "Regular", sessionCount: 1 }]);
	api.session.listSessions.mockResolvedValue([
		{ id: "own", cwd: task.cwd, path: "/ordinary.jsonl", firstMessage: "Ordinary", modifiedAt: 1 },
	]);
	render(<Panel onOpenSession={onOpenSession} />, { wrapper });
	fireEvent.contextMenu(screen.getByRole("button", { name: "Regular" }));
	await user.click(screen.getByRole("button", { name: "manageSessions.title" }));
	expect(api.session.listSessions).toHaveBeenCalledWith(task.cwd);
	expect(screen.getByText("manageSessions.clearAll")).toBeTruthy();
	await user.click(screen.getByRole("option", { name: /Ordinary/ }));
	expect(onOpenSession).toHaveBeenCalledWith(task.cwd, "/ordinary.jsonl");
});
