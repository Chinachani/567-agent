// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { createStore, Provider } from "jotai";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import settings from "@/shared/i18n/locales/zh/settings.json";
import type { Api567BilledSnapshot } from "@/shared/local-usage-log";
import { api567StatusAtom } from "../api567/store/api567-atoms";
import { UsageLogPage } from "./components/UsageLogPage";

vi.mock("@tanstack/react-router", () => ({ useSearch: () => ({}), useRouter: () => ({ history: { push: vi.fn() } }) }));
const i18n = createInstance();
beforeAll(async () => {
	await i18n
		.use(initReactI18next)
		.init({ lng: "zh", resources: { zh: { settings } }, interpolation: { escapeValue: false } });
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function openLog() {
	const store = createStore();
	store.set(api567StatusAtom, { isLoggedIn: true, accountGeneration: 1 });
	const year = new Date().getFullYear();
	const rows = Array.from({ length: 16 }, (_, i) => ({
		id: String(i),
		sessionId: "local",
		sessionName: "Local",
		timestamp: Date.now() + i,
		provider: "fixture",
		model: "model-" + i,
		status: "success",
		total: 10,
	}));
	const months = [
		{ year, month: 0, calls: 18, tokens: 160, reportedCalls: 16, estimatedCalls: 1, estimatedCostUsd: 0.25 },
		{ year: year - 1, month: 11, calls: 9, tokens: 0, reportedCalls: 0, estimatedCalls: 0, estimatedCostUsd: 0 },
	];
	const getLocalUsageLog = vi.fn(async () => ({ rows, months, partial: true, annualPartial: false }));
	const getBilledUsage = vi
		.fn<(year: number) => Promise<Api567BilledSnapshot>>()
		.mockResolvedValue({ status: "ready", quota: 25, billing: { perUsd: 100, symbol: "¥", exchange: 7 } });
	vi.stubGlobal("agent567", { api567: { getLocalUsageLog, getBilledUsage } });
	render(
		<Provider store={store}>
			<I18nextProvider i18n={i18n}>
				<UsageLogPage />
			</I18nextProvider>
		</Provider>,
	);
	return { store, year, getLocalUsageLog, getBilledUsage };
}

it("paginates recent requests without reloading or replacing the trend, then refreshes immediately", async () => {
	const user = userEvent.setup();
	const { getLocalUsageLog, getBilledUsage } = openLog();
	await screen.findByRole("button", { name: /展开调用详情.*model-15/ });
	const trend = screen.getByRole("list", { name: settings.usageLog.chart.title });
	const label = settings.usageLog.table.pagination.replace("{{page}}", "2").replace("{{total}}", "2");
	await user.click(screen.getByRole("button", { name: label }));
	expect(screen.getByRole("button", { name: /展开调用详情.*model-0$/ })).toBeTruthy();
	expect(screen.getByRole("list", { name: settings.usageLog.chart.title })).toBe(trend);
	await user.click(screen.getByRole("button", { name: settings.usageLog.recent }));
	expect(screen.getByRole("button", { name: /展开调用详情.*model-15/ })).toBeTruthy();
	expect(getLocalUsageLog).toHaveBeenCalledTimes(1);
	await user.click(screen.getByRole("button", { name: settings.usageLog.refresh }));
	expect(getLocalUsageLog).toHaveBeenLastCalledWith(true);
	expect(getBilledUsage).not.toHaveBeenCalled();
});

it("uses full monthly totals, isolates site charges, and clears old balances on year and account changes", async () => {
	const user = userEvent.setup();
	const { store, year, getBilledUsage } = openLog();
	await user.click(screen.getByRole("button", { name: settings.usageLog.annual.title }));
	expect(await screen.findByText(/¥1[.,]75/)).toBeTruthy();
	expect(getBilledUsage).toHaveBeenCalledWith(year);
	expect(screen.getByText("可估算 1 / 18 次调用")).toBeTruthy();
	expect(screen.queryByText(settings.usageLog.partialNotice)).toBeNull();
	const table = screen.getByRole("table", { name: settings.usageLog.annual.byMonth });
	expect(within(table).getByText(/0[.,]25/)).toBeTruthy();
	expect(within(table).getByText("17")).toBeTruthy();
	getBilledUsage.mockResolvedValueOnce({
		status: "ready",
		quota: 0,
		billing: { perUsd: 100, symbol: "¥", exchange: 7 },
	});
	await user.click(screen.getByRole("button", { name: settings.usageLog.annual.previous }));
	expect(await screen.findByText(/¥0[.,]00/)).toBeTruthy();
	expect(getBilledUsage).toHaveBeenLastCalledWith(year - 1);
	expect(screen.getByText("可估算 0 / 9 次调用")).toBeTruthy();
	expect(within(table).getAllByText("—")).toHaveLength(2);
	await act(async () => {
		store.set(api567StatusAtom, { isLoggedIn: false, accountGeneration: 2 });
	});
	expect(screen.getByText(settings.usageLog.site["signed-out"])).toBeTruthy();
	expect(screen.queryByText(/¥/)).toBeNull();
	expect(getBilledUsage).toHaveBeenCalledTimes(2);
});
