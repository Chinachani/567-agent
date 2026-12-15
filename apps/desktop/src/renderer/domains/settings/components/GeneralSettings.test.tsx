/** @vitest-environment jsdom */

import { initI18n } from "@shared/i18n";
import { SETUP_WIZARD_OPEN_EVENT } from "@shared/setup-wizard/storage";
import { updaterStateAtom } from "@shared/store/atoms";
import { REPLAY_TOUR_EVENT } from "@shared/tour/constants";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { createStore, Provider } from "jotai";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { DesktopRuntimeConfigurationService } from "../../../../main/runtime-configuration/runtime-configuration-service";
import { GeneralSettings } from "./GeneralSettings";

let configuration: DesktopRuntimeConfigurationService;

beforeAll(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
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
	const settings: Record<string, unknown> = {};
	configuration = new DesktopRuntimeConfigurationService({
		readAgentSettings: () => settings,
		updateAgentSettings: (mutate) => mutate(settings),
		logger: { info: vi.fn(), warn: vi.fn() },
	});
	Object.assign(window, {
		agent567: {
			runtimeConfiguration: configuration,
			mcp: { get: async () => ({ mcpServers: {} }) },
			settings: {
				getBrowserTargets: async () => ({
					defaultBrowser: "msedge",
					defaultApplication: "Microsoft Edge",
					available: ["msedge"],
				}),
			},
			updater: {
				getPreferences: async () => ({
					automaticCheck: true,
					checkIntervalMinutes: 120,
					automaticDownload: true,
					showReminder: true,
				}),
				setPreferences: vi.fn(async (value) => value),
				getReleaseHistory: async () => ({ baselineVersion: "1.5.0", releases: [] }),
			},
			shell: { openExternal: vi.fn() },
			config: { get: async () => ({ notificationsEnabled: true }), set: vi.fn() },
			appMonitor: { recordEvent: vi.fn() },
		},
	});
});
afterEach(async () => {
	cleanup();
	vi.unstubAllGlobals();
	await configuration.close();
});

it("saves positive tool round limits in usage preferences and remembers the number when disabled", async () => {
	const user = userEvent.setup();
	const open = () =>
		render(
			<Provider store={createStore()}>
				<GeneralSettings />
			</Provider>,
		);
	const page = open();
	const section = within(screen.getByRole("region", { name: "使用体验" }));
	const toggle = section.getByRole("switch", { name: "限制工具调用轮数" });
	const input = section.getByRole("textbox", { name: "每次提问最多调用几轮工具" }) as HTMLInputElement;
	const save = section.getByRole("button", { name: "保存" });
	await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
	expect(toggle.getAttribute("aria-checked")).toBe("false");
	expect(input.disabled).toBe(true);
	await user.click(toggle);
	expect(input.value).toBe("8");
	for (const invalid of ["0", "1.5", "-2", "1e3", "9007199254740992"]) {
		await user.clear(input);
		await user.type(input, invalid);
		expect(input.getAttribute("aria-invalid")).toBe("true");
		expect(save.hasAttribute("disabled")).toBe(true);
	}
	await user.clear(input);
	await user.type(input, "3");
	await user.click(save);
	await waitFor(() => expect(configuration.readTurnLimits("conversation").maxToolRounds).toBe(3));
	await user.click(toggle);
	await user.click(save);
	await waitFor(() => expect(configuration.readTurnLimits("conversation").maxToolRounds).toBeUndefined());
	page.unmount();
	open();
	expect((await screen.findByDisplayValue("3")).hasAttribute("disabled")).toBe(true);
});

it("groups usage help and initial setup with distinct purposes and retains backup", async () => {
	const user = userEvent.setup();
	const onSetup = vi.fn();
	const onReplay = vi.fn();
	window.addEventListener(REPLAY_TOUR_EVENT, onReplay);
	window.addEventListener(SETUP_WIZARD_OPEN_EVENT, onSetup);
	try {
		render(
			<Provider store={createStore()}>
				<GeneralSettings />
			</Provider>,
		);
		const help = screen.getByRole("region", { name: "帮助与入门" });
		expect(within(help).getByText(/语言、外观/)).toBeTruthy();
		await user.click(within(help).getByRole("button", { name: "重放新手引导" }));
		expect(onReplay).toHaveBeenCalledOnce();
		expect(onSetup).not.toHaveBeenCalled();
		expect(screen.queryByRole("dialog")).toBeNull();
		await user.click(within(help).getByRole("button", { name: "重新设置" }));
		expect(onSetup).toHaveBeenCalledOnce();
		expect(screen.getByRole("region", { name: "数据与备份" })).toBeTruthy();
		expect(screen.getByLabelText("备份密码（8–128 个字符）")).toBeTruthy();
	} finally {
		window.removeEventListener(REPLAY_TOUR_EVENT, onReplay);
		window.removeEventListener(SETUP_WIZARD_OPEN_EVENT, onSetup);
	}
});

it("composes the version row, one download progress and saved update controls in the real settings page", async () => {
	const store = createStore();
	store.set(updaterStateAtom, {
		phase: "downloading",
		currentVersion: "1.5.0",
		latestVersion: "1.5.1",
		progress: 0.44,
		downloadedBytes: 30_300_000,
		totalBytes: 68_500_000,
	});
	render(
		<Provider store={store}>
			<GeneralSettings />
		</Provider>,
	);
	expect(screen.getByText("版本")).toBeTruthy();
	expect(screen.getByText("1.5.0")).toBeTruthy();
	expect(screen.getByText("正在下载 1.5.1 · 44% · 30.3 / 68.5 MB")).toBeTruthy();
	expect(screen.getAllByRole("progressbar")).toHaveLength(1);
	await screen.findByRole("switch", { name: "自动下载更新" });
	expect(screen.getByRole("button", { name: "查看说明" })).toBeTruthy();
});

it("saves a download source from the real selector and keeps the custom address flow available", async () => {
	const user = userEvent.setup();
	render(
		<Provider store={createStore()}>
			<GeneralSettings />
		</Provider>,
	);
	await screen.findByRole("switch", { name: "自动检查更新" });
	await user.click(screen.getByRole("button", { name: i18n.t("settings:updateSource.title") }));
	await user.click(screen.getByRole("button", { name: i18n.t("settings:updateSource.accelerated") }));
	await waitFor(() => expect(window.agent567.config.set).toHaveBeenCalledWith({ updateSource: "auto" }));
	await user.click(screen.getByRole("button", { name: i18n.t("settings:updateSource.title") }));
	await user.click(screen.getByRole("button", { name: i18n.t("settings:updateSource.fixedProxy") }));
	await waitFor(() => expect(window.agent567.config.set).toHaveBeenCalledWith({ updateSource: "gh-proxy" }));
	expect(await screen.findByRole("status")).toBeTruthy();
	await user.click(screen.getByRole("button", { name: i18n.t("settings:updateSource.title") }));
	await user.click(screen.getByRole("button", { name: i18n.t("settings:updateSource.custom") }));
	expect(screen.getByRole("textbox", { name: i18n.t("settings:updateSource.custom") })).toBeTruthy();
});
