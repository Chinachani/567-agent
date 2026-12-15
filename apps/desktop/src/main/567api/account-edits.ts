import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { CenterAction, CenterSection } from "../../shared/account-center.js";

const integer = z.number().int().safe();
const id = integer.positive();
const ref = z.string().uuid();
const name = (max: number) => z.string().trim().min(1).max(max);
export const accountEdits = z.discriminatedUnion("kind", [
	z
		.object({
			kind: z.literal("purchasePlan"),
			id,
			title: name(128),
			price: z.number().finite().nonnegative(),
			currency: z.literal("USD"),
			durationUnit: name(16),
			duration: id,
			quota: integer.nonnegative(),
			reset: z.string().max(32),
			resetSeconds: integer.nonnegative(),
			limit: integer.nonnegative(),
			upgrade: z.string().max(64),
			downgrade: z.string().max(64),
			overflow: z.boolean(),
			subtitle: z.string().max(255),
		})
		.strict(),
	z.object({ kind: z.literal("deleteToken"), id }).strict(),
	z.object({ kind: z.literal("signOutDevice"), ref, current: z.boolean() }).strict(),
	z.object({ kind: z.literal("deviceNote"), ref, note: z.string().trim().max(80) }).strict(),
	z.object({ kind: z.literal("adjustQuota"), id, mode: z.enum(["add", "subtract"]), value: id }).strict(),
	z
		.object({
			kind: z.literal("editUser"),
			id,
			username: name(20),
			displayName: z.string().max(20),
			group: name(64),
			remark: z.string().max(255),
		})
		.strict(),
	z
		.object({ kind: z.literal("editChannel"), id, name: name(128), priority: integer, weight: integer.nonnegative() })
		.strict(),
	z
		.object({
			kind: z.literal("editPlan"),
			id,
			title: name(128),
			subtitle: z.string().max(255),
			price: z
				.number()
				.finite()
				.min(0)
				.max(9999)
				.refine((n) => Number(n.toFixed(6)) === n),
			quota: integer.nonnegative(),
			purchaseLimit: integer.nonnegative(),
		})
		.strict(),
]);
export function actionSection(action: CenterAction): CenterSection {
	switch (action.kind) {
		case "purchasePlan":
			return "plans";
		case "deleteToken":
			return "tokens";
		case "signOutDevice":
		case "deviceNote":
			return "sessions";
		case "editUser":
		case "adjustQuota":
			return "users";
		case "editChannel":
			return "channels";
		case "editPlan":
			return "allPlans";
		default:
			return action.kind;
	}
}
export function matchesOffer(offer: CenterAction, action: CenterAction) {
	if (offer.kind !== action.kind) return false;
	switch (action.kind) {
		case "adjustQuota":
		case "editUser":
		case "editPlan":
		case "editChannel":
			return "id" in offer && action.id === offer.id;
		case "deviceNote":
			return "ref" in offer && action.ref === offer.ref;
		default:
			return isDeepStrictEqual(offer, action);
	}
}
const user = z.object({
	id,
	username: name(20),
	role: integer,
	display_name: z.string().max(20),
	group: name(64),
	remark: z.string().max(255).nullish(),
	deleted_at: z.null().optional(),
});
const channel = z.object({ id, name: name(128), priority: integer.nullish(), weight: integer.nonnegative().nullish() });
// The plan endpoint replaces the full record. Only send known site fields from a fresh read.
const plan = z.object({
	id,
	title: name(128),
	subtitle: z.string(),
	price_amount: z.number().finite(),
	currency: z.literal("USD"),
	total_amount: integer,
	duration_unit: name(16),
	duration_value: integer,
	custom_seconds: integer,
	enabled: z.boolean(),
	sort_order: integer,
	stripe_price_id: z.string(),
	creem_product_id: z.string(),
	waffo_pancake_product_id: z.string().optional(),
	max_purchase_per_user: integer,
	upgrade_group: z.string(),
	downgrade_group: z.string().optional(),
	quota_reset_period: z.string(),
	quota_reset_custom_seconds: integer,
	allow_balance_pay: z.boolean().nullish(),
	allow_wallet_overflow: z.boolean().nullish(),
});
export function userEdit(raw: unknown) {
	const item = user.safeParse(raw).data;
	if (item)
		return {
			kind: "editUser" as const,
			id: item.id,
			username: item.username,
			displayName: item.display_name,
			group: item.group,
			remark: item.remark ?? "",
		};
}
export function channelEdit(raw: unknown) {
	const item = channel.safeParse(raw).data;
	if (item)
		return {
			kind: "editChannel" as const,
			id: item.id,
			name: item.name,
			priority: item.priority ?? 0,
			weight: item.weight ?? 0,
		};
}
export function planEdit(raw: unknown) {
	const item = plan.safeParse(raw).data;
	if (item)
		return {
			kind: "editPlan" as const,
			id: item.id,
			title: item.title,
			subtitle: item.subtitle,
			price: item.price_amount,
			quota: item.total_amount,
			purchaseLimit: item.max_purchase_per_user,
		};
}
export type ReplaceAction = Extract<CenterAction, { kind: "editUser" | "editPlan" | "editChannel" }>;
export function originalPath(action: ReplaceAction) {
	switch (action.kind) {
		case "editUser":
			return `/api/user/${action.id}`;
		case "editChannel":
			return `/api/channel/${action.id}`;
		case "editPlan":
			return "/api/subscription/admin/plans";
	}
}
export function replacement(action: ReplaceAction, offer: CenterAction, data: unknown, role: number) {
	switch (action.kind) {
		case "editUser": {
			const item = user.safeParse(data).data;
			if (!item || item.role >= role || !isDeepStrictEqual(userEdit(item), offer)) return;
			return {
				path: "/api/user/",
				body: {
					id: action.id,
					username: action.username,
					display_name: action.displayName,
					group: action.group,
					remark: action.remark,
				},
			};
		}
		case "editChannel": {
			if (!isDeepStrictEqual(channelEdit(data), offer)) return;
			return {
				path: "/api/channel/",
				body: { id: action.id, name: action.name, priority: action.priority, weight: action.weight },
			};
		}
		case "editPlan": {
			const plans = z.array(z.object({ plan: z.object({ id }).passthrough() })).parse(data);
			const original = plan.safeParse(plans.find((item) => item.plan.id === action.id)?.plan).data;
			if (!original || !isDeepStrictEqual(planEdit(original), offer)) return;
			return {
				path: `/api/subscription/admin/plans/${action.id}`,
				body: {
					plan: {
						...original,
						title: action.title,
						subtitle: action.subtitle,
						price_amount: action.price,
						total_amount: action.quota,
						max_purchase_per_user: action.purchaseLimit,
					},
				},
			};
		}
	}
}

// Bind all terms that can affect the purchase to the original one-use offer.
export function purchaseOffer(row: Record<string, unknown>) {
	if (row.enabled !== true || (row.allow_balance_pay != null && row.allow_balance_pay !== true)) return;
	const action = accountEdits.safeParse({
		kind: "purchasePlan",
		id: row.id,
		title: row.title,
		price: row.price_amount,
		currency: row.currency,
		durationUnit: row.duration_unit,
		duration: row.duration_unit === "custom" ? row.custom_seconds : row.duration_value,
		quota: row.total_amount,
		reset: row.quota_reset_period ?? "never",
		resetSeconds: row.quota_reset_custom_seconds ?? 0,
		limit: row.max_purchase_per_user ?? 0,
		upgrade: row.upgrade_group ?? "",
		downgrade: row.downgrade_group ?? "",
		overflow: row.allow_wallet_overflow ?? true,
		subtitle: row.subtitle ?? "",
	});
	if (action.success && action.data.kind === "purchasePlan") return action.data;
}
