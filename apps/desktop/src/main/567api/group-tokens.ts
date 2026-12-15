import { z } from "zod";

const tokenSchema = z.object({
	id: z.number().int().positive(),
	name: z.string(),
	group: z.string().optional(),
	status: z.number().int(),
	key: z.string().optional(),
	expired_time: z.number().optional(),
	remain_quota: z.number().optional(),
	unlimited_quota: z.boolean().optional(),
	model_limits_enabled: z.boolean().optional(),
	allow_ips: z.string().nullish(),
});

export type RawNewApiToken = z.infer<typeof tokenSchema>;

const pageSchema = z.object({
	items: z.array(tokenSchema),
	total: z.number().int().nonnegative().optional(),
	page: z.number().int().optional(),
});

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Older sites return a bare array or nest the rows under data/tokens instead of items.
export function parseTokenPage(response: unknown) {
	if (isRecord(response) && "success" in response && response.success !== true) return undefined;
	const data = isRecord(response) && isRecord(response.data) ? response.data : response;
	const items = isRecord(data) ? (data.items ?? data.tokens ?? data.data) : data;
	const page = pageSchema.safeParse(isRecord(data) ? { ...data, items } : { items });
	return page.success ? page.data : undefined;
}

export function tokenGroup(group?: string): string {
	return !group || group === "默认分组" ? "default" : group;
}

export function tokenName(group?: string): string {
	return tokenGroup(group) === "default" ? "567 Agent" : `567 Agent [${group}]`;
}

export function selectGroupToken(
	tokens: RawNewApiToken[],
	group: string,
	now = Date.now(),
): RawNewApiToken | undefined {
	const target = tokenGroup(group);
	const name = tokenName(group);
	const eligible = tokens.filter((token) => {
		if (token.status !== 1 || tokenGroup(token.group) !== target) return false;
		if (token.expired_time !== undefined && token.expired_time !== -1 && token.expired_time <= now / 1000)
			return false;
		return token.unlimited_quota === true || token.remain_quota === undefined || token.remain_quota > 0;
	});
	return (
		eligible.find((token) => token.name === name) ??
		eligible.find((token) => !token.model_limits_enabled && !token.allow_ips?.trim()) ??
		eligible[0]
	);
}

export function fullTokenKey(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const key = value.trim();
	if (key.length < 20 || /[\s*•…]/.test(key) || key.includes("...")) return undefined;
	return key.startsWith("sk-") ? key : `sk-${key}`;
}
