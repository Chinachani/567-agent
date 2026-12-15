/** A quota unit is an accounting unit, independent of model token counts. */
export interface BillingRate {
	perUsd: number;
	symbol?: string;
	exchange?: number;
}

function positive(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function billingFromStatus(data: Record<string, unknown>): BillingRate | undefined {
	const perUsd = data.quota_per_unit;
	if (!positive(perUsd)) return;
	const mode = data.quota_display_type ?? (data.display_in_currency === false ? "TOKENS" : "USD");
	if (mode === "CNY" && positive(data.usd_exchange_rate))
		return { perUsd, symbol: "¥", exchange: data.usd_exchange_rate };
	if (
		mode === "CUSTOM" &&
		positive(data.custom_currency_exchange_rate) &&
		typeof data.custom_currency_symbol === "string"
	) {
		const symbol = data.custom_currency_symbol.trim();
		if (symbol && symbol.length <= 12) return { perUsd, symbol, exchange: data.custom_currency_exchange_rate };
	}
	if (mode === "USD") return { perUsd, symbol: "$", exchange: 1 };
	return { perUsd };
}

export function formatAmount(quota: number, rate?: BillingRate): string | undefined {
	if (!rate?.symbol || !positive(rate.perUsd) || !positive(rate.exchange) || !Number.isSafeInteger(quota)) return;
	const amount = (quota / rate.perUsd) * rate.exchange;
	if (!Number.isFinite(amount)) return;
	const absolute = Math.abs(amount);
	const digits =
		absolute > 0 && absolute < 0.00000001
			? absolute.toPrecision(3)
			: absolute.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 8 });
	return `${amount < 0 ? "−" : ""}${rate.symbol}${digits}`;
}
