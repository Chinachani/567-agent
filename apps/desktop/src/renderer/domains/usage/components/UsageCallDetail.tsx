import { Button } from "@shared/components/ui/button";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LocalUsageCallDetail, LocalUsageCallText, LocalUsageRow } from "@/shared/local-usage-log";
import { formatCallCacheHitRate, getCacheHitParts } from "../usage-cache-rate";

type ContentState =
	| { status: "loading" | "failed" }
	| { status: "ready"; detail: LocalUsageCallDetail | null };

function CallText({ title, content }: { title: string; content: LocalUsageCallText }) {
	const { t } = useTranslation("settings");
	return (
		<div className="min-w-0 space-y-1.5">
			<h4 className="text-xs font-medium text-foreground">{title}</h4>
			<p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-relaxed">{content.text}</p>
			{content.truncated && <p className="text-xs text-muted-foreground">{t("usageLog.detail.truncated")}</p>}
		</div>
	);
}

export function UsageCallDetail({
	record,
	loadDetail,
}: {
	record: LocalUsageRow;
	loadDetail: (id: string) => Promise<LocalUsageCallDetail | null>;
}) {
	const { t } = useTranslation("settings");
	const [attempt, setAttempt] = useState(0);
	const [state, setState] = useState<ContentState>({ status: "loading" });
	const id = record.id;
	useEffect(() => {
		let current = true;
		void waitForCommittedPaint().then(async () => {
			if (!current) return;
			try {
				const detail = await loadDetail(id);
				if (current) setState({ status: "ready", detail });
			} catch {
				if (current) setState({ status: "failed" });
			}
		});
		return () => {
			current = false;
		};
	}, [attempt, id, loadDetail]);

	const number = (value?: number) => value?.toLocaleString() ?? "—";
	const fields = [
		[t("usageLog.table.colModel"), record.model || "—"],
		[t("usageLog.table.colProvider"), record.provider || "—"],
		[t("usageLog.table.colGroup"), record.group || "—"],
		[t("usageLog.table.colTotal"), number(record.total)],
		[t("usageLog.table.colInput"), number(record.input)],
		[t("usageLog.table.colOutput"), number(record.output)],
		[t("usageLog.table.colCacheRead"), number(record.cacheRead)],
		[t("usageLog.table.colCacheWrite"), number(record.cacheWrite)],
		[t("usageLog.table.colCacheHitRate"), formatCallCacheHitRate(getCacheHitParts(record))],
		[t("usageLog.table.colDuration"), record.durationMs == null ? "—" : `${(record.durationMs / 1000).toFixed(2)}s`],
		[t("usageLog.table.colFirstText"), record.firstTextMs == null ? "—" : `${Math.round(record.firstTextMs)}ms`],
	];
	const detail = state.status === "ready" ? state.detail : undefined;
	return (
		<div className="space-y-3 p-3 @sm:p-4">
			<dl className="grid grid-cols-2 gap-3 text-xs @sm:grid-cols-3 @lg:grid-cols-5">
				{fields.map(([label, value]) => (
					<div key={label} className="min-w-0 [overflow-wrap:anywhere]">
						<dt className="text-muted-foreground">{label}</dt>
						<dd className="mt-0.5 tabular-nums">{value}</dd>
					</div>
				))}
			</dl>
			<div className="min-w-0 space-y-3 border-t border-border/60 pt-3">
				{state.status === "loading" && (
					<p role="status" className="text-xs text-muted-foreground">{t("usageLog.detail.loading")}</p>
				)}
				{state.status === "failed" && (
					<div className="flex flex-wrap items-center gap-2">
						<p role="alert" className="text-xs text-destructive">{t("usageLog.detail.failed")}</p>
						<Button
							variant="outline"
							size="sm"
							onClick={() => {
								setState({ status: "loading" });
								setAttempt((value) => value + 1);
							}}
						>
							{t("usageLog.detail.retry")}
						</Button>
					</div>
				)}
				{state.status === "ready" && !detail?.userMessage && !detail?.reply && !detail?.error && (
					<p className="text-xs text-muted-foreground">{t("usageLog.detail.unavailable")}</p>
				)}
				{detail?.userMessage && <CallText title={t("usageLog.detail.userMessage")} content={detail.userMessage} />}
				{detail?.reply && <CallText title={t("usageLog.detail.reply")} content={detail.reply} />}
				{detail?.error && <CallText title={t("usageLog.detail.error")} content={{ text: detail.error, truncated: false }} />}
			</div>
		</div>
	);
}
