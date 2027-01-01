import { Button } from "@shared/components/ui/button";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatAmount } from "@/shared/billing-rate";
import type { LocalUsageMonth } from "@/shared/local-usage-log";
import { useApi567BilledUsage } from "../../api567/hooks/useApi567BilledUsage";
import { formatEstimatedCost } from "../usage-cost";
import { UsageTimeChart } from "./UsageTimeChart";

interface AnnualReviewProps {
	months: readonly LocalUsageMonth[];
	signedIn: boolean;
	loading: boolean;
	failed: boolean;
}

function AnnualBill({ year, signedIn }: { year: number; signedIn: boolean }) {
	const { t } = useTranslation("settings");
	const { snapshot, loading, locked, refresh } = useApi567BilledUsage(signedIn, year);
	const quota = snapshot?.quota;
	const amount = quota === undefined ? undefined : formatAmount(quota, snapshot?.billing);
	const status = signedIn ? snapshot?.status : "signed-out";
	return (
		<section className="flex flex-wrap items-center justify-between gap-3 border-y border-border/60 py-4">
			<div className="min-w-0 space-y-1">
				<h2 className="text-sm font-semibold">{t("usageLog.annual.billed")}</h2>
				<div role="status" className="text-xs text-muted-foreground">
					{loading ? (
						t("usageLog.refreshing")
					) : quota !== undefined ? (
						<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
							<strong className="text-xl font-semibold tabular-nums text-foreground">
								{amount ?? t("usageLog.site.quota", { quota: quota.toLocaleString() })}
							</strong>
							{!amount && <span>{t("usageLog.site.noConversion")}</span>}
							{snapshot?.checkedAt && (
								<span>{t("usageLog.site.asOf", { time: new Date(snapshot.checkedAt).toLocaleString() })}</span>
							)}
							{status === "stale" && <span>{t("usageLog.annual.stale")}</span>}
						</div>
					) : (
						t(
							status === "signed-out"
								? "usageLog.site.signed-out"
								: status === "restricted"
									? "usageLog.site.restricted"
									: "usageLog.site.unavailable",
						)
					)}
				</div>
				<p className="text-xs text-muted-foreground">{t("usageLog.annual.billScope")}</p>
			</div>
			{signedIn && (
				<Button
					variant="outline"
					className="transition-colors focus-visible:ring-1 focus-visible:ring-ring active:bg-muted disabled:text-muted-foreground motion-reduce:transition-none"
					disabled={loading || locked}
					onClick={refresh}
				>
					{t("usageLog.site.refresh")}
				</Button>
			)}
		</section>
	);
}

export function UsageAnnualReview({ months, signedIn, loading, failed }: AnnualReviewProps) {
	const { t, i18n } = useTranslation("settings");
	const today = new Date();
	const currentYear = today.getFullYear();
	const [year, setYear] = useState(currentYear);
	const monthCount = year === currentYear ? today.getMonth() + 1 : 12;
	const series = useMemo(() => {
		const format = new Intl.DateTimeFormat(i18n.language, { month: "short" });
		const selected = new Map(months.filter((value) => value.year === year).map((value) => [value.month, value]));
		return Array.from({ length: monthCount }, (_, month) => {
			const timestamp = new Date(year, month, 1).getTime();
			const value = selected.get(month);
			return {
				timestamp,
				label: format.format(timestamp),
				tokens: value?.tokens ?? 0,
				calls: value?.calls ?? 0,
				reportedCalls: value?.reportedCalls ?? 0,
				estimatedCalls: value?.estimatedCalls ?? 0,
				estimatedCostUsd: value?.estimatedCostUsd ?? 0,
			};
		});
	}, [months, year, monthCount, i18n.language]);
	const total = series.reduce(
		(sum, item) => ({
			calls: sum.calls + item.calls,
			tokens: sum.tokens + item.tokens,
			reportedCalls: sum.reportedCalls + item.reportedCalls,
			estimatedCalls: sum.estimatedCalls + item.estimatedCalls,
			estimatedCostUsd: sum.estimatedCostUsd + item.estimatedCostUsd,
		}),
		{ calls: 0, tokens: 0, reportedCalls: 0, estimatedCalls: 0, estimatedCostUsd: 0 },
	);
	return (
		<div className="flex min-w-0 flex-col gap-5">
			<div className="flex flex-wrap items-center gap-3">
				<Button
					variant="outline"
					className="transition-colors focus-visible:ring-1 focus-visible:ring-ring active:bg-muted disabled:text-muted-foreground motion-reduce:transition-none"
					disabled={year <= 2000}
					onClick={() => setYear(year - 1)}
				>
					{t("usageLog.annual.previous")}
				</Button>
				<h2 aria-live="polite" className="text-lg font-semibold tabular-nums">
					{t("usageLog.annual.year", { year })}
				</h2>
				<Button
					variant="outline"
					className="transition-colors focus-visible:ring-1 focus-visible:ring-ring active:bg-muted disabled:text-muted-foreground motion-reduce:transition-none"
					disabled={year >= currentYear}
					onClick={() => setYear(year + 1)}
				>
					{t("usageLog.annual.next")}
				</Button>
			</div>
			<AnnualBill key={year} signedIn={signedIn} year={year} />
			{loading ? (
				<p role="status">{t("usageLog.refreshing")}</p>
			) : total.calls ? (
				<>
					<dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-4 text-xs text-muted-foreground">
						<div>
							<dt>{t("usageLog.annual.localCalls")}</dt>
							<dd className="mt-1 text-xl font-semibold tabular-nums text-foreground">
								{total.calls.toLocaleString()}
							</dd>
						</div>
						<div>
							<dt>{t("usageLog.annual.tokens")}</dt>
							<dd className="mt-1 text-xl font-semibold tabular-nums text-foreground">
								{total.reportedCalls ? total.tokens.toLocaleString() : "—"}
							</dd>
							<dd>{t("usageLog.annual.missingTokens", { count: total.calls - total.reportedCalls })}</dd>
						</div>
						<div>
							<dt>{t("usageLog.annual.estimate")}</dt>
							<dd className="mt-1 text-xl font-semibold tabular-nums text-foreground">
								{formatEstimatedCost(total.estimatedCostUsd)}
							</dd>
							<dd>
								{t("usageLog.metrics.estimatedCoverage", { covered: total.estimatedCalls, total: total.calls })}
							</dd>
						</div>
						<div>
							<dt>{t("usageLog.annual.missing")}</dt>
							<dd className="mt-1 text-xl font-semibold tabular-nums text-foreground">
								{(total.calls - total.estimatedCalls).toLocaleString()}
							</dd>
						</div>
					</dl>
					{total.reportedCalls > 0 && <UsageTimeChart buckets={series} />}
					<div className="overflow-x-auto">
						<table className="w-full whitespace-nowrap text-right text-sm tabular-nums">
							<caption className="pb-2 text-left font-semibold">{t("usageLog.annual.byMonth")}</caption>
							<thead className="text-xs text-muted-foreground">
								<tr>
									<th scope="col" className="py-2 text-left">
										{t("usageLog.annual.month")}
									</th>
									<th scope="col" className="pl-4">
										{t("usageLog.annual.localCalls")}
									</th>
									<th scope="col" className="pl-4">
										{t("usageLog.annual.tokens")}
									</th>
									<th scope="col" className="pl-4">
										{t("usageLog.annual.estimate")}
									</th>
									<th scope="col" className="pl-4">
										{t("usageLog.annual.missing")}
									</th>
								</tr>
							</thead>
							<tbody>
								{series
									.filter((item) => item.calls)
									.map((item) => (
										<tr key={item.timestamp} className="border-t border-border/60">
											<th scope="row" className="py-2 text-left font-medium">
												{item.label}
											</th>
											<td>{item.calls.toLocaleString()}</td>
											<td>{item.reportedCalls ? item.tokens.toLocaleString() : "—"}</td>
											<td>{formatEstimatedCost(item.estimatedCostUsd)}</td>
											<td>{(item.calls - item.estimatedCalls).toLocaleString()}</td>
										</tr>
									))}
							</tbody>
						</table>
					</div>
				</>
			) : (
				!failed && <p className="text-sm text-muted-foreground">{t("usageLog.annual.empty")}</p>
			)}
		</div>
	);
}
