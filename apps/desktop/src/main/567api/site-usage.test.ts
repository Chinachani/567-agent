import { expect, it } from "vitest";
import { siteUsagePage, siteUsageQuery } from "./site-usage.js";

it("bounds account queries and encodes filters separately from the fixed endpoint", () => {
	const input = { page: 2, days: 7, type: 2, model: "a&channel=3", until: Date.now() };
	const { params } = siteUsageQuery(input);
	expect(params.get("model_name")).toBe(input.model);
	expect(params.has("channel")).toBe(false);
	for (const patch of [
		{ page: 0 },
		{ days: 500 },
		{ type: 7 },
		{ username: "other" },
		{ requestId: "a".repeat(65) },
	]) {
		expect(() => siteUsageQuery({ ...input, ...patch })).toThrow();
	}
});

it("only publishes requested records and omits raw content and account data", () => {
	const input = { page: 1, type: 2 };
	const item = {
		type: 2,
		created_at: 42,
		quota: 50,
		model_name: "m",
		is_stream: false,
		request_id: "fixture",
		channel_name: "private",
		channel: 42,
		ip: "private",
		content: "private",
		other: "private",
	};
	const body = { success: true, data: { page: 1, page_size: 20, total: 1, items: [item] } };
	const result = siteUsagePage(body, input);
	expect(result).toMatchObject({ status: "ready", rows: [{ time: 42000, stream: false, requestId: "fixture" }] });
	expect(JSON.stringify(result)).not.toMatch(/private|channel/);
	expect(siteUsagePage(body, { ...input, type: 5 }).status).toBe("unavailable");
	expect(siteUsagePage(body, { ...input, page: 2 }).status).toBe("unavailable");
});

it("projects refund magnitudes without default token counts or transport details", () => {
	const items = [50, -25].map((quota) => ({
		type: 6,
		created_at: 42,
		quota,
		prompt_tokens: 0,
		completion_tokens: 0,
		is_stream: false,
		use_time: 0,
	}));
	const data = { page: 1, page_size: 20, total: 2, items };
	const result = siteUsagePage({ success: true, data }, { page: 1, type: 6 });
	expect(result).toMatchObject({
		status: "ready",
		rows: [{ quota: 50, input: undefined, output: undefined, stream: undefined, duration: undefined }, { quota: 25 }],
	});
});

it("uses actual subscription usage, including legacy JSON, without leaking billing details", () => {
	const subscription = { billing_source: "subscription", subscription_consumed: -45, private: "secret" };
	const items = [
		subscription,
		JSON.stringify(subscription),
		{ ...subscription, billing_source: "wallet" },
		"{bad",
		{ ...subscription, subscription_consumed: "0" },
	].map((other) => ({ other, quota: -3, type: 2, created_at: 9 }));
	const result = siteUsagePage(
		{ success: true, data: { page: 1, page_size: 20, total: items.length, items } },
		{ page: 1, type: 2 },
	);
	expect(result).toMatchObject({
		status: "ready",
		rows: [{ quota: 45 }, { quota: 45 }, { quota: 3 }, { quota: 3 }, { quota: 0 }],
	});
	expect(JSON.stringify(result)).not.toContain("secret");
});
