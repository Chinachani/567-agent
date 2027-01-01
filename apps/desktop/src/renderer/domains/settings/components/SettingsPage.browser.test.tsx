/** @vitest-environment jsdom */

import { initI18n } from "@shared/i18n";
import { pluginWorkspaceViewsAtom } from "@shared/store/atoms";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { createStore, Provider } from "jotai";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { markPluginHostReady } from "../../plugins/runtime/plugin-events";
import { SETTINGS_TAB_LOADERS } from "./settings-tab-loaders";
import { SettingsPage } from "./SettingsPage";

vi.mock("@shared/lib/committed-paint", () => ({ waitForCommittedPaint: async () => undefined }));

beforeAll(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
	markPluginHostReady();
});

beforeEach(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	vi.spyOn(window, "scrollTo").mockImplementation(() => {});
	Element.prototype.scrollIntoView = vi.fn();
	Object.assign(window, {
		agent567: {
			mcp: {
				get: vi.fn(async () => ({ mcpServers: {} })),
				set: vi.fn(async () => undefined),
			},
			auth: { openExternal: vi.fn(async () => undefined) },
			settings: {
				getBrowserTargets: vi.fn(async () => ({
					defaultBrowser: "msedge",
					defaultApplication: "Microsoft Edge",
					available: ["msedge", "chrome"],
				})),
				prepareBrowserTarget: vi.fn(async (id: string) => ({ id })),
			},
			updater: {
				getPreferences: vi.fn(async () => ({
					automaticCheck: true,
					checkIntervalMinutes: 120,
					automaticDownload: true,
					showReminder: true,
				})),
				setPreferences: vi.fn(async (value) => value),
				getReleaseHistory: vi.fn(async () => ({ baselineVersion: "1.6.4", releases: [] })),
			},
			config: { get: vi.fn(async () => ({ notificationsEnabled: true })), set: vi.fn(async () => undefined) },
			appMonitor: { recordEvent: vi.fn() },
		},
	});
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function renderSettingsAt(initialUrl: string, store: ReturnType<typeof createStore>) {
	const root = createRootRoute();
	const settings = createRoute({
		getParentRoute: () => root,
		path: "/settings/$tab",
		component: SettingsPage,
		validateSearch: (search) => search,
	});
	const router = createRouter({
		routeTree: root.addChildren([settings]),
		history: createMemoryHistory({ initialEntries: [initialUrl] }),
	});
	return {
		router,
		loaded: router.load().then(() =>
			render(
				<Provider store={store}>
					<RouterProvider router={router} />
				</Provider>,
			),
		),
	};
}

describe("SettingsPage browser integration", () => {
	it("manages local screen permission on its own page, saves only upon success and revokes both together", async () => {
		const user = userEvent.setup();
		const { loaded } = renderSettingsAt("/settings/extensions?view=screen-control", createStore());
		await loaded;
		expect(await screen.findByRole("heading", { level: 1, name: "屏幕控制" })).toBeTruthy();
		const observe = screen.getByRole("switch", { name: "允许 Agent 观察本机屏幕" });
		const input = screen.getByRole("switch", { name: "允许 Agent 控制本机鼠标键盘" });
		await waitFor(() => expect(observe.hasAttribute("disabled")).toBe(false));
		expect(screen.getByText("屏幕访问已关闭。")).toBeTruthy();
		expect(input.hasAttribute("disabled")).toBe(true);
		const save = vi.mocked(window.agent567.config.set);
		await user.click(observe);
		expect(save).toHaveBeenLastCalledWith({ screenControl: { observeEnabled: true, inputEnabled: false } });
		expect(screen.getByText("仅允许观察主屏，每轮首次查看前需确认。")).toBeTruthy();
		await user.click(input);
		expect(input.getAttribute("aria-checked")).toBe("true");
		await user.click(screen.getByRole("button", { name: "复制示例" }));
		expect(await navigator.clipboard.readText()).toContain("Hello567");
		save.mockRejectedValueOnce(new Error("write failed"));
		await user.click(observe);
		expect(screen.getByRole("alert").textContent).toContain("保存失败");
		expect(screen.getByText("允许观察主屏和申请控制，每次操作都需确认。")).toBeTruthy();
		expect(observe.getAttribute("aria-checked")).toBe("true");
		expect(input.getAttribute("aria-checked")).toBe("true");
		await user.click(observe);
		expect(save).toHaveBeenLastCalledWith({ screenControl: { observeEnabled: false, inputEnabled: false } });
		expect(screen.getByText("屏幕访问已关闭。")).toBeTruthy();
		expect(input.hasAttribute("disabled")).toBe(true);
		expect(input.getAttribute("aria-checked")).toBe("false");
	});

	it("recovers from a failed screen settings read and shows existing permissions", async () => {
		const user = userEvent.setup();
		vi.mocked(window.agent567.config.get)
			.mockRejectedValueOnce(new Error("read failed"))
			.mockResolvedValueOnce({
				projects: [],
				archivedProjects: [],
				workspacePath: "/workspace",
				screenControl: { observeEnabled: true, inputEnabled: true },
			});
		const { loaded } = renderSettingsAt("/settings/extensions?view=screen-control", createStore());
		await loaded;
		await user.click(await screen.findByRole("button", { name: "重新读取" }));
		await waitFor(() => expect(screen.getAllByRole("switch", { checked: true })).toHaveLength(2));
		expect(window.agent567.config.set).not.toHaveBeenCalled();
	});

	it("renders cohesive page header, host connection card, and embedded plugin console when browser plugin is present", async () => {
		const store = createStore();
		store.set(pluginWorkspaceViewsAtom, [
			{
				pluginId: "browser",
				pluginName: "浏览器操作",
				viewId: "console",
				label: "浏览器操作",
				navOrder: 1,
				sidebar: false,
				component: () => (
					<div className="browser-page" data-testid="browser-console">
						<div className="browser-page-inner">
							<header data-browser-hero="">Duplicate hero</header>
							<section data-browser-runtime="">Runtime panel</section>
							<details data-browser-extension="">Duplicate extension</details>
							<section data-browser-prompts="">Example prompts</section>
						</div>
					</div>
				),
			},
		]);

		const { loaded } = renderSettingsAt("/settings/extensions?view=browser%2Fconsole", store);
		await loaded;

		expect(await screen.findByRole("heading", { level: 1, name: "浏览器操作" })).toBeTruthy();
		expect(screen.getByRole("heading", { level: 2, name: "连接当前浏览器" })).toBeTruthy();
		expect(await screen.findByText("未配置")).toBeTruthy();
		expect(screen.getByTestId("browser-console")).toBeTruthy();
		expect(screen.getByText("Runtime panel")).toBeTruthy();
		expect(screen.getByText("Example prompts")).toBeTruthy();
	});

	it("falls back to general settings browser section when browser plugin is absent", async () => {
		await SETTINGS_TAB_LOADERS.general();
		const store = createStore();
		store.set(pluginWorkspaceViewsAtom, []);

		const { router, loaded } = renderSettingsAt("/settings/extensions?view=browser%2Fconsole", store);
		await loaded;

		await waitFor(() => expect(router.state.location.pathname).toBe("/settings/general"));
		expect(router.state.location.search).toEqual({ section: "general-browser-connection" });
		expect(await screen.findByRole("heading", { level: 2, name: "连接当前浏览器" })).toBeTruthy();
		expect(screen.queryByRole("heading", { level: 1, name: "浏览器操作" })).toBeNull();
	});

	it("opens session details and returns to the list within the existing External Session Bridge settings entry", async () => {
		const store = createStore();
		store.set(pluginWorkspaceViewsAtom, []);
		Object.assign(window.agent567, {
			agentBridge: {
				sources: vi.fn(async () => ({
					clients: [{ id: "codex", label: "Codex" }],
					hosts: [],
					projects: [{ path: "/local", hostId: null }],
				})),
				catalog: vi.fn(async () => ({
					sessions: [{ selectionId: "selection-a", displayId: "thread-a", title: "项目交接" }],
				})),
				saved: vi.fn(async () => []),
				status: vi.fn(async () => null),
			},
		});

		const user = userEvent.setup();
		const { router, loaded } = renderSettingsAt("/settings/extensions?view=agent-bridge", store);
		await loaded;

		expect(await screen.findByRole("heading", { level: 1, name: "外部会话桥接" }, { timeout: 3000 })).toBeTruthy();
		await screen.findByRole("option", { name: "/local" });
		await user.selectOptions(screen.getByRole("combobox", { name: "项目" }), "/local");
		await user.click(await screen.findByRole("button", { name: /项目交接/ }));
		expect(screen.getByRole("heading", { level: 1, name: "项目交接" })).toBeTruthy();
		expect(screen.queryByRole("region", { name: "会话" })).toBeNull();
		await user.click(screen.getByRole("button", { name: "返回会话列表" }));
		expect(screen.getByRole("button", { name: /项目交接/ })).toBeTruthy();
		expect(screen.queryByRole("region", { name: "会话投递" })).toBeNull();
		expect(router.state.location.pathname).toBe("/settings/extensions");
		expect(router.state.location.search).toEqual({ view: "agent-bridge" });
	});
});
