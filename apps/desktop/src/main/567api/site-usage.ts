import { z } from "zod";
import type { Api567SiteUsage } from "../../shared/local-usage-log.js";

const count = z.number().int().nonnegative().safe();
const querySchema = z
	.object({
		page: count.min(1).max(100000),
		days: z.union([z.literal(1), z.literal(7), z.literal(30)]),
		type: z.union([z.literal(2), z.literal(5), z.literal(6)]),
		model: z.string().trim().max(200).optional(),
		group: z.string().trim().max(128).optional(),
		requestId: z.string().trim().max(64).optional(),
		until: count,
	})
	.strict();

const entry = z.object({
	created_at: count.max(8640000000000),
	type: count,
	model_name: z.string().max(512).nullish(),
	group: z.string().max(256).nullish(),
	request_id: z.string().max(128).nullish(),
	quota: z.number().int().safe(),
	other: z.unknown().optional(),
	prompt_tokens: count.nullish(),
	completion_tokens: count.nullish(),
	use_time: count.nullish(),
	is_stream: z.boolean().nullish(),
});
const envelope = z.object({
	success: z.literal(true),
	data: z.object({ page: count, page_size: count.min(1).max(100), total: count, items: z.array(entry).max(100) }),
});

export function siteUsageQuery(value: unknown) {
	const query = querySchema.parse(value);
	if (query.until > Date.now() + 60000 || query.until < Date.now() - 86400000) throw new Error("Invalid usage window");
	const from = new Date(query.until);
	from.setDate(from.getDate() - query.days + 1);
	from.setHours(0, 0, 0, 0);
	const params = new URLSearchParams({
		p: String(query.page),
		page_size: "20",
		type: String(query.type),
		start_timestamp: String(Math.floor(from.getTime() / 1000)),
		end_timestamp: String(Math.floor(query.until / 1000)),
	});
	if (query.group) params.set("group", query.group);
	if (query.model) params.set("model_name", query.model);
	if (query.requestId) params.set("request_id", query.requestId);
	return { params, query };
}

// New API records subscription settlement separately from the wallet deduction.
export function consumptionQuota(quota: number, other: unknown): number {
	if (typeof other === "string" && other.length <= 65536) {
		try {
			other = JSON.parse(other);
		} catch {
			return Math.abs(quota);
		}
	}
	if (
		other &&
		typeof other === "object" &&
		"billing_source" in other &&
		other.billing_source === "subscription" &&
		"subscription_consumed" in other
	) {
		const raw = other.subscription_consumed;
		const settled = typeof raw === "string" && /^-?\d+$/.test(raw) ? Number(raw) : raw;
		if (typeof settled === "number" && Number.isSafeInteger(settled)) return Math.abs(settled);
	}
	return Math.abs(quota);
}

// Project only the fields displayed in the client. Site records may include IPs,
// account identifiers, error content and unstructured provider data.
export function siteUsagePage(value: unknown, query: { page: number; type: number }): Api567SiteUsage {
	const result = envelope.safeParse(value);
	if (!result.success) return { status: "unavailable" };
	const { page, page_size, items, total } = result.data.data;
	if (page !== query.page || items.length > page_size || items.some((row) => row.type !== query.type))
		return { status: "unavailable" };
	return {
		status: "ready",
		total,
		pageSize: page_size,
		rows: items.map((row) => ({
			time: row.created_at * 1000,
			model: row.model_name ?? "",
			group: row.group ?? "",
			requestId: row.request_id ?? "",
			// Refunds can be stored as positive magnitudes. Only the verified log type sets the direction.
			quota: row.type === 2 ? consumptionQuota(row.quota, row.other) : Math.abs(row.quota),
			// Error and refund records serialize default zeroes for absent token counts.
			input: row.type === 2 ? (row.prompt_tokens ?? undefined) : undefined,
			output: row.type === 2 ? (row.completion_tokens ?? undefined) : undefined,
			duration: row.type === 6 ? undefined : (row.use_time ?? undefined),
			stream: row.type === 6 ? undefined : (row.is_stream ?? undefined),
		})),
	};
}
