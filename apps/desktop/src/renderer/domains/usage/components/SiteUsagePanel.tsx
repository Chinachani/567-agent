import { Button } from "@shared/components/ui/button";
import { Input } from "@shared/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@shared/components/ui/select";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type BillingRate, formatAmount } from "@/shared/billing-rate";
import type { Api567SiteUsage, SiteUsageEntry, SiteUsageQuery } from "@/shared/local-usage-log";

function pageSum(rows: SiteUsageEntry[], field: "quota" | "input" | "output"): number | undefined {
	let sum = 0;
	for (const row of rows) {
		const value = row[field];
		if (value === undefined) return undefined;
		sum += value;
	}
	return Number.isSafeInteger(sum) ? sum : undefined;
}

function SiteAmount({ quota, type, billing }: { quota?: number; type: 2 | 6; billing?: BillingRate }) {
	const { t } = useTranslation("settings");
	const sign = type === 6 && quota ? "+" : "";
	const amount = quota !== undefined ? formatAmount(quota, billing) : undefined;
	return (
		<div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1 break-all tabular-nums">
			<span className="font-medium text-foreground">
				{t("usageLog.site.amount", { amount: amount ? sign + amount : "—" })}
			</span>
			{!amount && <span>{t("usageLog.site.quota", { quota: quota === undefined ? "—" : sign + quota.toLocaleString() })}</span>}
		</div>
	);
}

export function SiteUsagePanel({ signedIn }: { signedIn: boolean }) {
	const { t } = useTranslation("settings");
	const [query, setQuery] = useState<SiteUsageQuery>(() => ({ page: 1, type: 2, days: 1, until: Date.now() }));
	const [result, setResult] = useState<Api567SiteUsage>();
	const [busy, setBusy] = useState(false);
	const [retryAt, setRetryAt] = useState(0);
	useEffect(() => {
		if (!signedIn) return;
		let current = true;
		setBusy(true);
		void window.agent567.api567
			.getSiteUsage(query)
			.then((response) => {
				if (!current) return;
				setResult(response);
				if (response.status === "limited") setRetryAt(response.retryAt ?? Date.now() + 30000);
			})
			.catch(() => {
				if (current) setResult({ status: "unavailable" });
			})
			.finally(() => {
				if (current) setBusy(false);
			});
		return () => {
			current = false;
		};
	}, [query, signedIn]);
	useEffect(() => {
		if (!retryAt) return;
		const timeout = setTimeout(() => setRetryAt(0), Math.min(2147483647, Math.max(0, retryAt - Date.now())));
		return () => clearTimeout(timeout);
	}, [retryAt]);
	if (!signedIn) return <p className="text-sm text-muted-foreground">{t("usageLog.site.signed-out")}</p>;
	const disabled = busy || retryAt > 0;
	const page = result?.status === "ready" ? result : undefined;
	const pages = page ? Math.max(1, Math.ceil(page.total / page.pageSize)) : 1;
	function change(patch: Partial<SiteUsageQuery>) {
		setResult(undefined);
		setQuery((previous) => ({ ...previous, page: 1, until: Date.now(), ...patch }));
	}
	return (
		<section className="min-w-0 overflow-hidden rounded-xl border border-border/60 bg-card/70" aria-busy={busy}>
			<div className="space-y-3 p-4">
				<div className="flex flex-wrap items-center gap-2">
					{([2, 5, 6] as const).map((type) => (
						<Button
							key={type}
							disabled={disabled}
							size="sm"
							variant={query.type === type ? "outline" : "ghost"}
							aria-pressed={query.type === type}
							onClick={() => change({ type })}
						>
							{t(`usageLog.site.type${type}`)}
						</Button>
					))}
					<Select
						value={String(query.days)}
						disabled={disabled}
						onValueChange={(days) => change({ days: Number(days) as SiteUsageQuery["days"] })}
					>
						<SelectTrigger className="ml-auto w-32" aria-label={t("usageLog.site.range")}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{([1, 7, 30] as const).map((n) => (
								<SelectItem key={n} value={String(n)}>
									{t(`usageLog.site.days${n}`)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Button variant="outline" size="sm" disabled={disabled} onClick={() => change({})}>
						<RefreshCw className="size-4" />
						{t("usageLog.site.refresh")}
					</Button>
				</div>
				<form
					className="flex flex-wrap gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						if (disabled) return;
						const form = new FormData(event.currentTarget);
						change({
							model: String(form.get("model") ?? ""),
							group: String(form.get("group") ?? ""),
							requestId: String(form.get("requestId") ?? ""),
						});
					}}
				>
					{(["model", "group", "requestId"] as const).map((field) => (
						<Input
							key={field}
							name={field}
							maxLength={field === "model" ? 200 : field === "group" ? 128 : 64}
							className="min-w-36 flex-1"
							aria-label={t(`usageLog.site.${field}`)}
							placeholder={t(`usageLog.site.${field}`)}
						/>
					))}
					<Button disabled={disabled} type="submit">
						{t("usageLog.site.search")}
					</Button>
					<Button
						disabled={disabled}
						type="reset"
						variant="ghost"
						onClick={() => change({ model: "", group: "", requestId: "" })}
					>
						{t("usageLog.filters.resetFilters")}
					</Button>
				</form>
			</div>
			{!page && (
				<p role="status" className="px-4 pb-5 text-sm text-muted-foreground">
					{busy || !result
						? t("usageLog.refreshing")
						: retryAt
							? t("usageLog.site.limited", { time: new Date(retryAt).toLocaleTimeString() })
							: result.status === "limited"
								? t("accountCenter.retry")
								: result.status === "ready"
									? null
									: t(`usageLog.site.${result.status}`)}
				</p>
			)}
			{page && (
				<>
					<div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-y border-border/60 bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
						<span>{t("usageLog.site.count", { count: page.total })}</span>
						<span className="ml-auto">{t("usageLog.site.asOf", { time: new Date(query.until).toLocaleString() })}</span>
						{page.rows.length > 0 && query.type !== 5 && (
							<div className="flex w-full flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums">
								<span className="font-medium text-foreground">{t("usageLog.site.pageSubtotal")}</span>
								{query.type === 2 && (
									<span>
										{t("usageLog.site.tokens", {
											input: pageSum(page.rows, "input")?.toLocaleString() ?? "—",
											output: pageSum(page.rows, "output")?.toLocaleString() ?? "—",
										})}
									</span>
								)}
								<SiteAmount quota={pageSum(page.rows, "quota")} type={query.type} billing={page.billing} />
								{!formatAmount(0, page.billing) && <span>{t("usageLog.site.noConversion")}</span>}
							</div>
						)}
					</div>
					{page.rows.length === 0 && (
						<p className="p-6 text-center text-sm text-muted-foreground">{t("usageLog.table.noRecords")}</p>
					)}
					{page.rows.map((row, index) => (
						<div
							key={`${row.time}-${row.requestId}-${index}`}
							className="grid min-w-0 items-center gap-2 border-b border-border/40 px-4 py-3 text-xs tabular-nums @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] @3xl:gap-4"
						>
							<div className="min-w-0 space-y-1">
								<div className="break-all text-sm font-medium">
									{row.model || "—"} <span className="ml-2 text-xs font-normal text-muted-foreground">{row.group}</span>
								</div>
								<div className="text-muted-foreground">
									{new Date(row.time).toLocaleString()} {row.duration != null ? ` · ${row.duration}s` : ""}
								</div>
							</div>
							<div className="flex flex-wrap items-center gap-3 text-muted-foreground">
								{row.stream != null && <span>{t(row.stream ? "usageLog.site.stream" : "usageLog.site.standard")}</span>}
								{query.type === 2 && (
									<span>
										{t("usageLog.site.tokens", {
											input: row.input?.toLocaleString() ?? "—",
											output: row.output?.toLocaleString() ?? "—",
										})}
									</span>
								)}
							</div>
							{query.type !== 5 && <SiteAmount quota={row.quota} type={query.type} billing={page.billing} />}
							{row.requestId && (
								<div className="select-text break-all font-mono text-[11px] text-muted-foreground @3xl:col-span-3">
									{t("usageLog.site.requestId")} · {row.requestId}
								</div>
							)}
						</div>
					))}
					<div className="flex items-center justify-end gap-3 p-3 text-xs">
						<Button
							variant="outline"
							size="sm"
							aria-label={t("usageLog.site.prev")}
							disabled={disabled || query.page <= 1}
							onClick={() => change({ page: query.page - 1, until: query.until })}
						>
							<ChevronLeft className="size-4" />
						</Button>
						{t("usageLog.table.pagination", { page: query.page, total: pages })}
						<Button
							variant="outline"
							size="sm"
							aria-label={t("usageLog.site.next")}
							disabled={disabled || query.page >= pages}
							onClick={() => change({ page: query.page + 1, until: query.until })}
						>
							<ChevronRight className="size-4" />
						</Button>
					</div>
				</>
			)}
		</section>
	);
}
