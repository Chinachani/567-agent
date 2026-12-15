import type { BillingRate } from "./billing-rate.js";
export const personalSections = [
	"profile",
	"tokens",
	"models",
	"orders",
	"subscriptions",
	"plans",
	"checkin",
	"tasks",
	"activity",
	"sessions",
] as const;
export const adminSections = [
	"users",
	"channels",
	"allOrders",
	"allPlans",
	"allLogs",
	"allTasks",
	"audit",
	"catalog",
	"vendors",
] as const;
export type CenterSection = (typeof personalSections)[number] | (typeof adminSections)[number];
export const preferences = ["subscription_first", "wallet_first", "subscription_only", "wallet_only"] as const;
export type BillingPreference = (typeof preferences)[number];
export type CenterAccess = {
	userId?: number;
	role?: number;
	channelRead?: boolean;
	channelOperate?: boolean;
	channelWrite?: boolean;
	auditRead?: boolean;
};
export function canViewSection(section: CenterSection, access: CenterAccess): boolean {
	if (!adminSections.some((key) => key === section)) return true;
	if (access.role !== 10 && access.role !== 100) return false;
	if (section === "channels") return access.channelRead === true;
	if (section === "audit") return access.auditRead === true;
	return true;
}
export type PriceTier = {
	label?: string;
	limit?: { field: "len" | "p" | "c"; comparison: string; tokens: number };
	inputUsd?: number;
	outputUsd?: number;
	cacheUsd?: number;
	writeUsd?: number;
	writeHourUsd?: number;
	writeHalfDayUsd?: number;
	imageInputUsd?: number;
	imageOutputUsd?: number;
	imageCacheUsd?: number;
	audioInputUsd?: number;
	audioOutputUsd?: number;
	callUsd?: number;
	imageUsd?: number;
};
export type PriceRow = PriceTier & { group: string; variable?: boolean; conditional?: boolean; tiers?: PriceTier[] };
export type AccountEdit =
	| { kind: "editUser"; id: number; username: string; displayName: string; group: string; remark: string }
	| { kind: "adjustQuota"; id: number; mode: "add" | "subtract"; value: number }
	| { kind: "editChannel"; id: number; name: string; priority: number; weight: number }
	| {
			kind: "editPlan";
			id: number;
			title: string;
			subtitle: string;
			price: number;
			quota: number;
			purchaseLimit: number;
	  }
	| { kind: "deviceNote"; ref: string; note: string };
export type CenterAction =
	| AccountEdit
	| {
			kind: "purchasePlan";
			id: number;
			title: string;
			price: number;
			currency: string;
			durationUnit: string;
			duration: number;
			quota: number;
			reset: string;
			resetSeconds: number;
			limit: number;
			upgrade: string;
			downgrade: string;
			overflow: boolean;
			subtitle: string;
	  }
	| { kind: "deleteToken"; id: number }
	| { kind: "signOutDevice"; ref: string; current: boolean }
	| { kind: "tokens" | "channels" | "users" | "allPlans"; id: number; enabled: boolean }
	| { kind: "checkin" }
	| { kind: "subscriptions"; preference: BillingPreference };
export type CenterQuery = {
	section: CenterSection;
	page: number;
	keyword: string;
	vendor?: string;
	group?: string;
	refresh?: boolean;
};
export type CenterRequest = { generation: number } & (
	| { query: CenterQuery }
	| { action: CenterAction; ticket: string }
);
export type CenterField = (typeof fieldNames)[number];
const fieldNames = [
	"id",
	"username",
	"group",
	"quota",
	"used",
	"requests",
	"invited",
	"rewards",
	"created",
	"expires",
	"method",
	"amount",
	"price",
	"remaining",
	"usedTotal",
	"nextReset",
	"modelCount",
	"priority",
	"latency",
	"status",
	"userId",
	"requestId",
	"stream",
	"tokens",
	"channel",
	"lastActive",
	"todayQuota",
	"todayTokens",
	"note",
	"weight",
	"inputTokens",
	"outputTokens",
	"remark",
	"subtitle",
	"purchaseLimit",
	"duration",
	"balancePay",
	"resetPeriod",
	"client",
	"device",
	"checked",
	"monthCount",
	"planId",
	"role",
	"action",
	"progress",
	"vendorId",
	"type",
	"platform",
	"taskId",
	"displayName",
	"model",
	"authMethod",
	"code",
] as const;
export type CenterRow = {
	title: string;
	fields: Partial<Record<CenterField, string | number | boolean>>;
	action?: CenterAction;
	actions?: CenterAction[];
	prices?: PriceRow[];
	vendor?: string;
};
export type CenterResult =
	| {
			status: "ready";
			rows: CenterRow[];
			total: number;
			pageSize: number;
			ticket: string;
			preference?: BillingPreference;
			billing?: BillingRate;
			vendors?: string[];
			groups?: string[];
			pricingUnavailable?: boolean;
	  }
	| { status: "saved" }
	| {
			status:
				| "insufficient"
				| "purchase-limit"
				| "payment-disabled"
				| "not-enabled"
				| "signed-out"
				| "restricted"
				| "unavailable"
				| "limited"
				| "stale"
				| "uncertain"
				| "rejected"
				| "busy";
			retryAt?: number;
	  };
