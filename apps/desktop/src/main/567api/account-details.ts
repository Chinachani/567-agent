import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteJSON } from "@567agent/toolkit/atomic-write";
import { z } from "zod";

export class DeviceNotes {
	private readonly path: string;
	private readonly notes: Record<string, string>;
	constructor(directory: string, origin: string, id: number) {
		const account = createHash("sha256")
			.update(JSON.stringify([origin, id]))
			.digest("hex");
		this.path = join(directory, `${account}.json`);
		this.notes = existsSync(this.path)
			? z.record(z.string(), z.string().max(80)).parse(JSON.parse(readFileSync(this.path, "utf8")))
			: {};
	}
	private key(sid: string) {
		return createHash("sha256").update(sid).digest("hex");
	}
	get(sid: string) {
		return this.notes[this.key(sid)] ?? "";
	}
	set(sid: string, note: string) {
		const key = this.key(sid);
		if (note) this.notes[key] = note;
		else delete this.notes[key];
		atomicWriteJSON(this.path, this.notes);
	}
}

const count = z.number().int().safe().nonnegative();
const daily = z.array(z.object({ user_id: count.optional(), token_used: count, quota: count }));
export function usageToday(data: unknown, userId: number) {
	const items = daily.safeParse(data).data;
	if (!items?.length) return;
	let todayTokens = 0;
	let todayQuota = 0;
	for (const item of items) {
		if (item.user_id !== undefined && item.user_id !== userId) return;
		todayTokens += item.token_used;
		todayQuota += item.quota;
	}
	if (Number.isSafeInteger(todayTokens) && Number.isSafeInteger(todayQuota)) return { todayTokens, todayQuota };
}

export function orderNames(users: unknown) {
	const entries = z
		.object({ items: z.array(z.object({ id: count, username: z.string().max(128) })).max(100) })
		.safeParse(users).data;
	return new Map((entries?.items ?? []).map((item) => [item.id, item.username]));
}
