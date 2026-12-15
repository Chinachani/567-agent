import { expect, it } from "vitest";
import { catalogPage, modelCatalog, modelPrices } from "./model-pricing.js";

const tokens = {
	model_name: "vendor/Chat-v2",
	enable_groups: ["standard", "特价"],
	quota_type: 0,
	model_price: 0,
	model_ratio: 1.25,
	completion_ratio: 4,
	cache_ratio: 0.1,
	create_cache_ratio: 1.25,
};
const call = { model_name: "image", enable_groups: ["特价"], quota_type: 1, model_price: 0.04, model_ratio: 0 };
const response = {
	success: true,
	data: [tokens, call],
	group_ratio: { standard: 1, 特价: 0.5, other: 2 },
	usable_group: { standard: "Standard", 特价: "Discount", other: "Other" },
};

it("uses the viewer's ratios and the configured quota per USD for each million tokens", () => {
	expect(modelPrices(response, 250_000).get(tokens.model_name)).toStrictEqual([
		{ group: "standard", inputUsd: 5, outputUsd: 20, cacheUsd: 0.5, writeUsd: 6.25 },
		{ group: "特价", inputUsd: 2.5, outputUsd: 10, cacheUsd: 0.25, writeUsd: 3.125 },
	]);
	expect(modelPrices(response, 500_000).get(tokens.model_name)?.[0].inputUsd).toBe(2.5);
});

it("keeps USD per call independent of the quota conversion and omits unknown token prices", () => {
	for (const perUsd of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 250_000]) {
		const prices = modelPrices(response, perUsd);
		expect(prices.get("image")).toStrictEqual([{ group: "特价", callUsd: 0.02 }]);
		if (perUsd !== 250_000) expect(prices.has(tokens.model_name)).toBe(false);
	}
});

it("expands all only to usable priced groups, preserves free groups and ignores auto routing", () => {
	const prices = modelPrices({
		...response,
		data: [{ ...call, enable_groups: ["all", "standard"] }],
		group_ratio: { standard: 0, 特价: 0.5, hidden: 2, auto: 1, all: 1 },
		usable_group: { ...response.usable_group, auto: "Automatic", all: "All" },
	});
	expect(prices.get("image")).toStrictEqual([
		{ group: "standard", callUsd: 0 },
		{ group: "特价", callUsd: 0.02 },
	]);
});

it("keeps explicit zero rates while omitting missing, invalid or overflowing components", () => {
	const row = {
		...tokens,
		enable_groups: ["standard", "standard", "missing"],
		completion_ratio: 0,
		cache_ratio: null,
	};
	const data = [
		{ ...row, create_cache_ratio: -1 },
		{ ...row, model_name: "tiny", model_ratio: 1e-10, completion_ratio: "4", cache_ratio: 0, create_cache_ratio: 0 },
		{ ...row, model_name: "overflow", completion_ratio: Number.MAX_VALUE, create_cache_ratio: undefined },
	];
	const prices = modelPrices({ ...response, data }, 500_000);
	expect(prices.get(tokens.model_name)).toStrictEqual([{ group: "standard", inputUsd: 2.5, outputUsd: 0 }]);
	expect(prices.get("tiny")).toStrictEqual([{ group: "standard", inputUsd: 2e-10, cacheUsd: 0, writeUsd: 0 }]);
	expect(prices.get("overflow")).toStrictEqual([{ group: "standard", inputUsd: 2.5 }]);
});

it("marks expressions and plugin variants without publishing scripts, channel metadata or stale rates", () => {
	const data = [
		{ ...call, billing_mode: "tiered_expr", billing_expr: "fixed(99)" },
		{ ...call, model_name: "task", billing_plugin_variants: [{ billing_expr: "private" }] },
		{ ...call, model_name: "plain", channel: 3, channel_name: "private", script: "private" },
	];
	const prices = modelPrices({ ...response, data, channels: ["private"] });
	expect(prices.get("image")).toStrictEqual([{ group: "特价", variable: true }]);
	expect(prices.get("task")).toStrictEqual([{ group: "特价", variable: true }]);
	expect(prices.get("plain")).toStrictEqual([{ group: "特价", callUsd: 0.02 }]);
});

it("rejects unsuccessful envelopes, channel-only prices, malformed records and unknown modes", () => {
	for (const value of [null, response.data, { ...response, success: false }, { ...response, group_ratio: null }]) {
		expect(modelPrices(value, 500_000).size).toBe(0);
	}
	const data = [
		null,
		{ ...tokens, enable_groups: undefined, channel: "standard" },
		{ ...tokens, model_ratio: "1.25" },
		{ ...tokens, quota_type: 2 },
		{ ...call, model_price: -1 },
		{ ...call, billing_mode: "unknown" },
		{ ...call, model_name: "<script>" },
		{ ...call, enable_groups: ["<script>"] },
	];
	expect(
		modelPrices(
			{ ...response, data, usable_group: undefined, group_ratio: { ...response.group_ratio, "<script>": 1 } },
			500_000,
		).size,
	).toBe(0);
});

it("verifies grouped tiers, fixed image prices and zero rates without evaluating request expressions", () => {
	const data = [
		{
			...tokens,
			billing_mode: "tiered_expr",
			billing_expr:
				'v1:len <= 128000 ? tier("normal", p * 2 + c * 10 + cr * 0 + cc12h * 3) : tier("long", p * 4 + c * 15)',
		},
		{ ...call, billing_mode: "tiered_expr", billing_expr: 'tier("image", fixed(0.05)) * image_count' },
		{ ...tokens, model_name: "custom", billing_mode: "tiered_expr", billing_expr: 'tier("normal", p * 9) * 4' },
	];
	const prices = modelPrices({ ...response, data });
	expect(prices.get(tokens.model_name)?.find((price) => price.group === "特价")?.tiers).toEqual([
		{
			label: "normal",
			limit: { field: "len", comparison: "<=", tokens: 128000 },
			inputUsd: 1,
			outputUsd: 5,
			cacheUsd: 0,
			writeHalfDayUsd: 1.5,
		},
		{ label: "long", inputUsd: 2, outputUsd: 7.5 },
	]);
	expect(prices.get("image")?.[0].tiers?.[0]).toMatchObject({ imageUsd: 0.025 });
	expect(prices.get("custom")).toEqual([
		{ group: "standard", variable: true },
		{ group: "特价", variable: true },
	]);
});
it("sorts and filters all models before pagination, preserves vendor and group order on refresh", () => {
	const models = ["gpt-10", "gpt-2", "unknown", ...Array.from({ length: 24 }, (_, i) => `alias-${i}`)];
	const data = models.slice(3).map((model_name) => ({ ...tokens, model_name, vendor_id: 14 }));
	const source = { ...response, vendors: [{ id: 14, name: "Acme" }], data };
	const catalog = modelCatalog(models, source, 500000);
	const refreshed = modelCatalog(
		[...models].reverse(),
		{ ...source, data: data.reverse().map((item) => ({ ...item, enable_groups: ["特价", "standard"] })) },
		500000,
	);
	expect(refreshed).toEqual(catalog);
	expect(catalog.rows.slice(-3).map((item) => item.title)).toEqual(["gpt-2", "gpt-10", "unknown"]);
	const result = catalogPage(
		catalog,
		{ section: "models", keyword: "alias-23", page: 1, vendor: "Acme", group: "特价" },
		20,
	);
	expect(result.total).toBe(1);
	expect(result.rows[0]?.prices?.map((p) => p.group)).toEqual(["特价"]);
});

it("displays base rates with conditional multipliers, never the request parameters", () => {
	const billing_expr = `v1: (len <= 128000 ? tier('normal', p * 2e0 + c * 8) : tier('long', p * 4 + c * 12)) * (hour("Asia/Shanghai") >= 21 || hour("Asia/Shanghai") < 6 ? 0.5 : 1) * (param("service_tier") == "private" ? 2 : 1)`;
	const priced = modelPrices({ ...response, data: [{ ...tokens, billing_expr }] }).get(tokens.model_name);
	expect(priced?.[1]).toMatchObject({
		conditional: true,
		tiers: [
			{ inputUsd: 1, outputUsd: 4 },
			{ inputUsd: 2, outputUsd: 6 },
		],
	});
	expect(JSON.stringify(priced)).not.toMatch(/private|Asia|service_tier/);
});
it("recognizes nested time, audio and text rates but rejects unrecognized arithmetic", () => {
	const prices = (billing_expr: string) =>
		modelPrices({ ...response, data: [{ ...tokens, billing_expr }] }).get(tokens.model_name)?.[0];
	expect(
		prices(
			`hour('UTC') >= 9 ? (ai > 0 ? tier('audio',max(len - ai, 0) * 2 + ai * 5 + ao * 10) : tier('text', p * 3)) : tier('off', p * 1)`,
		),
	).toMatchObject({
		tiers: [
			{ label: "audio", inputUsd: 2, audioInputUsd: 5, audioOutputUsd: 10 },
			{ label: "text", inputUsd: 3 },
			{ label: "off", inputUsd: 1 },
		],
	});
	for (const suffix of [" * -1", " * (true ? f() : 1)", " + 4", " * (true ? 0 : 3) + 5", " * (a ? 1 : 2) * 0.1"])
		expect(prices(`tier('base', p * 2)${suffix}`)).toEqual({ group: "standard", variable: true });
});
