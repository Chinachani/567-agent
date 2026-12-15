import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
	adminSections,
	type CenterAccess,
	type CenterAction,
	type CenterQuery,
	type CenterResult,
	type CenterRow,
	type CenterSection,
	canViewSection,
	personalSections,
	preferences,
} from "../../shared/account-center.js";
import type { BillingRate } from "../../shared/billing-rate.js";
import { type DeviceNotes, orderNames, usageToday } from "./account-details.js";
import {
	accountEdits,
	actionSection,
	channelEdit,
	matchesOffer,
	originalPath,
	planEdit,
	purchaseOffer,
	replacement,
	userEdit,
} from "./account-edits.js";
import { catalogPage, modelCatalog } from "./model-pricing.js";

import { consumptionQuota } from "./site-usage.js";

const positive = z.number().int().positive().safe();
const querySchema = z
	.object({
		section: z.enum([...personalSections, ...adminSections]),
		page: positive.max(100000),
		keyword: z.string().trim().max(128),
		vendor: z.string().max(256).optional(),
		group: z.string().max(256).optional(),
		refresh: z.boolean().optional(),
	})
	.strict();
const actionSchema = z.union([
	accountEdits,
	z.object({ kind: z.enum(["tokens", "users", "channels", "allPlans"]), id: positive, enabled: z.boolean() }).strict(),
	z.object({ kind: z.literal("subscriptions"), preference: z.enum(preferences) }).strict(),
	z.object({ kind: z.literal("checkin") }).strict(),
]);
const generation = z.number().int().nonnegative().safe();
const requestSchema = z.union([
	z.object({ generation, query: querySchema }).strict(),
	z.object({ generation, ticket: z.string().uuid(), action: actionSchema }).strict(),
]);
const pageSize = 20;
const endpoints: Record<CenterSection, string> = {
	profile: "user/self",
	tokens: "token/",
	models: "user/models",
	orders: "user/topup/self",
	subscriptions: "subscription/self",
	plans: "subscription/plans",
	checkin: "user/checkin",
	tasks: "task/self",
	activity: "audit/self",
	sessions: "user/sessions",
	users: "user/",
	channels: "channel/",
	allOrders: "user/topup",
	allPlans: "subscription/admin/plans",
	allLogs: "log/",
	allTasks: "task",
	audit: "audit",
	catalog: "models/",
	vendors: "vendors/",
};
const localPages = new Set<CenterSection>([
	"profile",
	"models",
	"subscriptions",
	"plans",
	"checkin",
	"sessions",
	"allPlans",
]);
function queryPath({ section, page, keyword }: CenterQuery) {
	let path = `/api/${endpoints[section]}`;
	if (localPages.has(section)) return path;
	const params = new URLSearchParams({ p: String(page), page_size: String(pageSize) });
	if (keyword) {
		if (["tokens", "users", "channels", "catalog", "vendors"].includes(section)) path += "search";
		let key = "keyword";
		if (section === "tasks" || section === "allTasks") key = "task_id";
		if (section === "activity" || section === "allLogs") key = "request_id";
		if (section === "audit") key = "username";
		params.set(key, keyword);
	}
	return `${path}?${params}`;
}
function mutation(action: CenterAction, sid?: string): { method: string; path: string; body?: unknown } | undefined {
	switch (action.kind) {
		case "deleteToken":
			return { method: "DELETE", path: `/api/token/${action.id}` };
		case "signOutDevice":
			if (sid) return { method: "DELETE", path: `/api/user/sessions/${sid}` };
			return;
		case "adjustQuota":
			return {
				method: "POST",
				path: "/api/user/manage",
				body: { id: action.id, action: "add_quota", mode: action.mode, value: action.value },
			};
		case "checkin":
			return { method: "POST", path: "/api/user/checkin" };
		case "subscriptions":
			return {
				method: "PUT",
				path: "/api/subscription/self/preference",
				body: { billing_preference: action.preference },
			};
		case "tokens":
			return {
				method: "PUT",
				path: "/api/token/?status_only=true",
				body: { id: action.id, status: action.enabled ? 1 : 2 },
			};
		case "users":
			return {
				method: "POST",
				path: "/api/user/manage",
				body: { id: action.id, action: action.enabled ? "enable" : "disable" },
			};
		case "channels":
			return { method: "POST", path: `/api/channel/${action.id}/status`, body: { status: action.enabled ? 1 : 2 } };
		case "allPlans":
			return {
				method: "PATCH",
				path: `/api/subscription/admin/plans/${action.id}`,
				body: { enabled: action.enabled },
			};
	}
}
const object = z.record(z.string(), z.unknown());
const text = z.string().max(1024);
const number = z.number().finite();
const profileSchema = z.object({
	id: positive,
	role: z.number().int(),
	permissions: z
		.object({
			admin_permissions: z
				.object({
					channel: z
						.object({
							read: z.boolean().optional(),
							operate: z.boolean().optional(),
							write: z.boolean().optional(),
						})
						.optional(),
					audit: z.object({ read: z.boolean().optional() }).optional(),
				})
				.nullish(),
		})
		.nullish(),
});
export function centerAccess(value: unknown): CenterAccess {
	const result = profileSchema.safeParse(value);
	if (!result.success) return {};
	const { id, role, permissions } = result.data;
	const permissionsMap = permissions?.admin_permissions;
	const admin = role === 10 || role === 100;
	return {
		userId: id,
		role,
		channelRead: admin && permissionsMap?.channel?.read === true,
		channelWrite: admin && permissionsMap?.channel?.write === true,
		channelOperate: admin && permissionsMap?.channel?.operate === true,
		auditRead: admin && permissionsMap?.audit?.read === true,
	};
}
// Map each route explicitly. Never forward provider secrets, prompts, unstructured audit data or login session identifiers.
function project(section: CenterSection, raw: unknown, access: CenterAccess): CenterRow {
	if (section === "models") return { title: text.parse(raw), fields: {} };
	const row = object.parse(raw);
	const str = (key: string) => text.nullish().parse(row[key]) ?? undefined;
	const num = (key: string) => number.nullish().parse(row[key]) ?? undefined;
	const bool = (key: string) => z.boolean().nullish().parse(row[key]) ?? undefined;
	const id = num("id");
	const title = str("name") || `#${id ?? "—"}`;
	const status = numStatus(row.status);
	const group = str("group");
	const created = num("created_at");
	const requestId = str("request_id");
	const username = str("username");
	const quota = num("quota");
	const used = num("used_quota");
	const requests = num("request_count");
	const toggle = (kind: "users" | "channels" | "tokens"): CenterAction | undefined => {
		if (
			!id ||
			!positive.safeParse(id).success ||
			!(status === 1 || status === 2 || (kind === "channels" && status === 3))
		)
			return;
		return { kind, id, enabled: status !== 1 };
	};
	switch (section) {
		case "profile":
			return {
				title: username || title,
				fields: {
					id,
					displayName: str("display_name"),
					group,
					quota,
					used,
					requests,
					invited: num("aff_count"),
					rewards: num("aff_quota"),
				},
			};
		case "tokens":
			return {
				title,
				fields: {
					id,
					group,
					status,
					remaining: bool("unlimited_quota") ? "unlimited" : num("remain_quota"),
					used,
					expires: num("expired_time"),
				},
				action: toggle("tokens"),
				actions: id && positive.safeParse(id).success ? [{ kind: "deleteToken", id }] : [],
			};
		case "users": {
			const role = num("role");
			const editable =
				!!id &&
				positive.safeParse(id).success &&
				(role === 1 || role === 10) &&
				role < (access.role ?? 0) &&
				id !== access.userId &&
				!row.deleted_at;
			const actions: CenterAction[] = [];
			if (editable && id) {
				const edit = userEdit(row);
				if (edit) actions.push(edit);
				if (quota !== undefined) actions.push({ kind: "adjustQuota", id, mode: "add", value: 0 });
			}
			return {
				title: username || title,
				actions,
				fields: {
					id,
					displayName: str("display_name"),
					role,
					status,
					group,
					quota,
					used,
					requests,
					remark: str("remark"),
				},
				action: editable ? toggle("users") : undefined,
			};
		}
		case "channels": {
			const edit = access.channelWrite ? channelEdit(row) : undefined;
			return {
				title,
				actions: edit ? [edit] : [],
				fields: {
					id,
					status,
					group,
					priority: num("priority"),
					weight: num("weight"),
					latency: num("response_time"),
					used,
				},
				action: access.channelOperate ? toggle("channels") : undefined,
			};
		}
		case "orders":
		case "allOrders":
			return {
				title: str("trade_no") || title,
				fields: {
					status,
					username: section === "allOrders" ? username : undefined,
					userId: section === "allOrders" ? num("user_id") : undefined,
					method: str("payment_method"),
					amount: num("money"),
					created: num("create_time"),
				},
			};
		case "plans":
		case "allPlans": {
			const enabled = bool("enabled");
			const edit = section === "allPlans" ? planEdit(row) : undefined;
			const offer = section === "plans" ? purchaseOffer(row) : undefined;

			return {
				title: str("title") || title,
				actions: edit ? [edit] : offer ? [offer] : [],
				fields: {
					id,
					status: enabled,
					duration: str("duration_unit")
						? `${str("duration_unit")}:${str("duration_unit") === "custom" ? num("custom_seconds") : num("duration_value")}`
						: undefined,
					resetPeriod: str("quota_reset_period"),
					balancePay: section === "plans" && !offer ? false : undefined,
					subtitle: str("subtitle"),
					purchaseLimit: num("max_purchase_per_user"),
					price: `${num("price_amount") ?? "—"} ${str("currency") ?? ""}`,
					quota: num("total_amount"),
				},
				action:
					section === "allPlans" && id && enabled !== undefined
						? { kind: "allPlans", id, enabled: !enabled }
						: undefined,
			};
		}
		case "subscriptions":
			return {
				title: `#${positive.parse(row.id)}`,
				fields: {
					planId: num("plan_id"),
					status,
					used: num("amount_used"),
					usedTotal: num("amount_total"),
					created: num("start_time"),
					expires: num("end_time"),
					nextReset: num("next_reset_time"),
				},
			};
		case "tasks":
		case "allTasks":
			return {
				title: str("task_id") || title,
				fields: {
					action: str("action"),
					platform: str("platform"),
					status,
					progress: str("progress"),
					quota,
					created: num("submit_time") ?? created,
					username: section === "allTasks" ? username : undefined,
				},
			};
		case "activity":
		case "audit":
			return {
				title: text.parse(row.action),
				fields: {
					created,
					status: bool("success"),
					code: num("status"),
					requestId,
					authMethod: str("auth_method"),
					username: section === "audit" ? username : undefined,
				},
			};
		case "allLogs":
			return {
				title: str("model_name") || title,
				fields: {
					username,
					type: num("type"),
					created,
					group,
					quota: num("type") === 2 && quota !== undefined ? consumptionQuota(quota, row.other) : quota,
					requestId,
					stream: bool("is_stream"),
					inputTokens: num("prompt_tokens"),
					outputTokens: num("completion_tokens"),
					channel: access.channelRead ? num("channel") : undefined,
				},
			};
		case "sessions":
			return {
				title: str("login_method") || "—",
				fields: {
					client: typeof row.user_agent === "string" ? row.user_agent.slice(0, 180) : undefined,
					device: bool("current"),
					created,
					lastActive: num("last_active_at"),
					expires: num("expires_at"),
				},
			};
		case "checkin":
			return {
				title: "",
				fields: {
					checked: bool("checked_in_today"),
					monthCount: num("checkin_count"),
					rewards: num("total_quota"),
				},
				action: row.checked_in_today === false ? { kind: "checkin" } : undefined,
			};
		case "catalog":
			return {
				title: text.parse(row.model_name),
				fields: {
					id,
					status,
					vendorId: num("vendor_id"),
					group: z.array(text).nullish().parse(row.enable_groups)?.join(", "),
				},
			};
		case "vendors":
			return { title, fields: { id, status, modelCount: num("model_count") } };
	}
}
function numStatus(value: unknown) {
	return z.union([number, text]).nullish().parse(value) ?? undefined;
}
const paged = z.object({
	items: z.array(z.unknown()).max(100).nullable(),
	page: positive.optional(),
	page_size: positive.max(100).optional(),
	total: generation,
});
function pageData(query: CenterQuery, data: unknown, access: CenterAccess) {
	const { section, page, keyword } = query;
	if (!localPages.has(section)) {
		const parsed = paged.parse(data);
		const items = parsed.items ?? [];
		if ((parsed.page ?? page) !== page || items.length > (parsed.page_size ?? pageSize))
			throw new Error("Invalid account page");
		return {
			rows: items.map((item) => project(section, item, access)),
			total: parsed.total,
			pageSize: parsed.page_size ?? pageSize,
		};
	}
	let items: unknown[];
	let preference: (typeof preferences)[number] | undefined;
	if (section === "profile") items = [data];
	else if (section === "checkin") items = [object.parse(data).stats];
	else if (section === "subscriptions") {
		const info = object.parse(data);
		preference = z.enum(preferences).parse(info.billing_preference);
		items = z
			.array(z.object({ subscription: object }))
			.parse(info.all_subscriptions ?? info.subscriptions ?? [])
			.map((item) => item.subscription);
	} else if (section === "plans" || section === "allPlans")
		items = z
			.array(z.object({ plan: object }))
			.parse(data)
			.map((item) => item.plan)
			.filter((plan) => section !== "plans" || plan.enabled === true);
	else items = z.array(z.unknown()).parse(data);
	if (keyword)
		items = items.filter((item) =>
			project(section, item, access).title.toLowerCase().includes(keyword.toLowerCase()),
		);
	const offset = (page - 1) * pageSize;
	return {
		rows: items.slice(offset, offset + pageSize).map((item) => project(section, item, access)),
		total: items.length,
		pageSize,
		preference,
	};
}
type Response = { status: number; data: unknown };
type AccountContext = {
	generation: number;
	accountLogin: boolean;
	access: CenterAccess;
	current: () => boolean;
	request: (path: string, options?: { method: string; body?: unknown }) => Promise<Response>;
	onProfile: (profile: unknown) => void;
	onBalanceChanged?: () => Promise<void>;
	limitedUntil: () => number;
	billing?: () => Promise<BillingRate | undefined>;
	notes?: () => DeviceNotes | undefined;
	logout?: () => Promise<void>;
};
const envelope = z.object({ success: z.boolean(), data: z.unknown().optional(), message: z.string().nullish() });
const checkinOff = new Set(["Check-in feature is not enabled", "签到功能未启用", "簽到功能未啟用", "签到功能未开启"]);
interface Ticket {
	expires: number;
	actions: CenterAction[];
	sessions: Map<string, string>;
	generation: number;
	userId?: number;
}

export class AccountCenter {
	private pending = new Map<string, Promise<CenterResult>>();
	private tickets = new Map<string, Ticket>();
	private epoch = 0;
	private cachedNames?: { until: number; data: Map<number, string> };
	private pricingRevision = 0;
	private pricing?: { until: number; data: ReturnType<typeof modelCatalog> };
	private writing = false;
	async run(input: unknown, context: AccountContext): Promise<CenterResult> {
		const parsed = requestSchema.safeParse(input);
		if (!parsed.success) return { status: "restricted" };
		const request = parsed.data;
		if (request.generation !== context.generation || !context.current()) return { status: "signed-out" };
		const section = "action" in request ? actionSection(request.action) : request.query.section;
		if (!canViewSection(section, context.access) || (section === "sessions" && !context.accountLogin))
			return { status: "restricted" };
		if (this.writing) return { status: "busy" };
		if ("action" in request) {
			const ticket = this.tickets.get(request.ticket);
			const offer = ticket?.actions.find((action) => matchesOffer(action, request.action));
			if (
				!ticket ||
				!offer ||
				ticket.expires < Date.now() ||
				ticket.generation !== context.generation ||
				ticket.userId !== context.access.userId
			)
				return { status: "stale" };
			if (
				section === "channels" &&
				!(request.action.kind === "editChannel" ? context.access.channelWrite : context.access.channelOperate)
			)
				return { status: "restricted" };
			this.tickets.clear();
			this.epoch++;
			this.cachedNames = undefined;
			this.pricing = undefined;
			this.writing = true;
			try {
				return await this.send(context, request.action, offer, ticket);
			} finally {
				this.writing = false;
			}
		}
		const key = JSON.stringify([this.epoch, context.generation, context.access, request.query]);
		const pending = this.pending.get(key);
		if (pending) return pending;
		if (this.pending.size >= 3) return { status: "busy" };
		const operation = this.load(context, request.query);
		this.pending.set(key, operation);
		try {
			return await operation;
		} finally {
			this.pending.delete(key);
		}
	}
	private async load(context: AccountContext, query: CenterQuery): Promise<CenterResult> {
		try {
			const epoch = this.epoch;
			if (query.section === "models" && !query.refresh && this.pricing && this.pricing.until > Date.now())
				return { status: "ready", ticket: randomUUID(), ...catalogPage(this.pricing.data, query, pageSize) };
			const revision = query.section === "models" ? ++this.pricingRevision : undefined;
			if (query.section === "models" && query.refresh) this.pricing = undefined;
			const response = await context.request(queryPath(query));
			if (!context.current()) return { status: "signed-out" };
			if (response.status === 401 || response.status === 403) return { status: "restricted" };
			if (response.status !== 200) return { status: "unavailable" };
			const parsed = envelope.parse(response.data);
			if (
				query.section === "checkin" &&
				((!parsed.success && checkinOff.has(parsed.message ?? "")) ||
					(parsed.success && object.safeParse(parsed.data).data?.enabled === false))
			)
				return { status: "not-enabled" };
			if (!parsed.success) return { status: "rejected" };
			const data = query.section === "profile" ? (object.parse(parsed.data).user ?? parsed.data) : parsed.data;
			if (query.section === "models") {
				if (epoch !== this.epoch) return { status: "stale" };
				const titles = z.array(text).parse(data);
				const billing = await context.billing?.();
				if (!context.current()) return { status: "signed-out" };
				let prices: unknown;
				if (titles.length && context.limitedUntil() <= Date.now()) {
					try {
						const result = await context.request("/api/pricing");
						if (result.status === 200) prices = result.data;
					} catch {
						if (context.limitedUntil() > Date.now()) return this.failure(context, "unavailable");
					}
				}
				if (!context.current()) return { status: "signed-out" };
				if (epoch !== this.epoch) return { status: "stale" };
				const catalog = modelCatalog(titles, prices, billing?.perUsd);
				if (revision === this.pricingRevision)
					this.pricing = catalog.pricingUnavailable ? undefined : { until: Date.now() + 60000, data: catalog };
				return { status: "ready", ticket: randomUUID(), ...catalogPage(catalog, query, pageSize) };
			}
			const page = pageData(query, data, context.access);
			const sessions = new Map<string, string>();
			const billing = await this.details(context, query, page.rows, data, sessions);
			if (!context.current()) return { status: "signed-out" };
			if (epoch !== this.epoch) return { status: "stale" };
			if (query.section === "profile") context.onProfile(data);
			const actions = page.rows.flatMap((row) => [...(row.actions ?? []), ...(row.action ? [row.action] : [])]);
			if (page.preference)
				for (const preference of preferences)
					if (preference !== page.preference) actions.push({ kind: "subscriptions", preference });
			const ticket = randomUUID();
			if (actions.length) {
				if (this.tickets.size >= 8) this.tickets.clear();
				this.tickets.set(ticket, {
					expires: Date.now() + 120000,
					actions,
					sessions,
					generation: context.generation,
					userId: context.access.userId,
				});
			}
			return { status: "ready", ...page, ticket, billing };
		} catch {
			return this.failure(context, "unavailable");
		}
	}
	private async details(
		context: AccountContext,
		query: CenterQuery,
		rows: CenterRow[],
		data: unknown,
		sessions: Map<string, string>,
	) {
		const { section, page } = query;
		if (section === "sessions") {
			const notes = context.notes?.();
			const items = z.array(object).parse(data);
			for (const [index, row] of rows.entries()) {
				const sid = z
					.string()
					.uuid()
					.safeParse(items[(page - 1) * pageSize + index]?.sid).data;
				if (!sid || typeof row.fields.device !== "boolean") continue;
				const ref = randomUUID();
				sessions.set(ref, sid);
				row.actions = [];
				if (notes) {
					const note = notes.get(sid);
					row.fields.note = note;
					row.actions.push({ kind: "deviceNote", ref, note });
				}
				row.actions.push({ kind: "signOutDevice", ref, current: row.fields.device });
			}
			return;
		}
		const billing =
			section === "profile" ||
			rows.some((row) =>
				[
					row.fields.quota,
					row.fields.used,
					row.fields.remaining,
					row.fields.rewards,
					row.fields.usedTotal,
					row.fields.todayQuota,
				].some((v) => typeof v === "number"),
			)
				? await context.billing?.()
				: undefined;
		if (!context.current() || context.limitedUntil() > Date.now()) return billing;
		// Extra dashboard data is optional. Keep the primary page usable during a partial site outage.
		try {
			if (section === "profile" && rows[0] && context.billing) {
				const today = new Date();
				today.setHours(0, 0, 0, 0);
				const summary = await this.extra(
					context,
					`/api/data/self?start_timestamp=${Math.floor(today.getTime() / 1000)}&end_timestamp=${Math.floor(Date.now() / 1000)}`,
				);
				Object.assign(rows[0].fields, usageToday(summary, positive.parse(rows[0].fields.id)));
			}
			if (section === "allOrders" && rows.some((row) => row.fields.userId && !row.fields.username)) {
				if (!this.cachedNames || this.cachedNames.until <= Date.now()) {
					const users = await this.extra(context, "/api/user/?p=1&page_size=100");
					if (context.current()) this.cachedNames = { until: Date.now() + 120000, data: orderNames(users) };
				}
				for (const { fields } of rows) {
					if (typeof fields.userId === "number" && !fields.username)
						fields.username = this.cachedNames?.data.get(fields.userId);
				}
			}
		} catch {
			return billing;
		}
		return billing;
	}
	private async extra(context: AccountContext, path: string) {
		const response = await context.request(path);
		const parsed = envelope.parse(response.data);
		if (response.status === 200 && parsed.success) return parsed.data;
	}
	private async send(
		context: AccountContext,
		action: CenterAction,
		offer: CenterAction,
		ticket: Ticket,
	): Promise<CenterResult> {
		let dispatched = false;
		try {
			const sid = "ref" in action ? ticket.sessions.get(action.ref) : undefined;
			if (action.kind === "deviceNote") {
				const notes = context.notes?.();
				if (!notes || !sid) return { status: "stale" };
				notes.set(sid, action.note);
				return { status: "saved" };
			}
			let change = mutation(action, sid);
			if (action.kind === "purchasePlan") {
				const fresh = await this.extra(context, "/api/subscription/plans");
				if (!context.current()) return { status: "signed-out" };
				const records = z.array(z.object({ plan: object })).parse(fresh);
				const matching = records.filter((item) => item.plan.id === action.id);
				const offer = matching.length === 1 ? purchaseOffer(matching[0].plan) : undefined;
				if (ticket.expires < Date.now() || !offer || !matchesOffer(offer, action)) return { status: "stale" };
				change = { method: "POST", path: "/api/subscription/balance/pay", body: { plan_id: action.id } };
			}
			if (action.kind === "editUser" || action.kind === "editPlan" || action.kind === "editChannel") {
				const fresh = await this.extra(context, originalPath(action));
				if (!context.current()) return { status: "signed-out" };
				if (ticket.expires < Date.now()) return { status: "stale" };
				const patch = replacement(action, offer, fresh, context.access.role ?? 0);
				if (!patch) return { status: "stale" };
				change = { method: "PUT", ...patch };
			}
			if (!change) return { status: "stale" };
			const { path, ...options } = change;
			dispatched = true;
			const response = await context.request(path, options);
			if (!context.current()) return { status: "signed-out" };
			if (response.status === 401 || response.status === 403) return { status: "restricted" };
			if (response.status >= 500) return { status: "uncertain" };
			const result = envelope.parse(response.data);
			if (response.status !== 200 || !result.success) {
				if (action.kind === "purchasePlan") {
					const reason = result.message ?? "";
					if (/insufficient balance|余额不足|餘額不足/i.test(reason)) return { status: "insufficient" };
					if (/purchase limit|限购|购买次数|購買次數/i.test(reason)) return { status: "purchase-limit" };
					if (/not allow balance|not enabled|不允许余额|未启用/i.test(reason))
						return { status: "payment-disabled" };
				}
				return { status: "rejected" };
			}
			if (action.kind === "purchasePlan" || action.kind === "checkin") {
				// The server has already confirmed this write. A failed balance read cannot undo it.
				void context.onBalanceChanged?.().catch(() => undefined);
			}
			if (action.kind === "signOutDevice") {
				const revoked = object.parse(result.data);
				if (revoked.revoked_sid !== sid || revoked.current !== action.current) return { status: "uncertain" };
				if (action.current) await context.logout?.();
			}
			if (action.kind === "channels" && result.data !== true) return { status: "stale" };
			if (action.kind === "subscriptions" && object.parse(result.data).billing_preference !== action.preference)
				return { status: "uncertain" };
			return { status: "saved" };
		} catch {
			return this.failure(context, dispatched ? "uncertain" : "unavailable");
		}
	}
	private failure(context: AccountContext, status: "uncertain" | "unavailable"): CenterResult {
		if (!context.current()) return { status: "signed-out" };
		const retryAt = context.limitedUntil();
		return retryAt > Date.now() ? { status: "limited", retryAt } : { status };
	}
}
