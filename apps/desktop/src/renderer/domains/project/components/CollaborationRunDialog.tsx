import { Button } from "@shared/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@shared/components/ui/dialog";
import { useRef, useState } from "react";
import type { useProjectCollaborationModel } from "../hooks/useProjectCollaborationModel";

type Model = ReturnType<typeof useProjectCollaborationModel>;
type Decision = { action: "stop" | "stopRun" | "finish" | "skip" | "continue"; taskId: string };

export function CollaborationRunDialog({ model }: { model: Model }) {
	const [decision, setDecision] = useState<Decision | null>(null);
	const opener = useRef<HTMLElement | null>(null);
	const title = useRef<HTMLHeadingElement>(null);
	const run = model.selectedRun;
	if (!run) return null;
	const disabled = model.saving || model.loading || model.dirty || run.stopping;
	const labels = {
		stop: model.runLabels.stop,
		stopRun: model.runLabels.stopRun,
		skip: model.runLabels.skip,
		finish: model.runLabels.finish,
		continue: model.labels.continueTask,
	};
	const questions = {
		stop: model.labels.stopTaskConfirmMessage,
		stopRun: model.runLabels.stopRunConfirm,
		skip: model.runLabels.skipConfirm,
		finish: model.runLabels.finishConfirm,
		continue: model.runLabels.continueConfirm,
	};
	const command = (action: Decision["action"], taskId: string) => {
		if (decision?.action === action && decision.taskId === taskId) {
			return (
				<div className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-muted p-2">
					<p className="w-full text-[12px] text-foreground" role="status">
						{questions[action]}
					</p>
					<Button size="sm" variant="outline" onClick={() => setDecision(null)}>
						{model.labels.cancel}
					</Button>
					<Button
						size="sm"
						variant={action === "continue" ? "primary" : "destructive"}
						disabled={disabled}
						onClick={() => {
							setDecision(null);
							void model.runAction(action === "stopRun" ? "stop" : action, taskId);
						}}
					>
						{labels[action]}
					</Button>
				</div>
			);
		}
		return (
			<Button
				size="sm"
				variant={action === "stop" ? "destructive" : "outline"}
				disabled={disabled}
				onClick={() => setDecision({ action, taskId })}
			>
				{labels[action]}
			</Button>
		);
	};
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) model.closeRun();
			}}
		>
			<DialogContent
				className="flex max-h-[80dvh] min-w-0 max-w-[min(36rem,calc(100%-2rem))] flex-col overflow-hidden"
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
					title.current?.focus();
				}}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					opener.current?.focus();
				}}
			>
				<DialogHeader>
					<DialogTitle ref={title} tabIndex={-1} className="pr-6 outline-none">
						{model.runLabels.title}
					</DialogTitle>
					<DialogDescription aria-live="polite">
						{model.controlAction === "stop" || model.controlAction === "finish"
							? model.runLabels.stopping
							: run.summary.statusLabel}
					</DialogDescription>
				</DialogHeader>
				{model.error && (
					<p role="alert" className="text-[12px] text-destructive">
						{model.error}
					</p>
				)}
				{model.dirty && <p className="text-[12px] text-muted-foreground">{model.labels.unsaved}</p>}
				<ol className="min-h-0 min-w-0 divide-y divide-border/50 overflow-y-auto rounded-xl border border-border/50 bg-card/40">
					{run.steps.map((step) => (
						<li key={step.id} className="flex min-w-0 flex-col gap-2 px-3.5 py-3">
							<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
								<span className="min-w-0 break-words font-medium text-foreground">{step.kindLabel}</span>
								<span>{step.statusLabel}</span>
								<time className="ml-auto">{step.updatedLabel}</time>
							</div>
							<p className="select-text whitespace-pre-wrap break-words text-[13px] text-foreground">
								{step.objective}
							</p>
							{step.result && (
								<p className="select-text whitespace-pre-wrap break-words text-[12px] text-foreground">
									{step.result}
								</p>
							)}
							{step.error && (
								<p className="select-text whitespace-pre-wrap break-words text-[12px] text-destructive">
									{step.error}
								</p>
							)}
							<div className="flex flex-wrap items-center gap-1.5">
								<Button
									variant="ghost"
									size="sm"
									className="min-w-0 max-w-full"
									onClick={() => model.onOpenSession(step.sourceSessionId)}
								>
									<span className="truncate">
										{model.labels.taskSource} {step.sourceName}
									</span>
								</Button>
								<Button
									variant="ghost"
									size="sm"
									className="min-w-0 max-w-full"
									onClick={() => model.onOpenSession(step.targetSessionId)}
								>
									<span className="truncate">
										{model.labels.taskTarget} {step.targetName}
									</span>
								</Button>
								{step.status === "queued" && !step.started && command("skip", step.id)}
								{["queued", "running", "waiting"].includes(step.status) && command("stop", step.id)}
								{!run.finished &&
									step.endReason !== "skip" &&
									["failed", "cancelled", "attention", "interrupted"].includes(step.status) &&
									command("continue", step.id)}
							</div>
						</li>
					))}
				</ol>
				{(run.canStopRun || run.canFinish) && (
					<div className="flex flex-wrap justify-end gap-2">
						{run.canStopRun && command("stopRun", run.summary.id)}
						{run.canFinish && command("finish", run.steps[0].id)}
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
