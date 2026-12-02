import { Button } from "@shared/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@shared/components/ui/dialog";
import { useShortcutScope } from "@shared/shortcuts";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DesktopAgentApproval } from "@/shared/agent-bridge-ipc";
import { useExternalAgentApprovals } from "./useExternalAgentApprovals";

export function ExternalAgentApprovalOverlay() {
	const { approval, syncing, respond } = useExternalAgentApprovals();
	return approval ? <ApprovalDialog approval={approval} syncing={syncing} onRespond={respond} /> : null;
}

function ApprovalDialog({
	approval,
	syncing,
	onRespond,
}: {
	approval: DesktopAgentApproval;
	syncing: boolean;
	onRespond: (approvalId: string, approved: boolean) => Promise<void>;
}) {
	const { t } = useTranslation("project");
	const operationHeadingId = useId();
	const titleRef = useRef<HTMLHeadingElement>(null);
	const previousFocus = useRef<HTMLElement | null>(null);
	const previousApprovalId = useRef(approval.approvalId);
	const [response, setResponse] = useState<{ approvalId: string; status: "pending" | "failed" }>();
	const responseStatus = response?.approvalId === approval.approvalId ? response.status : undefined;
	const disabled = syncing || responseStatus === "pending";

	useShortcutScope({ id: "external-agent-approval", kind: "modal", exclusive: true, bindings: [] });

	useLayoutEffect(() => {
		if (previousApprovalId.current === approval.approvalId) return;
		previousApprovalId.current = approval.approvalId;
		titleRef.current?.focus();
	}, [approval.approvalId]);

	async function respond(approved: boolean) {
		if (disabled) return;
		const approvalId = approval.approvalId;
		setResponse({ approvalId, status: "pending" });
		try {
			await onRespond(approvalId, approved);
			setResponse((current) => (current?.approvalId === approvalId ? undefined : current));
		} catch {
			setResponse((current) => (current?.approvalId === approvalId ? { approvalId, status: "failed" } : current));
		}
	}

	const target = [
		[t("bridge.client"), t(`bridge.approval.clients.${approval.scope.client}`)],
		[
			t("bridge.host"),
			approval.scope.hostId === null
				? t("bridge.local")
				: t("bridge.approval.ssh", { host: approval.hostLabel?.trim() || approval.scope.hostId }),
		],
		[t("bridge.project"), approval.scope.project],
		[t("bridge.approval.session"), approval.sessionTitle || t("bridge.approval.unknownSession")],
	];

	return (
		<Dialog open>
			<DialogContent
				className="max-h-[calc(100dvh-2rem)] max-w-[min(36rem,calc(100%-2rem))] grid-rows-[auto_minmax(0,1fr)_auto]"
				showCloseButton={false}
				onEscapeKeyDown={(event) => event.preventDefault()}
				onInteractOutside={(event) => event.preventDefault()}
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
					titleRef.current?.focus();
				}}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
				}}
			>
				<DialogHeader>
					<DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">
						{t("bridge.approval.title")}
					</DialogTitle>
					<DialogDescription>{t("bridge.approval.description")}</DialogDescription>
					{responseStatus === "failed" ? (
						<p role="alert" className="text-[12px] text-destructive">
							{t("bridge.approval.respondFailed")}
						</p>
					) : null}
				</DialogHeader>
				<section
					key={`details:${approval.approvalId}`}
					aria-labelledby={operationHeadingId}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: Users need keyboard scrolling to review long operation details.
					tabIndex={0}
					className="min-w-0 space-y-4 overflow-y-auto overscroll-contain focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
				>
					<dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
						{target.map(([label, value]) => (
							<div key={label} className="col-span-2 grid grid-cols-subgrid">
								<dt className="text-muted-foreground">{label}</dt>
								<dd className="[overflow-wrap:anywhere]">{value}</dd>
							</div>
						))}
					</dl>
					<div className="space-y-1.5">
						<p className="text-[12px] text-muted-foreground">{t(`bridge.approval.kinds.${approval.kind}`)}</p>
						<h3 id={operationHeadingId} className="text-[14px] font-medium [overflow-wrap:anywhere]">
							{approval.title}
						</h3>
						<pre className="whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-[12px] [overflow-wrap:anywhere]">
							{approval.details}
						</pre>
					</div>
				</section>
				<DialogFooter key={approval.approvalId} className="flex-col sm:flex-row" aria-busy={disabled}>
					<Button type="button" variant="outline" disabled={disabled} onClick={() => void respond(false)}>
						{t("bridge.approval.deny")}
					</Button>
					<Button type="button" variant="outline" disabled={disabled} onClick={() => void respond(true)}>
						{t("bridge.approval.allowOnce")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
