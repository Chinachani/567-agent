import type { AgentModelCatalog } from "@567agent/agent-bridge";
import { Button } from "@shared/components/ui/button";
import { Input } from "@shared/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@shared/components/ui/popover";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DesktopAgentScope, DesktopAgentSession } from "@/shared/agent-bridge-ipc";

export function modelLabel(model?: string, provider?: string) {
	return model && provider && !model.startsWith(`${provider}/`) ? `${provider}/${model}` : model;
}

export function ExternalModelPicker({ scope, session, current, value, onChange, busy }: {
	scope: DesktopAgentScope;
	session: DesktopAgentSession;
	current?: string;
	value?: string;
	onChange: (id?: string) => void;
	busy: boolean;
}) {
	const { t } = useTranslation("project");
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [catalog, setCatalog] = useState<AgentModelCatalog>();
	const [failure, setFailure] = useState<"modelLoadFailed" | "modelLoadTimeout">();
	const [revision, setRevision] = useState(0);
	const available = !session.readOnly && !session.historyOnly && session.sendable !== false &&
		(scope.client === "codex" || scope.client === "opencode" || scope.client === "antigravity");
	const { selectionId } = session;
	useEffect(() => {
		if (!open || busy || !available) return;
		let live = true;
		setFailure(undefined);
		setCatalog(undefined);
		void waitForCommittedPaint().then(async () => {
			if (!live) return;
			try {
				const result = await window.agent567.agentBridge.models(scope, selectionId);
				if (live) setCatalog(result);
			} catch (error) {
				if (live) setFailure(/timeout|timed out/i.test(String(error)) ? "modelLoadTimeout" : "modelLoadFailed");
			}
		});
		return () => { live = false; };
	}, [open, busy, available, scope, selectionId, revision]);
	if (!available) return <span className="block truncate">{current || t("bridge.modelUnknown")}</span>;
	const options = catalog?.options ?? [];
	const filter = query.trim().toLowerCase();
	const visible = options.filter(({id, label}) => `${id} ${label}`.toLowerCase().includes(filter));
	const selected = value ?? catalog?.current ?? current;
	const pendingSelection = value !== undefined && value !== current;
	function choose(id?: string) {
		onChange(id);
		setOpen(false);
	}
	return (
		<Popover open={open && !busy} onOpenChange={(show) => {setOpen(show); setQuery("");}}>
			<PopoverTrigger asChild>
				<Button type="button" size="sm" variant="ghost" className="max-w-full" disabled={busy} aria-label={t("bridge.switchModel")}>
					<span className="truncate">{pendingSelection ? t("bridge.nextModel", { model: value }) : value ?? current ?? catalog?.current ?? t("bridge.switchModel")}</span>
					<span aria-hidden="true" className="icon-[solar--alt-arrow-down-linear] size-3.5 shrink-0" />
				</Button>
			</PopoverTrigger>
			<PopoverContent align="start" className="w-80 max-w-[90vw] space-y-2 p-3 text-[13px]" aria-label={t("bridge.switchModel")}>
				<p className="text-muted-foreground">{t("bridge.switchModelHelp")}</p>
				{value && <Button size="sm" variant="ghost" onClick={() => choose()}>{t("bridge.followModel")}</Button>}
				{failure ? <div role="alert">{t(`bridge.${failure}`)} <Button size="sm" variant="outline" onClick={() => setRevision((n) => n + 1)}>{t("bridge.retry")}</Button></div>
					: !catalog ? <p role="status">{t("bridge.loadingModels")}</p>
					: !options.length ? <p role="status">{t("bridge.modelsUnavailable")}</p>
					: <>
						{options.length > 8 && <Input type="search" value={query} aria-label={t("bridge.findModel")} placeholder={t("bridge.findModel")} onChange={(event) => setQuery(event.target.value)} />}
						<div className="max-h-[min(45vh,22rem)] overflow-y-auto overscroll-contain">
							{!visible.length && <p role="status">{t("bridge.noModelMatch")}</p>}
							{visible.map(({ id, label }) => (
								<Button type="button" variant="ghost" key={id} aria-pressed={id === selected} onClick={() => choose(id)}
									className="h-auto w-full justify-start gap-2 px-2 py-2 text-left aria-pressed:bg-muted">
									<span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{label}
										{label !== id && <span className="block text-[12px] font-normal text-muted-foreground">{id}</span>}
									</span>
									{id === selected && <span aria-hidden="true" className="icon-[solar--check-circle-linear] ml-auto size-4 shrink-0" />}
								</Button>
							))}
						</div>
					</>}
			</PopoverContent>
		</Popover>
	);
}
