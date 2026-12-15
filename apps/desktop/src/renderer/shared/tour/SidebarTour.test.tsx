/** @vitest-environment jsdom */
import { initI18n } from "@shared/i18n";
import { markSetupWizardCompleted } from "@shared/setup-wizard/storage";
import { defaultConversationCwdAtom } from "@shared/store/atoms";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { createStore, Provider } from "jotai";
import { StrictMode } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { CapabilitiesTour } from "./CapabilitiesTour";
import { CAPABILITIES_TOUR_STORAGE_KEY, replayWorkspaceTour, SIDEBAR_TOUR_STORAGE_KEY } from "./constants";
import { SidebarTour } from "./SidebarTour";

const router = vi.hoisted(() => ({ pathname: "/new-session", navigate: vi.fn() }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => router.navigate,
	useMatches: () => [{ pathname: router.pathname }],
}));

beforeAll(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
});

beforeEach(() => {
	router.pathname = "/new-session";
	router.navigate.mockClear();
	vi.stubGlobal("matchMedia", () => ({ matches: true }));
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 80, 120, 32));
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	localStorage.clear();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("waits for setup, highlights visible controls, and keeps the example in its own popover", async () => {
	const user = userEvent.setup();
	const submit = vi.fn();
	render(
		<StrictMode>
			<SidebarTour />
			<button type="button" data-tour="sidebar-nav-new-session">
				新会话
			</button>
			<div data-tour="new-session-mode" />
			<div className="new-session-project-selector" />
			<div data-tour="conversation-model" />
			<form data-tour="conversation-editor" onSubmit={submit}>
				<input defaultValue="保留我的草稿" />
			</form>
			<div aria-hidden="true">
				<button type="button" data-tour="sidebar-nav-knowledge">
					知识库
				</button>
			</div>
			<button type="button" data-tour="sidebar-nav-abilities">
				能力
			</button>
			<div data-theme-surface-root="sidebar.bottomBar" />
		</StrictMode>,
	);
	expect(screen.queryByRole("dialog")).toBeNull();
	act(markSetupWizardCompleted);
	await screen.findByRole("dialog", { name: "从新会话开始" });
	expect(screen.getByText("1 / 7")).toBeTruthy();
	expect(screen.getByText("新会话").getAttribute("aria-controls")).toBe("driver-popover-content");
	const next = () => user.click(screen.getByRole("button", { name: "下一步" }));
	for (const name of ["先选工作模式", "为代码选择项目", "选择回答问题的模型", "试着发一条消息"]) {
		await next();
		await screen.findByRole("dialog", { name });
	}
	expect(screen.getByText(/本地模拟/)).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "模拟发送" }));
	expect(screen.getByRole("status").textContent).toContain("模拟回复");
	expect(screen.getByRole("status").textContent).toContain("确定会议目标");
	expect(screen.getByDisplayValue("保留我的草稿")).toBeTruthy();
	expect(submit).not.toHaveBeenCalled();
	expect(router.navigate).not.toHaveBeenCalled();
	await next();
	await screen.findByRole("dialog", { name: "给任务添加能力" });
	await user.click(screen.getByRole("button", { name: "上一步" }));
	expect(await screen.findByRole("button", { name: "模拟发送" })).toBeTruthy();
	expect(screen.queryByRole("status")).toBeNull();
	await next();
	await next();
	await screen.findByRole("dialog", { name: "找到设置和帮助" });
	await user.click(screen.getByRole("button", { name: "完成" }));
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(localStorage.getItem(SIDEBAR_TOUR_STORAGE_KEY)).toBe("1");
});

it("replays from settings repeatedly without clearing completion or triggering a real session", async () => {
	const user = userEvent.setup();
	localStorage.setItem(SIDEBAR_TOUR_STORAGE_KEY, "1");
	const store = createStore();
	store.set(defaultConversationCwdAtom, "/chat");
	const page = () => (
		<Provider store={store}>
			<SidebarTour />
			{router.pathname === "/new-session" && <div data-tour="conversation-editor" />}
		</Provider>
	);
	router.pathname = "/settings/general";
	const view = render(page());
	for (let attempt = 1; attempt <= 2; attempt++) {
		act(replayWorkspaceTour);
		expect(router.navigate).toHaveBeenCalledTimes(attempt);
		expect(router.navigate).toHaveBeenCalledWith({ to: "/new-session", search: { cwd: "/chat" } });
		router.pathname = "/new-session";
		view.rerender(page());
		await user.click(await screen.findByRole("button", { name: "模拟发送" }));
		expect(localStorage.getItem(SIDEBAR_TOUR_STORAGE_KEY)).toBe("1");
		await user.click(screen.getByRole("button", { name: "跳过" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		router.pathname = "/settings/general";
		view.rerender(page());
	}
});

it("cleans up on route changes, leaves interrupted tours retryable and lets the capabilities tour run independently", async () => {
	markSetupWizardCompleted();
	const page = render(
		<>
			<SidebarTour />
			<div data-tour="conversation-editor" />
		</>,
	);
	await screen.findByRole("button", { name: "模拟发送" });
	router.pathname = "/abilities";
	page.rerender(
		<>
			<SidebarTour />
			<CapabilitiesTour />
			<div data-tour="capabilities-banner" />
		</>,
	);
	expect(screen.queryByRole("button", { name: "模拟发送" })).toBeNull();
	expect(localStorage.getItem(SIDEBAR_TOUR_STORAGE_KEY)).toBeNull();
	await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
	await userEvent.click(screen.getByRole("button", { name: "跳过" }));
	expect(localStorage.getItem(CAPABILITIES_TOUR_STORAGE_KEY)).toBe("1");
});

it("uses the sidebar toggle when the dock is collapsed and skips a newly hidden step", async () => {
	markSetupWizardCompleted();
	const user = userEvent.setup();
	render(
		<>
			<SidebarTour />
			<div inert>
				<button type="button" data-tour="sidebar-nav-new-session">
					新会话
				</button>
			</div>
			<div data-tour="conversation-editor" />
			<button type="button" data-tour="sidebar-nav-abilities">
				能力
			</button>
			<button type="button" title="展开侧边栏">
				展开
			</button>
		</>,
	);
	await screen.findByRole("button", { name: "模拟发送" });
	screen.getByText("能力").hidden = true;
	await user.click(screen.getByRole("button", { name: "下一步" }));
	await screen.findByRole("dialog", { name: "打开侧边栏" });
	expect(screen.getByText("展开").getAttribute("aria-controls")).toBe("driver-popover-content");
	await user.keyboard("{Escape}");
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(localStorage.getItem(SIDEBAR_TOUR_STORAGE_KEY)).toBe("1");
});

it("remembers a skip even before the first highlight animation finishes", async () => {
	markSetupWizardCompleted();
	vi.stubGlobal("matchMedia", () => ({ matches: false }));
	render(
		<>
			<SidebarTour />
			<div data-tour="conversation-editor" />
		</>,
	);
	const skip = await screen.findByRole("button", { name: "跳过" });
	act(() => skip.click());
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(localStorage.getItem(SIDEBAR_TOUR_STORAGE_KEY)).toBe("1");
});

it("waits for the wizard and any open dialog, then runs with only the visible home controls", async () => {
	vi.useFakeTimers();
	const settle = () =>
		act(async () => {
			await vi.advanceTimersByTimeAsync(1000);
		});
	const home = (dialogOpen: boolean) => (
		<>
			<SidebarTour />
			<div className="new-session-project-selector" />
			{dialogOpen && <dialog open aria-label="首次设置" />}
		</>
	);
	const page = render(home(false));
	await settle();
	expect(screen.queryByRole("dialog")).toBeNull();
	page.rerender(home(true));
	act(markSetupWizardCompleted);
	await settle();
	expect(screen.getByRole("dialog", { name: "首次设置" })).toBeTruthy();
	expect(screen.queryByRole("button", { name: "跳过" })).toBeNull();
	page.rerender(home(false));
	await settle();
	expect(screen.getByRole("dialog", { name: "为代码选择项目" })).toBeTruthy();
	expect(screen.getByText("1 / 1")).toBeTruthy();
});
