import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { adminSections, type CenterAccess, type CenterSection } from "../../shared/account-center.js";
import { billingFromStatus, formatAmount } from "../../shared/billing-rate.js";
import { AccountCenter, centerAccess } from "./account-center.js";
import { DeviceNotes, usageToday } from "./account-details.js";
import { planEdit, replacement } from "./account-edits.js";

const normal = { userId: 4, role: 1 };
const operator = { userId: 2, role: 10, channelRead: true, channelOperate: true };
const channel = {
	id: 14,
	name: "fixture-channel",
	status: 1,
	key: "redacted",
	base_url: "redacted",
	other: "redacted",
};
function response(data: unknown) {
	return { status: 200, data: { success: true, data } };
}
function setup(access: CenterAccess = normal, items: unknown[] = [channel]) {
	const center = new AccountCenter();
	const request = vi.fn(async (_url: string, _options?: unknown) =>
		response({ items, total: items.length, page: 1, page_size: 20 }),
	);
	const context = {
		access,
		request,
		current: () => true,
		accountLogin: true,
		generation: 2,
		onProfile: vi.fn(),
		onBalanceChanged: vi.fn(async () => {}),
		limitedUntil: () => 0,
	};
	const run = (input: unknown) => center.run(input, context);
	const load = (section: CenterSection, keyword = "") => run({ generation: 2, query: { section, page: 1, keyword } });
	return { context, load, request, run };
}
it("blocks all administrative reads before dispatch even when normal users carry extra permission bits", async () => {
	for (const access of [normal, {}, { ...operator, role: 1 }]) {
		const { load, request, run } = setup(access);
		for (const section of adminSections) expect(await load(section)).toEqual({ status: "restricted" });
		expect(await run({ generation: 2, query: { section: "profile", page: 1, keyword: "", role: 100 } })).toEqual({
			status: "restricted",
		});
		expect(request).not.toHaveBeenCalled();
	}
});
it("requires an explicit channel read capability even for administrators and filters site log data", async () => {
	const { load, request } = setup({ role: 10, userId: 2 }, [
		{ channel: 14, channel_name: "redacted", other: "redacted", model_name: "m" },
	]);
	expect(await load("channels")).toEqual({ status: "restricted" });
	expect(request).not.toHaveBeenCalled();
	const page = await load("allLogs");
	expect(page).toMatchObject({ status: "ready", rows: [{ title: "m" }] });
	expect(JSON.stringify(page)).not.toMatch(/redacted|channel/);
});
it("ordinary accounts never receive channel identifiers via their own tasks, audits or profile", async () => {
	const row = {
		id: 1,
		action: "run",
		task_id: "t",
		status: 200,
		channel: 44,
		channel_id: 44,
		channel_name: "redacted",
		other: "redacted",
		content: "redacted",
	};
	const { load, request } = setup(normal, [row]);
	for (const key of ["activity", "tasks", "tokens"] as const) {
		const page = await load(key);
		expect(page.status).toBe("ready");
		expect(JSON.stringify(page)).not.toMatch(/channel|redacted/);
	}
	request.mockResolvedValueOnce(response(row));
	expect(JSON.stringify(await load("profile"))).not.toMatch(/channel|redacted/);
});
it("only permits the explicit role and operation in the site's permission matrix", async () => {
	const permissions = { admin_permissions: { channel: { read: true, operate: false } } };
	const access = centerAccess({ id: 2, role: 10, permissions });
	const { load, request, run } = setup(access);
	const result = await load("channels", "A&key=x");
	if (result.status !== "ready") throw new Error(result.status);
	expect(request).toHaveBeenCalledWith("/api/channel/search?p=1&page_size=20&keyword=A%26key%3Dx");
	expect(JSON.stringify(result)).not.toContain("redacted");
	expect(result.rows[0]?.action).toBeUndefined();
	const write = { generation: 2, ticket: result.ticket, action: { kind: "channels", id: 14, enabled: false } };
	expect((await run(write)).status).not.toBe("saved");
	expect(request).toHaveBeenCalledTimes(1);
	expect(centerAccess({ id: 4, role: 1, permissions }).channelRead).toBe(false);
});
it("binds a one-time change to a visible channel and rejects role loss and stale confirmations", async () => {
	const { context, load, run, request } = setup(operator);
	const result = await load("channels");
	if (result.status !== "ready") throw new Error(result.status);
	const action = { kind: "channels", id: 14, enabled: false };
	const write = { generation: 2, ticket: result.ticket, action };
	expect(await run({ ...write, generation: 1 })).toEqual({ status: "signed-out" });
	expect(await run({ ...write, action: { ...action, id: 15 } })).toEqual({ status: "stale" });
	context.access = { ...operator, channelOperate: false };
	expect(await run(write)).toEqual({ status: "restricted" });
	context.access = operator;
	request.mockResolvedValueOnce(response(true));
	expect(await run(write)).toEqual({ status: "saved" });
	expect(request).toHaveBeenLastCalledWith("/api/channel/14/status", { method: "POST", body: { status: 2 } });
	expect(await run(write)).toEqual({ status: "stale" });
	expect(request).toHaveBeenCalledTimes(2);
});
it("does not offer self, peer or superior account suspension", async () => {
	const { load } = setup(operator, [
		{ id: 2, role: 1, status: 1 },
		{ id: 3, role: 10, status: 1 },
		{ id: 4, role: 100, status: 1 },
		{ id: 5, role: 1, status: 1 },
	]);
	const result = await load("users");
	if (result.status !== "ready") throw new Error(result.status);
	expect(result.rows.map((row) => row.action)).toEqual([
		undefined,
		undefined,
		undefined,
		{ kind: "users", id: 5, enabled: false },
	]);
});
it("merges concurrent loads and drops responses after switching accounts", async () => {
	const { context, load, request } = setup(operator);
	const first = load("channels");
	const second = load("channels");
	context.current = () => false;
	expect(await first).toEqual({ status: "signed-out" });
	expect(await second).toEqual({ status: "signed-out" });
	expect(request).toHaveBeenCalledTimes(1);
});
it("requires verified subscription preference changes and never repeats an uncertain write", async () => {
	const { request, load, run } = setup();
	request.mockResolvedValueOnce(response({ billing_preference: "subscription_first", all_subscriptions: [] }));
	const result = await load("subscriptions");
	if (result.status !== "ready") throw new Error(result.status);
	const write = { generation: 2, ticket: result.ticket, action: { kind: "subscriptions", preference: "wallet_only" } };
	request.mockRejectedValueOnce(new Error("timeout"));
	expect(await run(write)).toEqual({ status: "uncertain" });
	expect(await run(write)).toEqual({ status: "stale" });
	expect(request).toHaveBeenCalledTimes(2);
});
it("never requests login session identifiers with a user-supplied PAT and honors cooldown", async () => {
	const { request, load, context } = setup();
	context.accountLogin = false;
	expect(await load("sessions")).toEqual({ status: "restricted" });
	expect(request).not.toHaveBeenCalled();
	context.limitedUntil = () => Date.now() + 90000;
	request.mockRejectedValueOnce(new Error("429"));
	expect(await load("orders")).toMatchObject({ status: "limited" });
});

it("keeps dashboard tokens, quota and currency distinct even with nonstandard rates", () => {
	expect(
		usageToday(
			[
				{ user_id: 4, token_used: 90, quota: 5 },
				{ user_id: 4, token_used: 10, quota: 123 },
			],
			4,
		),
	).toEqual({ todayTokens: 100, todayQuota: 128 });
	expect(usageToday([{ user_id: 5, token_used: 75, quota: 37 }], 4)).toBeUndefined();
	expect(usageToday([{ quota: 123 }], 4)).toBeUndefined();
	expect(
		formatAmount(125, billingFromStatus({ quota_per_unit: 250, quota_display_type: "CNY", usd_exchange_rate: 7 })),
	).toBe("¥3.50");
	expect(formatAmount(125, billingFromStatus({ quota_per_unit: 250, quota_display_type: "TOKENS" }))).toBeUndefined();
	expect(formatAmount(125, billingFromStatus({ quota_per_unit: 250, quota_display_type: "CNY" }))).toBeUndefined();
	expect(formatAmount(125, billingFromStatus({ quota_per_unit: 0 }))).toBeUndefined();
});
it("only treats an explicitly disabled check-in as unavailable by policy", async () => {
	const { request, load } = setup();
	request.mockResolvedValueOnce({
		status: 200,
		data: { ...response({}).data, success: false, ...{ message: "Check-in feature is not enabled" } },
	});
	expect(await load("checkin")).toEqual({ status: "not-enabled" });
	request.mockResolvedValueOnce({ status: 503, data: response({}).data });
	expect(await load("checkin")).toEqual({ status: "unavailable" });
});
it("only deletes a listed personal token once even if expired", async () => {
	const { load, run, request } = setup(normal, [{ id: 5, status: 3, name: "old" }]);
	const page = await load("tokens");
	if (page.status !== "ready") throw Error(page.status);
	const write = { generation: 2, ticket: page.ticket, action: { kind: "deleteToken", id: 5 } };
	expect(await run({ ...write, action: { kind: "deleteToken", id: 6 } })).toEqual({ status: "stale" });
	expect(await run(write)).toEqual({ status: "saved" });
	expect(request).toHaveBeenLastCalledWith("/api/token/5", { method: "DELETE" });
	expect(await run(write)).toEqual({ status: "stale" });
});
it("limits adjustments to positive relative changes for an eligible user", async () => {
	const { request, load, run } = setup(operator, [{ id: 5, role: 1, quota: 550, status: 1 }]);
	const page = await load("users");
	if (page.status !== "ready") throw Error(page.status);
	const write = {
		generation: 2,
		ticket: page.ticket,
		action: { kind: "adjustQuota", id: 5, mode: "subtract", value: 8 },
	};
	for (const override of [{ mode: "override" }, { value: 0 }, { value: 1.5 }, { value: -7 }, { role: 100 }])
		expect(await run({ ...write, action: { ...write.action, ...override } })).toEqual({ status: "restricted" });
	expect(await run(write)).toEqual({ status: "saved" });
	expect(request).toHaveBeenLastCalledWith("/api/user/manage", {
		method: "POST",
		body: { id: 5, action: "add_quota", value: 8, mode: "subtract" },
	});
	expect(await run(write)).toEqual({ status: "stale" });
});
it("rejects an edit after a concurrent profile change, and only forwards profile fields", async () => {
	const user = {
		id: 5,
		username: "alice",
		display_name: "Alice",
		role: 1,
		quota: 100,
		group: "g",
		remark: "foo",
		password: "private",
	};
	const { load, request, run } = setup(operator, [user]);
	const edit = async (changed: boolean) => {
		const page = await load("users");
		if (page.status !== "ready") throw Error(page.status);
		expect(JSON.stringify(page)).not.toContain("private");
		request.mockResolvedValueOnce(response(changed ? { ...user, remark: "changed" } : user));
		return run({
			generation: 2,
			ticket: page.ticket,
			action: { ...page.rows[0]?.actions?.[0], displayName: "Updated" },
		});
	};
	expect(await edit(true)).toEqual({ status: "stale" });
	expect(request).toHaveBeenCalledTimes(2);
	expect(await edit(false)).toEqual({ status: "saved" });
	expect(request).toHaveBeenLastCalledWith("/api/user/", {
		method: "PUT",
		body: { id: 5, username: "alice", display_name: "Updated", group: "g", remark: "foo" },
	});
});
it("separates channel editing from operation and never round-trips keys", async () => {
	const { context, load, request, run } = setup({ ...operator, channelWrite: true, channelOperate: false });
	const page = await load("channels");
	if (page.status !== "ready") throw Error(page.status);
	expect(page.rows[0]?.action).toBeUndefined();
	const write = { generation: 2, ticket: page.ticket, action: { ...page.rows[0]?.actions?.[0], weight: 42 } };
	context.access = { ...operator, channelWrite: false };
	expect(await run(write)).toEqual({ status: "restricted" });
	context.access = { ...operator, channelWrite: true, channelOperate: false };
	request.mockResolvedValueOnce(response(channel));
	expect(await run(write)).toEqual({ status: "saved" });
	expect(request).toHaveBeenLastCalledWith("/api/channel/", {
		method: "PUT",
		body: { id: 14, name: channel.name, priority: 0, weight: 42 },
	});
});
it("preserves the current plan payment mapping, duration and reset cycle on price edits", () => {
	const plan = {
		id: 5,
		title: "pro",
		subtitle: "",
		price_amount: 9,
		currency: "USD",
		total_amount: 999,
		duration_unit: "month",
		duration_value: 3,
		custom_seconds: 0,
		enabled: true,
		sort_order: 2,
		stripe_price_id: "old",
		creem_product_id: "",
		max_purchase_per_user: 2,
		upgrade_group: "",
		quota_reset_period: "week",
		quota_reset_custom_seconds: 0,
	};
	const edit = planEdit(plan);
	if (!edit) throw Error("missing plan");
	const result = replacement(
		{ ...edit, price: 7 },
		edit,
		[{ plan: { ...plan, stripe_price_id: "new", secret: "excluded" } }],
		10,
	);
	expect(result?.body).toEqual({ plan: { ...plan, price_amount: 7, stripe_price_id: "new" } });
});
it("keeps session identifiers in the main process, scopes notes and signs out only the selected device", async () => {
	const directory = mkdtempSync(join(tmpdir(), "567-notes-"));
	try {
		const sid = randomUUID();
		const center = new AccountCenter();
		const logout = vi.fn();
		const request = vi.fn(async (path: string) =>
			path === "/api/user/sessions"
				? response([{ current: false, sid, login_method: "password" }])
				: response({ revoked_sid: sid, current: false }),
		);
		const notes = () => new DeviceNotes(directory, "https://test.invalid", 4);
		const run = (input: unknown) => center.run(input, { ...setup().context, notes, request, logout });
		const read = async () => {
			const page = await run({ generation: 2, query: { section: "sessions", page: 1, keyword: "" } });
			if (page.status !== "ready") throw Error(page.status);
			expect(JSON.stringify(page)).not.toContain(sid);
			return page;
		};
		const first = await read();
		expect(
			await run({ generation: 2, ticket: first.ticket, action: { ...first.rows[0]?.actions?.[0], note: "laptop" } }),
		).toEqual({ status: "saved" });
		expect(request).toHaveBeenCalledTimes(1);
		expect(new DeviceNotes(directory, "https://test.invalid", 5).get(sid)).toBe("");
		const second = await read();
		expect(second.rows[0]?.fields.note).toBe("laptop");
		expect(await run({ generation: 2, ticket: second.ticket, action: second.rows[0]?.actions?.[1] })).toEqual({
			status: "saved",
		});
		expect(request).toHaveBeenLastCalledWith(`/api/user/sessions/${sid}`, { method: "DELETE" });
		expect(logout).not.toHaveBeenCalled();
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
it("resolves legacy order usernames with a single cached page, avoiding per-order lookups", async () => {
	const { request, load } = setup(operator, [
		{ user_id: 4 },
		{ user_id: 4 },
		{ user_id: 8, username: "authoritative" },
	]);
	request
		.mockResolvedValueOnce(response({ items: [{ user_id: 4 }, { user_id: 4 }], total: 2 }))
		.mockResolvedValueOnce(response({ items: [{ id: 4, username: "alice", extra: "private" }] }));
	await load("allOrders");
	const page = await load("allOrders");
	expect(request).toHaveBeenCalledTimes(3);
	expect(JSON.stringify(page)).not.toContain("private");
	if (page.status !== "ready") throw Error(page.status);
	expect(page.rows.map((row) => row.fields.username)).toEqual(["alice", "alice", "authoritative"]);
});

const samplePlan = {
	id: 11,
	title: "Monthly",
	currency: "USD",
	duration_unit: "month",
	duration_value: 1,
	price_amount: 3.75,
	total_amount: 456,
	enabled: true,
	allow_balance_pay: true,
};
it("revalidates the entire plan and posts one confirmed purchase only", async () => {
	const { context, load, request, run } = setup();
	context.onBalanceChanged.mockRejectedValueOnce(new Error("offline"));
	const plans = [
		{ plan: samplePlan },
		{ plan: { ...samplePlan, id: 12, allow_balance_pay: false } },
		{ plan: { ...samplePlan, id: 13, enabled: false } },
	];
	request.mockResolvedValueOnce(response(plans));
	const page = await load("plans");
	if (page.status !== "ready") throw Error(page.status);
	expect(page.rows).toHaveLength(2);
	expect(page.rows[1].actions).toEqual([]);
	const action = page.rows[0].actions?.[0];
	expect(action).toMatchObject({ kind: "purchasePlan", price: 3.75 });
	const write = { generation: 2, ticket: page.ticket, action };
	expect(await run({ ...write, action: { ...action, price: 0 } })).toEqual({ status: "stale" });
	request.mockResolvedValueOnce(response(plans)).mockResolvedValueOnce(response(null));
	expect(await run(write)).toEqual({ status: "saved" });
	expect(request).toHaveBeenLastCalledWith("/api/subscription/balance/pay", { method: "POST", body: { plan_id: 11 } });
	expect(await run(write)).toEqual({ status: "stale" });
	expect(request).toHaveBeenCalledTimes(3);
	expect(context.onBalanceChanged).toHaveBeenCalledTimes(1);
});
it("blocks changed pricing, distinguishes insufficient funds and never replays an unconfirmed payment", async () => {
	for (const scenario of ["stale", "uncertain", "insufficient"]) {
		const { context, load, request, run } = setup();
		request.mockResolvedValueOnce(response([{ plan: samplePlan }]));
		const page = await load("plans");
		if (page.status !== "ready") throw Error(page.status);
		request.mockResolvedValueOnce(
			response([{ plan: scenario === "stale" ? { ...samplePlan, price_amount: 5 } : samplePlan }]),
		);
		if (scenario === "uncertain") request.mockRejectedValueOnce(new Error("timeout"));
		if (scenario === "insufficient")
			request.mockResolvedValueOnce({
				status: 200,
				data: { ...response(null).data, success: false, ...{ message: "Insufficient balance" } },
			});
		const write = { generation: 2, ticket: page.ticket, action: page.rows[0].actions?.[0] };
		expect(await run(write)).toEqual({ status: scenario });
		expect(await run(write)).toEqual({ status: "stale" });
		expect(context.onBalanceChanged).not.toHaveBeenCalled();
		expect(request).toHaveBeenCalledTimes(scenario === "stale" ? 2 : 3);
	}
});
it("bypasses cached model pricing only when manually refreshing", async () => {
	const { request, run } = setup();
	const query = { section: "models", keyword: "", page: 1 };
	for (const value of [2, 5]) {
		request.mockResolvedValueOnce(response(["gpt-6.1-terra"])).mockResolvedValueOnce({
			status: 200,
			data: {
				...response([
					{
						model_name: "gpt-6.1-terra",
						enable_groups: ["main"],
						billing_mode: "tiered_expr",
						billing_expr: `tier("base", p * ${value} + c * 4)`,
					},
				]).data,
				...{ group_ratio: { main: 1 } },
			},
		});
		const expected = { status: "ready", rows: [{ vendor: "OpenAI", prices: [{ tiers: [{ inputUsd: value }] }] }] };
		expect(await run({ generation: 2, query: { ...query, refresh: value === 5 } })).toMatchObject(expected);
		expect(await run({ generation: 2, query: { ...query, group: "main" } })).toMatchObject(expected);
	}
	expect(request).toHaveBeenCalledTimes(4);
});

it("keeps a late model response from replacing newer prices or reviving an invalidated page", async () => {
	const { run, request, load } = setup();
	const query = { section: "models", keyword: "", page: 1 };
	const prices = { ...response([]), data: { ...response([]).data, group_ratio: { main: 1 } } };
	let release!: () => void;
	request.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				release = () => resolve(response(["old"]));
			}),
	);
	const pending = run({ generation: 2, query });
	request
		.mockResolvedValueOnce(response(["new"]))
		.mockResolvedValueOnce(prices)
		.mockResolvedValueOnce(prices);
	await run({ generation: 2, query: { ...query, refresh: true } });
	release();
	await pending;
	expect(await load("models")).toMatchObject({ rows: [{ title: "new" }] });
	request.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				release = () => resolve(response(["expired"]));
			}),
	);
	const stale = run({ generation: 2, query: { ...query, refresh: true } });
	request.mockResolvedValueOnce(response({ stats: { checked_in_today: false } }));
	const page = await load("checkin");
	if (page.status !== "ready") throw Error(page.status);
	request.mockResolvedValueOnce(response(null));
	await run({ generation: 2, ticket: page.ticket, action: { kind: "checkin" } });
	release();
	expect(await stale).toEqual({ status: "stale" });
});
