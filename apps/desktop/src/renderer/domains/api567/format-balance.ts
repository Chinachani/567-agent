import type { Api567Status } from "@preload/api-types/567api";
import { i18n } from "@shared/i18n";
import { type BillingRate, formatAmount } from "@/shared/billing-rate";

export function quotaUnits(quota: number) {
	return i18n.t("settings:usageBill.units", { amount: quota.toLocaleString(i18n.resolvedLanguage) });
}

export function displayQuota(quota: number, billing?: BillingRate) {
	return formatAmount(quota, billing) ?? quotaUnits(quota);
}

export function accountBalance({ quota, billing, quotaUsd }: Pick<Api567Status, "quota" | "billing" | "quotaUsd">) {
	if (quota != null) return displayQuota(quota, billing);
	// Older sessions can have just a USD amount, without the original quota.
	if (quotaUsd == null || !Number.isFinite(quotaUsd)) return "—";
	return quotaUsd.toLocaleString(i18n.resolvedLanguage, {
		style: "currency",
		currency: "USD",
		currencyDisplay: "narrowSymbol",
		maximumFractionDigits: 8,
	});
}
