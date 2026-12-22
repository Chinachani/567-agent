import type { AgentModelCatalog } from "@567agent/agent-bridge";
import { Button } from "@shared/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@shared/components/ui/popover";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DesktopAgentScope, DesktopAgentSession } from "@/shared/agent-bridge-ipc";

export function ExternalReasoningPicker({ scope, session, model, value, onChange, busy }: {
	scope: DesktopAgentScope;
	session: DesktopAgentSession;
	model?: string;
	value?: string;
	onChange: (effort?: string) => void;
	busy: boolean;
}) {
	const { t } = useTranslation("project");
	const [open, setOpen] = useState(false);
	const [catalog, setCatalog] = useState<AgentModelCatalog>();
	const [failure, setFailure] = useState<"modelLoadFailed" | "modelLoadTimeout">();
	const [revision, setRevision] = useState(0);
	const available = !session.readOnly && !session.historyOnly && session.sendable !== false &&
		["codex", "opencode", "antigravity"].includes(scope.client);
	useEffect(() => {
		if (!open || busy || !available) return;
		let live = true;
		setCatalog(undefined);
		setFailure(undefined);
		void window.agent567.agentBridge.models(scope, session.selectionId).then(
			(result) => { if (live) setCatalog(result); },
			(error) => { if (live) setFailure(/timeout|timed out/i.test(String(error)) ? "modelLoadTimeout" : "modelLoadFailed"); },
		);
		return () => { live = false; };
	}, [open, busy, available, scope, session.selectionId, revision]);
	if (!available) return null;
	const reasoning = catalog?.options.find((option) => option.id === (model ?? catalog.current))?.reasoning ?? catalog?.reasoning;
	function choose(effort?: string) {
		onChange(effort);
		setOpen(false);
	}
	return (
		<Popover open={open && !busy} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={t("bridge.reasoningTitle")}>
					{value ?? t("bridge.reasoningTitle")}
				</Button>
			</PopoverTrigger>
			<PopoverContent align="start" className="w-72 max-w-[90vw] space-y-2 p-3 text-[13px]">
				<p className="text-muted-foreground">{t("bridge.reasoningHelp")}</p>
				<Button type="button" variant="ghost" size="sm" aria-pressed={!value} onClick={() => choose()}>{t("bridge.reasoningAuto")}</Button>
				{failure ? <div role="alert">{t(`bridge.${failure}`)}<Button size="sm" variant="outline" onClick={() => setRevision((n) => n + 1)}>{t("bridge.retry")}</Button></div>
					: !catalog ? <p role="status">{t("bridge.loadingModels")}</p>
					: !reasoning?.options.length ? <p role="status">{t("bridge.reasoningUnavailable")}</p>
					: <div className="max-h-64 overflow-y-auto">
						{reasoning.options.map((option) => <Button key={option.id} type="button" variant="ghost" className="w-full justify-start"
							aria-pressed={value === option.id} onClick={() => choose(option.id)}>{option.label}</Button>)}
					</div>}
			</PopoverContent>
		</Popover>
	);
}
