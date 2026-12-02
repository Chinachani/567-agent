import type { AgentHistoryMessage, AgentSessionHistory } from "@567agent/agent-bridge";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { UsageDetails } from "./UsageDetails";

function HistoryMessage({ message }: { message: AgentHistoryMessage }) {
	const { t, i18n } = useTranslation("project");
	const role = t(`bridge.historyRole.${message.role}`);
	const auxiliary = message.role === "thinking" || message.role === "tool";
	const model = [message.modelProvider, message.model].filter(Boolean).join("/");
	const date = message.at === undefined ? undefined : new Date(message.at);
	const at = date && Number.isFinite(date.getTime()) ? date : undefined;
	const hasUsage =
		message.usage !== undefined || message.estimatedCostUsd !== undefined || message.offlineEstimateUsd !== undefined;
	const content = <p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-relaxed">{message.text}</p>;
	const metadata = (
		<>
			{at || model ? (
				<div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 break-all text-xs text-muted-foreground">
					{at && <time dateTime={at.toISOString()}>{at.toLocaleString(i18n.resolvedLanguage)}</time>}
					{model && <span>{model}</span>}
				</div>
			) : null}
			{hasUsage && <UsageDetails usage={message.usage} estimatedCostUsd={message.estimatedCostUsd} offlineEstimateUsd={message.offlineEstimateUsd} />}
		</>
	);
	const disclosure =
		"cursor-pointer rounded-sm text-xs font-medium text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring";
	return auxiliary ? (
		<details className="rounded-md border border-border bg-background px-3 py-2 open:space-y-2">
			<summary className={disclosure}>{role}</summary>
			{content}
			{metadata}
		</details>
	) : (
		<div>
			<p className="mb-1 text-xs font-medium text-muted-foreground">{role}</p>
			{content}
			{(at || model || hasUsage) && (
				<details className="mt-2">
					<summary className={disclosure}>{t("bridge.messageDetails")}</summary>
					{metadata}
				</details>
			)}
		</div>
	);
}

export function SessionHistory({ history }: { history: AgentSessionHistory }) {
	const { t } = useTranslation("project");
	const [includeSubagents, setIncludeSubagents] = useState(false);
	const { own, withSubagents } = history.usageSummary ?? {};
	const usageSummary = (includeSubagents && withSubagents) || own;
	const model = [history.modelProvider, history.model].filter(Boolean).join("/");
	const turns: AgentHistoryMessage[][] = [];
	for (const message of history.messages) {
		const turn = turns.at(-1);
		if (!turn || (message.role === "user" && turn.at(-1)?.role !== "user")) turns.push([message]);
		else turn.push(message);
	}
	return (
		<div
			role="region"
			aria-label={t("bridge.history")}
			tabIndex={0}
			className="max-h-[min(55vh,38rem)] min-w-0 space-y-3 overflow-y-auto overscroll-contain rounded-lg border border-border bg-background p-3 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
		>
			<div className="flex flex-wrap items-center justify-between gap-2 [overflow-wrap:anywhere] text-xs text-muted-foreground">
				<span>{model || t("bridge.modelUnknown")}</span>
				{history.truncated && <span>{t("bridge.historyTruncated")}</span>}
			</div>
			{usageSummary && (
				<details className="rounded-lg border border-border bg-card px-3 py-2 text-xs">
					<summary className="cursor-pointer font-medium text-foreground">{t("bridge.usage.sessionTitle")}</summary>
					{withSubagents && (
						<label className="mt-2 flex items-center gap-2">
							<input type="checkbox" checked={includeSubagents} onChange={(event) => setIncludeSubagents(event.target.checked)} />
							{t("bridge.usage.includeSubagents", { count: withSubagents.subagents })}
						</label>
					)}
					<p className="mt-2 text-muted-foreground">
						{t(usageSummary.complete ? "bridge.usage.coverageFull" : "bridge.usage.coveragePartial", { count: usageSummary.turnsWithUsage })}
					</p>
					{usageSummary.usage && <UsageDetails usage={usageSummary.usage} />}
					<p className="mt-2 text-muted-foreground">{t("bridge.usage.codexCostUnavailable")}</p>
				</details>
			)}
			{turns.length > 0 ? (
				<ol className="space-y-3">
					{turns.map((turn, index) => (
						<li key={index} className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3">
							{turn.map((message, position) => (
								<HistoryMessage key={position} message={message} />
							))}
						</li>
					))}
				</ol>
			) : (
				<p className="text-sm text-muted-foreground">{t("bridge.historyEmpty")}</p>
			)}
		</div>
	);
}
