// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import settings from "@/shared/i18n/locales/zh/settings.json";
import type { Api567SiteUsage, SiteUsageQuery } from "@/shared/local-usage-log";
import { SiteUsagePanel } from "./components/SiteUsagePanel";
import { UsageMetricsCards } from "./components/UsageMetricsCards";
import { useUsageLogData } from "./hooks/useUsageLogData";

vi.mock("@tanstack/react-router", () => ({ useSearch: () => ({}) }));
const i18n = createInstance();

beforeAll(async () => {
	await i18n.use(initReactI18next).init({
		lng: "zh",
		resources: { zh: { settings } },
		interpolation: { escapeValue: false },
	});
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const firstRow = { time: 1000, group: "", model: "model", requestId: "first", quota: 25, input: 10, output: 4 };
const billing = { perUsd: 100, exchange: 7, symbol: "¥" };

function renderSite(getSiteUsage: (query: SiteUsageQuery) => Promise<Api567SiteUsage>) {
	vi.stubGlobal("agent567", { api567: { getSiteUsage } });
	render(<I18nextProvider i18n={i18n}><SiteUsagePanel signedIn /></I18nextProvider>);
}

it("shows positive consumption and refund subtotals independently of token counts, resets them on paging and switches to refunds and errors", async () => {
	const user = userEvent.setup();
	const getSiteUsage = vi.fn(async ({ type, page }: SiteUsageQuery): Promise<Api567SiteUsage> => {
		const base = { status: "ready", pageSize: 2, billing, total: 1 } as const;
		if (type === 6) return { ...base, rows: [{ ...firstRow, quota: 20 }] };
		if (type === 5) return { ...base, rows: [{ ...firstRow, model: "failed", quota: 0 }] };
		const rows = page === 1
			? [firstRow, { ...firstRow, requestId: "second", quota: 15, input: 3 }]
			: [{ ...firstRow, requestId: "third", quota: 0, input: undefined }];
		return { ...base, total: 3, rows };
	});
	renderSite(getSiteUsage);
	await screen.findByText(/金额 ¥2[.,]80/);
	expect(screen.queryByText("额度 40")).toBeNull();
	expect(screen.getByText("共 3 条")).toBeTruthy();
	expect(screen.getByText("Token 输入 13 · 输出 8")).toBeTruthy();
	expect(screen.getByText(/金额 ¥1[.,]75/)).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "下一页" }));
	expect(await screen.findByText(/请求 ID · third/)).toBeTruthy();
	expect(getSiteUsage.mock.calls[1][0].until).toBe(getSiteUsage.mock.calls[0][0].until);
	expect(screen.queryByText(/金额 ¥2[.,]80/)).toBeNull();
	expect(screen.getAllByText("Token 输入 — · 输出 4")).toHaveLength(2);
	expect(screen.getAllByText(/金额 ¥0[.,]00/)).toHaveLength(2);
	await user.click(screen.getByRole("button", { name: "退款" }));
	expect(await screen.findAllByText(/金额 \+¥1[.,]40/)).toHaveLength(2);
	expect(screen.queryByText("额度 +20")).toBeNull();
	expect(getSiteUsage.mock.calls[2][0].page).toBe(1);
	await user.click(screen.getByRole("button", { name: "错误" }));
	expect(await screen.findByText("failed")).toBeTruthy();
	expect(screen.queryByText(/本页小计|金额|额度/)).toBeNull();
});

it("keeps quota when conversion is unavailable and respects rate limits on refresh", async () => {
	const user = userEvent.setup();
	const getSiteUsage = vi.fn<(query: SiteUsageQuery) => Promise<Api567SiteUsage>>()
		.mockResolvedValueOnce({ status: "ready", total: 1, pageSize: 20, rows: [firstRow] })
		.mockResolvedValue({ status: "limited", retryAt: Date.now() + 60000 });
	renderSite(getSiteUsage);
	expect(await screen.findAllByText("额度 25")).toHaveLength(2);
	expect(screen.getAllByText("金额 —")).toHaveLength(2);
	await user.click(screen.getByRole("button", { name: "刷新账单" }));
	expect(await screen.findByText(/查询过于频繁/)).toBeTruthy();
	expect(screen.queryByText("金额 —")).toBeNull();
	await user.click(screen.getByRole("button", { name: "退款" }));
	expect(getSiteUsage).toHaveBeenCalledTimes(2);
});

function LocalMetrics() {
	const { metrics, searchQuery, setSearchQuery } = useUsageLogData();
	return <>
		<input type="search" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />
		<UsageMetricsCards metrics={metrics} />
	</>;
}

it("recalculates estimated USD and coverage over filtered local calls without pricing unknown calls", async () => {
	const user = userEvent.setup();
	const base = { timestamp: Date.now(), sessionId: "session", sessionName: "example", provider: "test", total: 10, status: "success" };
	const rows = [
		{ ...base, id: "a", model: "first", estimatedCostUsd: 0.03 },
		{ ...base, id: "b", model: "second", estimatedCostUsd: 0.01 },
		{ ...base, id: "c", model: "unknown" },
	];
	vi.stubGlobal("agent567", { api567: { getLocalUsageLog: async () => ({ rows, partial: false }) } });
	render(<I18nextProvider i18n={i18n}><LocalMetrics /></I18nextProvider>);
	expect(await screen.findByText("可估算 2 / 3 次调用")).toBeTruthy();
	expect(screen.getByText(/0[.,]04/)).toBeTruthy();
	const search = screen.getByRole("searchbox");
	await user.type(search, "first");
	expect(screen.getByText(/0[.,]03/)).toBeTruthy();
	await user.clear(search);
	await user.type(search, "unknown");
	expect(screen.getByText("可估算 0 / 1 次调用")).toBeTruthy();
	expect(screen.queryByText(/\$/)).toBeNull();
});
