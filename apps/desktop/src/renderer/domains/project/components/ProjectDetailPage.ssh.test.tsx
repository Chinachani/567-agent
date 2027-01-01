// @vitest-environment jsdom
import { initI18n } from "@shared/i18n";
import { projectsAtom } from "@shared/store/atoms";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { createStore, Provider } from "jotai";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectRow } from "./sidebar/projects/ProjectRow";
import { ProjectDetailPage } from "./ProjectDetailPage";

const routing = vi.hoisted(() => ({ cwd: "", navigate: vi.fn() }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => routing.navigate,
	useParams: () => ({ cwd: routing.cwd }),
}));

vi.mock("@domains/activity-panel/components/ActivityPanel", () => ({ CurrentScenarioActivityPanel: () => null }));

afterEach(() => vi.unstubAllGlobals());

it("opens remote project rules and starts a new session without loading local collaboration", async () => {
	initI18n();
	await i18n.changeLanguage("zh");
	const cwd = "ssh://host-id/home/dev/remote project";
	routing.cwd = encodeURIComponent(cwd);
	const readCollaboration = vi.fn(async () => {
		throw new Error("Invalid project directory");
	});
	const onCollaborationChanged = vi.fn(() => () => {});
	const readFile = vi.fn(async () => ({ content: "# Remote project rules" }));
	let label = "开发机";
	let notify = () => {};
	vi.stubGlobal("agent567", {
		ssh: {
			listHosts: async () => (label ? [{ id: "host-id", label }] : []),
			onHostsChanged: (handler: () => void) => {
				notify = handler;
				return () => {};
			},
		},
		project: { readCollaboration, onCollaborationChanged },
		fs: { readFile, stat: vi.fn(async () => null) },
	});
	const store = createStore();
	store.set(projectsAtom, [{ cwd, name: "Remote project", isDefault: false, type: "normal", sessionCount: 0 }]);
	render(
		<Provider store={store}>
			<ProjectDetailPage />
		</Provider>,
	);
	const user = userEvent.setup();
	expect(await screen.findByDisplayValue("# Remote project rules")).toBeTruthy();
	expect(await screen.findByTitle("Remote project · 开发机 · /home/dev/remote project")).toBeTruthy();
	expect(screen.getByTitle("开发机 · /home/dev/remote project")).toBeTruthy();
	label = "构建机";
	await act(async () => notify());
	expect(screen.getByTitle("构建机 · /home/dev/remote project")).toBeTruthy();
	label = "";
	await act(async () => notify());
	expect(screen.getByTitle("未登记的 SSH 主机 · /home/dev/remote project")).toBeTruthy();
	expect(screen.queryByText(/host-id/)).toBeNull();
	expect(readFile).toHaveBeenCalledWith(`${cwd}/AGENTS.md`);
	await user.click(screen.getByRole("button", { name: "新会话" }));
	expect(routing.navigate).toHaveBeenCalledWith({ to: "/new-session", search: { cwd } });
	expect(screen.queryByRole("tab", { name: "协作" })).toBeNull();
	expect(screen.queryByText("Invalid project directory")).toBeNull();
	expect(readCollaboration).not.toHaveBeenCalled();
	expect(onCollaborationChanged).not.toHaveBeenCalled();
});

it("uses live SSH labels for row hover and passes the original URI to navigation", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const cwd = "ssh://server-id/srv/Case Sensitive";
	const navigate = vi.fn();
	const listHosts = vi.fn(async () => [{ id: "server-id", label: "Build server" }]);
	vi.stubGlobal("agent567", { ssh: { listHosts, onHostsChanged: () => () => {} } });
	render(
		<ProjectRow
			project={{ cwd, type: "normal", sessionCount: 0 }}
			projectType="normal"
			displayName="Staging"
			expanded={false}
			hasRunning={false}
			isActive={false}
			newSessionTitle="New"
			onNavigateProject={navigate}
			onCollapse={vi.fn()}
			onExpand={vi.fn()}
			onOpenContextMenu={vi.fn()}
			onNewSession={vi.fn()}
		/>,
	);
	expect(await screen.findByTitle("Build server · /srv/Case Sensitive")).toBeTruthy();
	expect(screen.queryByTitle(cwd)).toBeNull();
	await userEvent.setup().click(screen.getByText("Staging"));
	expect(navigate).toHaveBeenCalledWith(cwd);
	expect(listHosts).toHaveBeenCalledOnce();
});
