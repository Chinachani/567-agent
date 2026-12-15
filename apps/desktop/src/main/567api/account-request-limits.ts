import { createVersionedJsonConfigStore } from "@567agent/toolkit/config-store";
import { normalizeApi567Origin } from "../../shared/service-routes.js";
import { getApplicationCacheService } from "../cache/application-cache-service.js";
import { getAppLogger } from "../logger.js";
import { retryAfter } from "./billed-usage.js";

// A site can limit traffic from the whole machine, even before sign-in.
// Never persist a request URL, account identifier or response body here.
function cooldownStore(scope: "origin" | "token-key") {
	return createVersionedJsonConfigStore({
		name: "567 API request cooldowns",
		path: getApplicationCacheService()
			.namespace("api567-rate-limits")
			.path(scope === "origin" ? "origins.json" : "token-keys.json"),
		normalize(value: unknown) {
			const deadlines: Record<string, number> = {};
			if (
				value &&
				typeof value === "object" &&
				"schemaVersion" in value &&
				value.schemaVersion === 1 &&
				"deadlines" in value &&
				value.deadlines &&
				typeof value.deadlines === "object"
			) {
				const now = Date.now();
				for (const [origin, until] of Object.entries(value.deadlines)) {
					if (normalizeApi567Origin(origin) === origin && Number.isSafeInteger(until) && until > now) {
						deadlines[origin] = until;
					}
				}
			}
			return { schemaVersion: 1, deadlines };
		},
	});
}

export class AccountRequestLimits {
	private readonly store;
	private readonly state;

	constructor(scope: "origin" | "token-key" = "origin") {
		this.store = cooldownStore(scope);
		this.state = this.store.readSync();
	}

	get(origin: string): number {
		return this.state.deadlines[origin] ?? 0;
	}

	async record(origin: string, header: string | string[] | undefined): Promise<number> {
		const now = Date.now();
		const requested = retryAfter(header, now);
		const deadline = Math.max(this.get(origin), requested > now ? requested : now + 120_000);
		this.state.deadlines[origin] = deadline;
		try {
			await this.store.write(this.state);
		} catch {
			getAppLogger("567api").warn("Could not persist request cooldown; retaining it in memory");
		}
		return deadline;
	}
}
