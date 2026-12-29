// @vitest-environment jsdom
import { ConfirmDialog } from "@shared/components/ui/confirm-dialog";
import {
	confirmDialogAtom,
	conversationTagsAtom,
	manageSessionsProjectAtom,
	runningSessionPathsAtom,
} from "@shared/store/atoms";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SidebarConversationInfo } from "../services/sidebar-conversation-projection";
import { ManageSessionsSplash } from "./ManageSessionsSplash";
import type { ProjectsPanelModel } from "./sidebar/projects/panel/types";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ i18n: { language: "zh" }, t: (key: string) => key }),
}));
vi.mock("@shared/hooks/useShortcutBinding", () => ({ useShortcutBinding: () => "mod+k" }));
vi.mock("@shared/store/toast-atoms", () => ({ showToast: vi.fn() }));

const forgetConversations = vi.fn(async () => undefined);
const project = { cwd: "/demo", name: "Demo", isDefault: true, type: "normal" as const, sessionCount: 3 };
const sessions: SidebarConversationInfo[] = ["alpha", "beta", "gamma"].map((name, index) => ({
	kind: "conversation",
	name,
	id: name,
	path: `/demo/${name}`,
	cwd: project.cwd,
	firstMessage: "",
	modifiedAt: 10 - index,
}));

beforeEach(() => {
	forgetConversations.mockClear();
	vi.stubGlobal("vetta", { conversationTags: { forgetConversations } });
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function setup(filter: ProjectsPanelModel["defaultConversationFilter"] = "conversation") {
	const store = createStore();
	store.set(manageSessionsProjectAtom, project);
	store.set(conversationTagsAtom, {
		tags: [{ id: "design", name: "Design", color: "#ff0000", createdAt: 1 }],
		assignments: { "/demo/beta": ["design"] },
	});
	const actions = {
		loadSessions: vi.fn(),
		defaultSelectSession: vi.fn(),
		renameSession: vi.fn(async (_cwd: string, _path: string, _name: string) => undefined),
		deleteConversation: vi.fn(async (_session: SidebarConversationInfo) => undefined),
	};
	const view = (items: SidebarConversationInfo[]) => {
		const model = {
			defaultConversationFilter: filter,
			defaultSessionsCwd: project.cwd,
			defaultSessions: items,
			actions,
		} as unknown as ProjectsPanelModel;
		return (
			<Provider store={store}>
				<ManageSessionsSplash model={model} />
				<ConfirmDialog />
			</Provider>
		);
	};
	const { rerender } = render(view(sessions));
	return {
		store,
		actions,
		update: (items: SidebarConversationInfo[]) => rerender(view(items)),
		user: userEvent.setup(),
	};
}

function search() {
	return screen.getByPlaceholderText("manageSessions.searchPlaceholder");
}

it("keeps duplicate titles distinct across tag filters and edits only the original title", async () => {
	const { user, actions, update } = setup();
	update(sessions.map((session) => ({ ...session, name: "Draft" })));
	await user.type(search(), "draft");
	expect(screen.getByRole("button", { name: /: 1 · Draft/ })).toBeTruthy();
	await user.click(screen.getByRole("tab", { name: "Design" }));
	await user.click(screen.getByRole("button", { name: /: 2 · Draft/ }));
	await user.click(screen.getByText("contextMenu.rename"));
	const editor = screen.getByDisplayValue("Draft");
	await user.clear(editor);
	await user.type(editor, "Updated{Enter}");
	expect(actions.renameSession).toHaveBeenCalledWith("/demo", "/demo/beta", "Updated");
});

it("opens on the sidebar tag without exposing actions for hidden conversations", async () => {
	const { user } = setup("tag:design");
	expect(screen.getByRole("tab", { selected: true }).textContent).toContain("Design");
	expect(screen.getAllByRole("option")).toHaveLength(1);
	expect(screen.getByRole("option").textContent).toContain("beta");
	expect(screen.queryByText("manageSessions.clearAll")).toBeNull();
	const tabs = screen.getByRole("tablist");
	fireEvent.wheel(tabs, { deltaY: 80 });
	expect(tabs.scrollLeft).toBe(80);
	fireEvent.wheel(tabs, { deltaY: 50, ctrlKey: true });
	expect(tabs.scrollLeft).toBe(80);
	await user.click(screen.getByRole("tab", { name: "manageSessions.tabAll" }));
	expect(screen.getAllByRole("option")).toHaveLength(3);
});

it("limits clear-all to an unfiltered, fully visible project and retains the list on cancel", async () => {
	const { user, actions } = setup();
	const clear = () => screen.queryByText("manageSessions.clearAll");
	expect(clear()).not.toBeNull();
	await user.type(search(), "missing");
	expect(clear()).toBeNull();
	await user.clear(search());
	await user.click(screen.getByRole("tab", { name: "Design" }));
	expect(document.activeElement).toBe(search());
	expect(clear()).toBeNull();
	await user.click(screen.getByRole("tab", { name: "manageSessions.tabAll" }));
	await user.click(screen.getByText("manageSessions.clearAll"));
	await user.click(await screen.findByText("actions.cancel"));
	await waitFor(() => expect(document.activeElement).toBe(search()));
	expect(actions.deleteConversation).not.toHaveBeenCalled();
});

it("keeps Tab inside each step and returns row navigation to the search field", async () => {
	const { user, actions } = setup();
	await waitFor(() => expect(document.activeElement).toBe(search()));
	await user.tab({ shift: true });
	expect(document.activeElement?.textContent).toBe("manageSessions.clearAll");
	await user.tab();
	expect(document.activeElement).toBe(search());
	await user.tab();
	await user.keyboard("{ArrowRight}");
	expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Design", selected: true }));
	await user.keyboard("{ArrowLeft}");
	await user.tab();
	expect(document.activeElement).toBe(screen.getByRole("button", { name: /: alpha/ }));
	await user.keyboard("{ArrowDown}");
	expect(document.activeElement).toBe(search());
	await user.keyboard("{Enter}");
	expect(actions.defaultSelectSession).toHaveBeenCalledWith(project.cwd, sessions[1]);
});

it("rechecks running sessions after clear-all confirmation and skips read-only sessions", async () => {
	const { user, actions, store, update } = setup();
	update([
		sessions[0],
		{
			...sessions[1],
			kind: "conversation",
			modifiedAt: Number.MAX_VALUE,
			access: { readHistory: true, resume: false, rename: false, delete: false },
		},
		sessions[2],
	]);
	await user.click(screen.getByText("manageSessions.clearAll"));
	await waitFor(() => expect(document.activeElement?.textContent).toBe("actions.cancel"));
	await user.tab({ shift: true });
	expect(document.activeElement?.textContent).toBe("sidebar.dialogs.clearConfirm");
	act(() => store.set(runningSessionPathsAtom, new Set(["/demo/gamma"])));
	await user.keyboard("{Enter}");
	expect(actions.deleteConversation).not.toHaveBeenCalled();
	await waitFor(() => expect(document.activeElement).toBe(search()));
	act(() => store.set(runningSessionPathsAtom, new Set<string>()));
	await user.click(screen.getByText("manageSessions.clearAll"));
	const confirm = await screen.findByText("sidebar.dialogs.clearConfirm");
	fireEvent.click(confirm);
	fireEvent.click(confirm);
	await waitFor(() => expect(forgetConversations).toHaveBeenCalledTimes(2));
	expect(actions.deleteConversation.mock.calls.map(([session]) => session.path)).toEqual([
		"/demo/alpha",
		"/demo/gamma",
	]);
});

it("uses the highlighted action, selects the current name and commits once while saving", async () => {
	const { user, actions } = setup();
	let release!: () => void;
	actions.renameSession.mockImplementation(
		() =>
			new Promise<undefined>((resolve) => {
				release = () => resolve(undefined);
			}),
	);
	await waitFor(() => expect(document.activeElement).toBe(search()));
	await user.keyboard("{ArrowDown}{Control>}k{/Control}{ArrowDown}");
	expect(document.activeElement?.textContent).toBe("contextMenu.rename");
	await user.keyboard("{Enter}");
	const editor = screen.getByPlaceholderText<HTMLInputElement>("manageSessions.renamePlaceholder");
	await waitFor(() => {
		expect(document.activeElement).toBe(editor);
		expect(editor.selectionStart).toBe(0);
		expect(editor.selectionEnd).toBe(4);
	});
	fireEvent.keyDown(editor, { key: "Enter", keyCode: 229 });
	expect(actions.renameSession).not.toHaveBeenCalled();
	await user.keyboard("title{Enter}{Enter}");
	expect(actions.renameSession).toHaveBeenCalledTimes(1);
	expect(actions.renameSession).toHaveBeenCalledWith("/demo", "/demo/beta", "title");
	await act(async () => release());
	await waitFor(() => expect(document.activeElement).toBe(search()));
});

it("keeps an unfinished rename after an error, and ignores an old completion after leaving", async () => {
	const { user, actions } = setup();
	actions.renameSession.mockRejectedValueOnce(new Error("offline"));
	await user.click(screen.getByRole("button", { name: /: alpha/ }));
	await user.click(screen.getByText("contextMenu.rename"));
	const editor = screen.getByPlaceholderText("manageSessions.renamePlaceholder");
	fireEvent.change(editor, { target: { value: "retry title" } });
	await user.click(screen.getByRole("button", { name: "actions.save" }));
	expect(await screen.findByRole("alert")).toBeTruthy();
	expect(screen.getByDisplayValue("retry title")).toBe(editor);
	let finish!: () => void;
	actions.renameSession.mockImplementationOnce(
		() =>
			new Promise<undefined>((resolve) => {
				finish = () => resolve(undefined);
			}),
	);
	await user.click(screen.getByRole("button", { name: "actions.save" }));
	await user.keyboard("{Escape}");
	await user.click(screen.getByRole("button", { name: /: gamma/ }));
	await act(async () => finish());
	expect(screen.getByRole("menu", { name: "gamma" })).toBeTruthy();
});

it("keeps confirmation keys out of the session list and rechecks running state before delete", async () => {
	const { user, store, actions } = setup();
	await user.click(screen.getByRole("button", { name: /: beta/ }));
	await user.click(screen.getByText("contextMenu.delete"));
	await waitFor(() => expect(document.activeElement?.textContent).toBe("actions.cancel"));
	await user.keyboard("{Enter}");
	expect(actions.defaultSelectSession).not.toHaveBeenCalled();
	expect(actions.deleteConversation).not.toHaveBeenCalled();
	await waitFor(() => expect(document.activeElement).toBe(search()));
	await user.click(screen.getByRole("button", { name: /: beta/ }));
	await user.click(screen.getByText("contextMenu.delete"));
	act(() => store.set(runningSessionPathsAtom, new Set(["/demo/beta"])));
	await user.click(screen.getByText("sidebar.dialogs.deleteConfirm"));
	expect(actions.deleteConversation).not.toHaveBeenCalled();
	expect(forgetConversations).not.toHaveBeenCalled();
	expect(store.get(confirmDialogAtom)).toBeNull();
});

it("follows the next row after removal and uses the previous one for the last row", async () => {
	const { user, update, actions } = setup();
	await user.click(screen.getByRole("button", { name: /: beta/ }));
	await user.click(screen.getByText("contextMenu.delete"));
	await user.click(screen.getByText("sidebar.dialogs.deleteConfirm"));
	await waitFor(() => expect(forgetConversations).toHaveBeenCalledWith(["/demo/beta"]));
	expect(actions.deleteConversation).toHaveBeenCalledWith(sessions[1]);
	update([sessions[0], sessions[2]]);
	await waitFor(() => expect(screen.getByRole("option", { selected: true }).textContent).toContain("gamma"));
	update([sessions[0]]);
	expect(screen.getByRole("option", { selected: true }).textContent).toContain("alpha");
});
