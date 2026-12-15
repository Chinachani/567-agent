import type { CenterQuery, CenterRow, PriceRow as GroupPrice } from "../../shared/account-center.js";
import { priceTiers } from "./price-tiers.js";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRate(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isName(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "" && !/[<>\r\n]/.test(value);
}

function groupPrice(
	row: Record<string, unknown>,
	group: string,
	ratio: number,
	perUsd?: number,
): GroupPrice | undefined {
	const plugins = Array.isArray(row.billing_plugin_variants) ? row.billing_plugin_variants : [];
	if (row.billing_mode === "tiered_expr" || (typeof row.billing_expr === "string" && row.billing_expr.trim())) {
		const parsed = priceTiers(row.billing_expr, ratio);
		return parsed ? { group, ...parsed, ...(plugins.length ? { variable: true } : {}) } : { group, variable: true };
	}
	if (plugins.length && row.ordinary_pricing !== true) return { group, variable: true };
	const extra = plugins.length ? { variable: true } : {};
	if (row.billing_mode !== undefined && row.billing_mode !== "ratio") return;
	if (row.quota_type === 1 && isRate(row.model_price)) {
		const callUsd = row.model_price * ratio;
		if (Number.isFinite(callUsd)) return { group, callUsd, ...extra };
	}
	if (row.quota_type !== 0 || !isRate(row.model_ratio) || !isRate(perUsd) || perUsd === 0) return;

	// ModelRatio is quota per token. Only the default 500,000 quota/USD gives a factor of 2.
	const inputUsd = ((row.model_ratio * 1_000_000) / perUsd) * ratio;
	if (!Number.isFinite(inputUsd)) return;
	const price: GroupPrice = { group, inputUsd, ...extra };
	for (const [key, multiplier] of [
		["outputUsd", row.completion_ratio],
		["cacheUsd", row.cache_ratio],
		["writeUsd", row.create_cache_ratio],
	] as const) {
		if (isRate(multiplier) && Number.isFinite(inputUsd * multiplier)) price[key] = inputUsd * multiplier;
	}
	return price;
}

export function modelPrices(value: unknown, perUsd?: number): Map<string, GroupPrice[]> {
	const prices = new Map<string, GroupPrice[]>();
	if (!isRecord(value) || value.success !== true || !Array.isArray(value.data) || !isRecord(value.group_ratio)) {
		return prices;
	}
	const usable = value.usable_group;
	if (usable !== undefined && !isRecord(usable)) return prices;

	// /api/pricing already applies the signed-in user's group-specific overrides.
	const ratios = new Map<string, number>();
	for (const [group, ratio] of Object.entries(value.group_ratio)) {
		if (!isName(group) || group === "auto" || group === "all" || !isRate(ratio)) continue;
		if (usable && !Object.hasOwn(usable, group)) continue;
		ratios.set(group, ratio);
	}
	for (const row of value.data) {
		if (!isRecord(row) || !isName(row.model_name) || !Array.isArray(row.enable_groups)) continue;
		const groups = row.enable_groups.includes("all") ? ratios.keys() : new Set<unknown>(row.enable_groups);
		const entries = prices.get(row.model_name) ?? [];
		for (const group of groups) {
			if (typeof group !== "string") continue;
			const ratio = ratios.get(group);
			if (ratio === undefined) continue;
			const price = groupPrice(row, group, ratio, perUsd);
			if (price) entries.push(price);
		}
		if (entries.length) prices.set(row.model_name, entries);
	}
	return prices;
}

const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
function compare(a: string, b: string) {
	return natural.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}
function fallbackVendor(model: string) {
	const id = model.split("/").pop() ?? model;
	if (/^(?:gpt[-.]|o[134]\b|chatgpt|dall-e|codex|sora[-.])/i.test(id)) return "OpenAI";
	if (/^claude/i.test(id)) return "Anthropic";
	if (/^(gemini|gemma|imagen|veo)/i.test(id)) return "Google";
	if (/^deepseek/i.test(id)) return "DeepSeek";
	if (/^qwen/i.test(id)) return "Qwen";
	if (/^glm/i.test(id)) return "Z.ai";
	if (/^grok/i.test(id)) return "xAI";
	if (/^kimi/i.test(id)) return "Moonshot AI";
	return "";
}
export function modelCatalog(models: string[], response: unknown, perUsd?: number) {
	const names = new Map<number, string>();
	const vendors = new Map<string, string>();
	const source = isRecord(response) && response.success === true ? response : {};
	if (Array.isArray(source.vendors))
		for (const item of source.vendors) {
			if (isRecord(item) && typeof item.id === "number" && item.id > 0 && isName(item.name))
				names.set(item.id, item.name.trim());
		}
	if (Array.isArray(source.data))
		for (const row of source.data) {
			if (!isRecord(row) || !isName(row.model_name)) continue;
			const vendor = typeof row.vendor_id === "number" ? names.get(row.vendor_id) : undefined;
			if (vendor) vendors.set(row.model_name, vendor);
		}
	const prices = modelPrices(source, perUsd);
	const rows: CenterRow[] = Array.from(new Set(models), (title) => ({
		title,
		fields: {},
		vendor: vendors.get(title) ?? fallbackVendor(title),
		prices: prices.get(title)?.sort((a, b) => compare(a.group, b.group)),
	}));
	rows.sort((a, b) => compare(a.vendor || "\uffff", b.vendor || "\uffff") || compare(a.title, b.title));
	return {
		rows,
		vendors: [...new Set(rows.map((row) => row.vendor ?? ""))],
		groups: [...new Set(rows.flatMap((row) => row.prices?.map((item) => item.group) ?? []))].sort(compare),
		pricingUnavailable: !Array.isArray(source.data) || !isRecord(source.group_ratio),
	};
}
export function catalogPage(catalog: ReturnType<typeof modelCatalog>, query: CenterQuery, pageSize: number) {
	const term = query.keyword.toLowerCase();
	const matched = catalog.rows.filter(
		(row) =>
			(query.vendor === undefined || row.vendor === query.vendor) &&
			(!query.group || row.prices?.some((price) => price.group === query.group)) &&
			(!term || row.title.toLowerCase().includes(term) || row.vendor?.toLowerCase().includes(term)),
	);
	const offset = (query.page - 1) * pageSize;
	const rows = matched
		.slice(offset, offset + pageSize)
		.map((row) =>
			query.group ? { ...row, prices: row.prices?.filter((price) => price.group === query.group) } : row,
		);
	return { ...catalog, rows, total: matched.length, pageSize };
}
