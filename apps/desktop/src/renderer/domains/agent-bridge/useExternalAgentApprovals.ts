import { useEffect, useRef, useState } from "react";
import type { DesktopAgentApproval } from "@/shared/agent-bridge-ipc";

function earliestPending(approvals: readonly DesktopAgentApproval[], now: number): DesktopAgentApproval | undefined {
	let earliest: DesktopAgentApproval | undefined;
	for (const approval of approvals) {
		if (!Number.isFinite(approval.expiresAt) || approval.expiresAt <= now) continue;
		if (!earliest || approval.expiresAt < earliest.expiresAt) earliest = approval;
	}
	return earliest;
}

interface ApprovalSnapshot {
	approvals: readonly DesktopAgentApproval[];
	syncing: boolean;
}

const EMPTY: ApprovalSnapshot = { approvals: [], syncing: false };

export function useExternalAgentApprovals() {
	const [snapshot, setSnapshot] = useState(EMPTY);
	const respondRef = useRef<(approvalId: string, approved: boolean) => Promise<void>>(undefined);

	useEffect(() => {
		const api = window.agent567?.agentBridge;
		if (!api?.listApprovals || !api.onApprovalsChanged || !api.respondToApproval) return;

		let disposed = false;
		let revision = 0;
		let actionable: readonly DesktopAgentApproval[] = [];
		const responding = new Set<string>();
		const answered = new Map<string, number>();

		const refresh = async () => {
			const requestRevision = ++revision;
			// Invalidate actions immediately, even before React commits the disabled buttons.
			actionable = [];
			setSnapshot((current) => (current.syncing ? current : { ...current, syncing: true }));
			try {
				const approvals = await api.listApprovals();
				if (disposed || requestRevision !== revision) return;
				const now = Date.now();
				for (const [id, expiresAt] of answered) {
					if (expiresAt <= now) answered.delete(id);
				}
				actionable = approvals.filter((approval) => !answered.has(approval.approvalId));
				setSnapshot({ approvals: actionable, syncing: false });
			} catch {
				if (!disposed && requestRevision === revision) setSnapshot(EMPTY);
			}
		};

		respondRef.current = async (approvalId, approved) => {
			const approval = earliestPending(actionable, Date.now());
			if (disposed || approval?.approvalId !== approvalId || responding.has(approvalId)) return;
			responding.add(approvalId);
			try {
				// Both true (recorded) and false (no longer pending) retire this request.
				await api.respondToApproval(approvalId, approved);
				if (disposed) return;
				answered.set(approvalId, approval.expiresAt);
				setSnapshot((current) => ({
					...current,
					approvals: current.approvals.filter((item) => item.approvalId !== approvalId),
				}));
			} finally {
				responding.delete(approvalId);
				if (!disposed) void refresh();
			}
		};

		const unsubscribe = api.onApprovalsChanged(() => void refresh());
		void refresh();
		return () => {
			disposed = true;
			respondRef.current = undefined;
			unsubscribe();
		};
	}, []);

	const approval = earliestPending(snapshot.approvals, Date.now());
	useEffect(() => {
		if (!approval) return;
		const timeout = window.setTimeout(
			() => {
				setSnapshot((current) => ({
					...current,
					approvals: current.approvals.filter((item) => item !== approval),
				}));
			},
			Math.max(0, approval.expiresAt - Date.now()),
		);
		return () => window.clearTimeout(timeout);
	}, [approval]);

	return {
		approval,
		syncing: snapshot.syncing,
		respond: async (approvalId: string, approved: boolean) => respondRef.current?.(approvalId, approved),
	};
}
