import type { AgentTurnUsage } from "@567agent/agent-bridge";
import { useTranslation } from "react-i18next";

const tokenFields = [
	"inputTokens",
	"outputTokens",
	"cachedReadTokens",
	"cachedWriteTokens",
	"thoughtTokens",
	"totalTokens",
] as const;

export function UsageDetails({ usage, estimatedCostUsd, offlineEstimateUsd, client }: { client?: string; usage?: AgentTurnUsage; estimatedCostUsd?: number; offlineEstimateUsd?: number }) {
	const { t, i18n } = useTranslation("project");
	const number = new Intl.NumberFormat(i18n.resolvedLanguage);
	const input = usage?.inputTokens;
	const cached = usage?.cachedReadTokens;
	const hitRate = client === "codex" && input !== undefined && input > 0 && cached !== undefined && cached >= 0 && cached <= input
		? new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent", maximumFractionDigits: 1 }).format(cached / input)
		: undefined;
	const cost = new Intl.NumberFormat(i18n.resolvedLanguage, {
		style: "currency",
		currency: "USD",
		currencyDisplay: "code",
		maximumSignificantDigits: 4,
	});
	return (
		<dl className="mt-2 grid max-w-md grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-xs text-muted-foreground">
			{usage &&
				tokenFields.map((field) => (
					<div key={field} className="contents">
						<dt>{t(`bridge.usage.${field}`)}</dt>
						<dd className="text-end tabular-nums">
							{usage[field] === undefined ? t("bridge.usage.unreported") : number.format(usage[field])}
						</dd>
					</div>
				))}
			{hitRate && (
				<>
					<dt>{t("bridge.usage.cacheHitRate")}</dt>
					<dd className="text-end tabular-nums">{hitRate}</dd>
				</>
			)}
			{estimatedCostUsd !== undefined ? (
				<>
					<dt>{t("bridge.usage.openCodeEstimate")}</dt>
					<dd className="text-end tabular-nums">{cost.format(estimatedCostUsd)}</dd>
				</>
			) : null}
			{estimatedCostUsd === undefined && offlineEstimateUsd !== undefined ? (
				<>
					<dt>{t("bridge.usage.offlineEstimate")}</dt>
					<dd className="text-end tabular-nums">{cost.format(offlineEstimateUsd)}</dd>
				</>
			) : null}
		</dl>
	);
}
