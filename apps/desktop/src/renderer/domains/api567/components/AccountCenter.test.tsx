// @vitest-environment jsdom
import { initI18n } from "@shared/i18n";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { CenterRequest } from "@/shared/account-center";
import { AccountCenterDialog } from "./AccountCenter";

beforeAll(async () => {
	HTMLElement.prototype.hasPointerCapture ??= () => false;
	HTMLElement.prototype.releasePointerCapture ??= () => {};
	HTMLElement.prototype.scrollIntoView ??= () => {};
	initI18n();
	await i18n.changeLanguage("zh");
});
afterEach(cleanup);
it("removes channel data and confirmation immediately when permissions change", async () => {
	const user = userEvent.setup();
	const accountCenter = vi.fn(async (input: CenterRequest) => ({
		status: "ready",
		ticket: "fixture",
		total: 1,
		pageSize: 20,
		rows:
			"query" in input && input.query.section === "channels"
				? [{ title: "private-channel", fields: { id: 8 }, action: { kind: "channels", id: 8, enabled: false } }]
				: [{ title: "public-profile", fields: {} }],
	}));
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { api567: { accountCenter, deviceGrant: vi.fn(async () => ({ status: "unavailable" })) } },
	});
	const status = { isLoggedIn: true, username: "test", role: 10, channelRead: true, channelOperate: true };
	const view = render(<AccountCenterDialog status={status} onClose={() => {}} />);
	await screen.findByText("public-profile");
	await user.click(screen.getByRole("button", { name: "渠道管理" }));
	await screen.findByText("private-channel");
	await user.click(screen.getByRole("button", { name: "停用" }));
	await screen.findByRole("button", { name: "确认操作" });
	view.rerender(<AccountCenterDialog status={{ ...status, role: 1 }} onClose={() => {}} />);
	await waitFor(() => expect(screen.queryByText(/private-channel/)).toBeNull());
	expect(screen.queryByText("渠道管理")).toBeNull();
	expect(screen.queryByText("站点管理")).toBeNull();
	expect(screen.queryByText("确认操作")).toBeNull();
	expect(accountCenter.mock.calls.every(([request]) => "query" in request)).toBe(true);
});

it("converts wallet and token balances once without leaking the raw quota alongside them", async () => {
	const accountCenter = vi.fn(async () => ({
		status: "ready",
		ticket: "example",
		pageSize: 20,
		total: 1,
		billing: { perUsd: 500000, symbol: "$", exchange: 1 },
		rows: [
			{
				title: "sample",
				fields: { quota: 500000, used: 5000, todayQuota: 50000, todayTokens: 365, remaining: 750000 },
			},
		],
	}));
	Object.defineProperty(window, "agent567", { configurable: true, value: { api567: { accountCenter } } });
	render(<AccountCenterDialog status={{ isLoggedIn: true }} onClose={() => {}} />);
	await screen.findByText("$1.00");
	screen.getByText("$0.01");
	screen.getByText("$0.10");
	screen.getByText("$1.50");
	screen.getByText("365");
	expect(document.body.textContent).not.toMatch(/(?:500|750)[,.]?000/);
});

it("shows a separate token count and requires a second confirmation for balance changes", async () => {
	const user = userEvent.setup();
	const accountCenter = vi.fn(async (input: CenterRequest) => {
		if ("action" in input) return { status: "saved" };
		return {
			status: "ready",
			ticket: "sample",
			pageSize: 20,
			total: 1,
			billing: { perUsd: 100, symbol: "$", exchange: 1 },
			rows:
				input.query.section === "profile"
					? [{ title: "admin", fields: { todayQuota: 250, todayTokens: 888, used: 700 } }]
					: [
							{
								title: "Alice",
								fields: { quota: 800 },
								actions: [{ kind: "adjustQuota", id: 4, mode: "add", value: 0 }],
							},
						],
		};
	});
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { api567: { accountCenter, deviceGrant: vi.fn(async () => ({ status: "unavailable" })) } },
	});
	render(<AccountCenterDialog status={{ isLoggedIn: true, role: 10, username: "operator" }} onClose={() => {}} />);
	await screen.findByText("888");
	screen.getByText("$2.50");
	screen.getByText("$7.00");
	await user.click(screen.getByRole("button", { name: "用户管理" }));
	await user.click(await screen.findByRole("button", { name: "调整余额" }));
	await user.click(screen.getByRole("button", { name: "扣减" }));
	await user.type(screen.getByRole("spinbutton"), "300");
	await user.click(screen.getByRole("button", { name: "核对调整" }));
	screen.getByText("预计余额 $8.00 → $5.00");
	expect(accountCenter.mock.calls.every(([request]) => "query" in request)).toBe(true);
	await user.click(screen.getByRole("button", { name: "确认操作" }));
	expect(accountCenter.mock.calls.filter(([request]) => "action" in request)).toEqual([
		[{ generation: 0, ticket: "sample", action: { kind: "adjustQuota", id: 4, mode: "subtract", value: 300 } }],
	]);
});

it("checks all account section labels and verifies a purchase through the subscriptions view", async () => {
	const user = userEvent.setup();
	const offer = {
		kind: "purchasePlan",
		title: "Monthly",
		id: 11,
		price: 3.75,
		currency: "USD",
		duration: 1,
		durationUnit: "month",
		quota: 456,
		overflow: false,
	};
	const accountCenter = vi.fn(async (input: CenterRequest) => {
		if ("action" in input) return { status: "saved" };
		const section = input.query.section;
		const rows =
			section === "plans"
				? [{ title: "Monthly", fields: {}, actions: [offer] }]
				: section === "models"
					? [
							{
								title: "gpt-6.1-terra",
								vendor: "OpenAI",
								fields: {},
								prices: [{ group: "main", tiers: [{ inputUsd: 2, outputUsd: 10 }] }],
							},
						]
					: [{ title: `fixture-${section}`, fields: {} }];
		return { status: "ready", ticket: "fixture", total: 1, pageSize: 20, rows, vendors: ["OpenAI"], groups: ["main"] };
	});
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { api567: { accountCenter, deviceGrant: vi.fn(async () => ({ status: "unavailable" })) } },
	});
	render(
		<AccountCenterDialog
			status={{
				isLoggedIn: true,
				role: 100,
				authType: "account",
				username: "person",
				quota: 500000,
				billing: { perUsd: 1000000, symbol: "¥", exchange: 7 },
				channelRead: true,
				auditRead: true,
			}}
			onClose={() => {}}
		/>,
	);
	await screen.findByText("fixture-profile");
	const nav = document.querySelector("nav");
	if (!nav) throw Error("missing navigation");
	for (const button of nav.querySelectorAll("button")) {
		await user.click(button);
		await waitFor(() => expect(screen.getByRole("button", { name: "刷新" }).hasAttribute("disabled")).toBe(false));
		expect(screen.queryByText("刷新日志")).toBeNull();
		expect(document.body.textContent).not.toContain("accountCenter.");
	}
	await user.click(screen.getByRole("button", { name: "模型与定价" }));
	await screen.findByText("gpt-6.1-terra");
	screen.getByText("$2");
	screen.getByText("$10");
	await user.click(screen.getByRole("button", { name: "可选套餐" }));
	await user.click(await screen.findByRole("button", { name: "购买" }));
	await screen.findByText("3.75 USD");
	screen.getByText("当前可用额度 · ¥3.50");
	expect(accountCenter.mock.calls.every(([req]) => "query" in req)).toBe(true);
	await user.click(screen.getByRole("button", { name: "确认余额支付" }));
	await user.click(await screen.findByRole("button", { name: "查看我的订阅" }));
	await screen.findByText("fixture-subscriptions");
	expect(accountCenter.mock.calls.filter(([req]) => "action" in req)).toHaveLength(1);
});

it("keeps a model and vendor filter through refresh and recovers a removed last page", async () => {
	const user = userEvent.setup();
	const accountCenter = vi.fn(async (input: CenterRequest) => {
		if (!("query" in input)) throw Error("unexpected write");
		const { section, keyword, group, vendor, page, refresh } = input.query;
		const title = section === "models" ? `${vendor ?? "any"}/${group ?? "any"}/${keyword || "all"}/${page}` : "profile";
		return {
			status: "ready",
			ticket: "test",
			pageSize: 20,
			total: refresh ? 1 : 21,
			rows: page > 1 && refresh ? [] : [{ title, fields: {} }],
			vendors: ["Anthropic", "OpenAI"],
			groups: ["standard", "discount"],
		};
	});
	Object.defineProperty(window, "agent567", { configurable: true, value: { api567: { accountCenter } } });
	render(<AccountCenterDialog status={{ isLoggedIn: true, role: 1 }} onClose={() => {}} />);
	await screen.findByText("profile");
	await user.click(screen.getByRole("button", { name: "模型与定价" }));
	for (const [label, option] of [
		["全部厂商", "OpenAI"],
		["全部计费分组", "discount"],
	]) {
		const button = await screen.findByRole("combobox", { name: label });
		await user.click(button);
		await user.click(await screen.findByRole("option", { name: option }));
	}
	await screen.findByText("OpenAI/discount/all/1");
	await user.type(screen.getByRole("textbox", { name: "搜索模型或厂商" }), "gpt{Enter}");
	await screen.findByText("OpenAI/discount/gpt/1");
	await user.click(screen.getByRole("button", { name: "下一页" }));
	await screen.findByText("OpenAI/discount/gpt/2");
	await user.click(screen.getByRole("button", { name: "刷新" }));
	await screen.findByText("OpenAI/discount/gpt/1");
	expect(accountCenter.mock.calls.at(-2)?.[0]).toMatchObject({
		query: { page: 2, refresh: true, keyword: "gpt", group: "discount", vendor: "OpenAI" },
	});
});
