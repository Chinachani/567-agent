import type { AgentHistoryMessage, AgentSessionHistory } from "@567agent/agent-bridge";
import type { DesktopAgentScope } from "@/shared/agent-bridge-ipc";
import { RendererMarkdownContent } from "@shared/components/RendererMarkdownContent";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { groupHistoryMessages, type HistoryWorkStatus } from "./chat-messages";
import { modelLabel } from "./ExternalModelPicker";
import { UsageDetails } from "./UsageDetails";

export function HistoryMessage({ message, chat, streaming, inlineAuxiliary = false }: {
	message: AgentHistoryMessage;
	chat?: DesktopAgentScope;
	streaming?: boolean;
	inlineAuxiliary?: boolean;
}) {
	const { t, i18n } = useTranslation("project");
	const role = t(`bridge.historyRole.${message.role}`);
	const auxiliary = message.role === "thinking" || message.role === "tool";
	const model = modelLabel(message.model, message.modelProvider);
	const date = message.at === undefined ? undefined : new Date(message.at);
	const at = date && Number.isFinite(date.getTime()) ? date : undefined;
	const hasUsage =
		message.usage !== undefined || message.estimatedCostUsd !== undefined || message.offlineEstimateUsd !== undefined;
	const tool = message.role === "tool";
	const rawName = tool ? message.toolName ?? message.text.split("\n", 1)[0]?.slice(0, 100) : undefined;
	const name = rawName === "generic" ? t("bridge.unknownTool") : rawName;
	const toolBody = rawName && message.text.startsWith(`${rawName}\n`) ? message.text.slice(rawName.length + 1) : message.text;
	const content = chat && (message.role === "assistant" || message.role === "thinking") ? (
		<RendererMarkdownContent cwd={chat.project} text={message.text} isStreamingTail={streaming} />
	) : tool ? <pre className="whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[12px] leading-relaxed">{toolBody}</pre> : <p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-relaxed">{message.text}</p>;
	const metadata = (
		<>
			{at || model ? (
				<div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 break-all text-xs text-muted-foreground">
					{at && <time dateTime={at.toISOString()}>{at.toLocaleString(i18n.resolvedLanguage)}</time>}
					{model && (!chat || auxiliary) && <span>{model}</span>}
				</div>
			) : null}
			{hasUsage && <UsageDetails client={chat?.client} usage={message.usage} estimatedCostUsd={message.estimatedCostUsd} offlineEstimateUsd={message.offlineEstimateUsd} />}
		</>
	);
	const disclosure =
		"cursor-pointer rounded-sm text-xs font-medium text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring";
	const auxiliaryHeader = (
		<div className={`${disclosure} flex min-w-0 items-center gap-2 py-1`}>
			<span aria-hidden="true" className="icon-[solar--alt-arrow-right-linear] size-3.5 shrink-0" />
			<span className="shrink-0">{role}</span>
			{name && <span className="truncate font-mono text-foreground">{name}</span>}
			{message.toolStatus && <span className={message.toolStatus === "failed" ? "text-destructive" : "shrink-0"}>{t(`bridge.toolStatus.${message.toolStatus}`)}</span>}
		</div>
	);
	if (auxiliary && inlineAuxiliary) {
		return (
			<div className="min-w-0 space-y-2">
				{auxiliaryHeader}
				<div className="ml-1.5 max-h-72 overflow-y-auto overscroll-contain border-l border-border pl-4">{content}</div>
				{metadata}
			</div>
		);
	}
	return auxiliary ? (
		<details className="group min-w-0 open:space-y-2">
			<summary className={`${disclosure} flex min-w-0 list-none items-center gap-2 py-1 hover:text-foreground`}>
				<span aria-hidden="true" className="icon-[solar--alt-arrow-right-linear] size-3.5 shrink-0 group-open:rotate-90" />
				<span className="shrink-0">{role}</span>
				{name && <span className="truncate font-mono text-foreground">{name}</span>}
				{message.toolStatus && <span className={message.toolStatus === "failed" ? "text-destructive" : "shrink-0"}>{t(`bridge.toolStatus.${message.toolStatus}`)}</span>}
			</summary>
			<div className="ml-1.5 max-h-72 overflow-y-auto overscroll-contain border-l border-border pl-4">{content}</div>
			{metadata}
		</details>
	) : (
		<div className={chat && message.role === "user" ? "ml-auto w-fit max-w-[85%] rounded-2xl bg-muted px-4 py-2.5" : undefined}>
			<p className={chat ? "sr-only" : "mb-1 text-xs font-medium text-muted-foreground"}>{role}</p>
			{content}
			{chat && model && <p className="mt-1 break-all text-[12px] text-muted-foreground">{model}</p>}
			{(at || (!chat && model) || hasUsage) && (
				<details className="mt-2">
					<summary className={disclosure}>{t("bridge.messageDetails")}</summary>
					{metadata}
				</details>
			)}
		</div>
	);
}

function WorkProcessGroup({
	messages,
	status,
	chat,
	streaming,
}: {
	messages: readonly AgentHistoryMessage[];
	status: HistoryWorkStatus;
	chat?: DesktopAgentScope;
	streaming?: boolean;
}) {
	const { t } = useTranslation("project");
	const details = useRef<HTMLDetailsElement>(null);
	const openByDefault = streaming || status !== "completed";
	useEffect(() => {
		if (openByDefault) details.current?.setAttribute("open", "");
	}, [openByDefault]);
	const tools = messages.filter((message) => message.role === "tool").length;
	const thinking = messages.filter((message) => message.role === "thinking").length;
	const statusKey = status === "running" ? "running" : status;
	return (
		<details ref={details} className="rounded-lg border border-border/70 bg-muted/10 px-3 py-2">
			<summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring">
				<span aria-hidden="true" className="icon-[solar--alt-arrow-right-linear] size-3.5 shrink-0 open:rotate-90" />
				<span>{t("bridge.workProcessSummary", { tools, thinking })}</span>
				<span className={status === "failed" ? "text-destructive" : "text-muted-foreground"}>{t(`bridge.status.${statusKey}`)}</span>
			</summary>
			<div className="mt-2 space-y-3 border-t border-border/60 pt-2">
				{messages.map((message, index) => (
					<HistoryMessage
						key={`${message.callId ?? message.role}:${index}`}
						message={message}
						chat={chat}
						streaming={streaming && index === messages.length - 1}
						inlineAuxiliary
					/>
				))}
			</div>
		</details>
	);
}

export function SessionHistory({ history }: { history: AgentSessionHistory }) {
	const { t } = useTranslation("project");
	const [includeSubagents, setIncludeSubagents] = useState(false);
	const { own, withSubagents } = history.usageSummary ?? {};
	const usageSummary = (includeSubagents && withSubagents) || own;
	const model = modelLabel(history.model, history.modelProvider);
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
							{groupHistoryMessages(turn).map((block, position) =>
								block.kind === "work" ? (
									<WorkProcessGroup key={`work:${position}`} messages={block.messages} status={block.status} />
								) : (
									<HistoryMessage key={`message:${position}`} message={block.message} />
								),
							)}
						</li>
					))}
				</ol>
			) : (
				<p className="text-sm text-muted-foreground">{t("bridge.historyEmpty")}</p>
			)}
		</div>
	);
}
