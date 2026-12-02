import { randomUUID } from "node:crypto";
import type { WebContents, WebContentsDidStartNavigationEventParams } from "electron";
import { AGENT_BRIDGE_APPROVALS_CHANGED, type DesktopAgentApproval } from "../../shared/agent-bridge-ipc.js";
import { getAppLogger } from "../logger.js";

const log = getAppLogger("external-agent-approval");
const MAX_PENDING = 6;
const APPROVAL_TIMEOUT_MS = 90_000;

type ApprovalContext = Pick<DesktopAgentApproval, "scope" | "requestId" | "hostLabel" | "sessionTitle">;
type ApprovalDetails = Pick<DesktopAgentApproval, "kind" | "title" | "details">;
type Decision = "approved" | "denied" | "expired" | "cancelled";

interface Pending {
	readonly approval: DesktopAgentApproval;
	readonly permitted: () => boolean;
	finish(decision: Decision): void;
}

export class DesktopAgentApprovalBroker {
	private readonly pending = new Map<string, Pending>();
	private detachWindow: (() => void) | undefined;
	private owner: WebContents | undefined;
	private generation = 0;

	constructor(
		private readonly enabled: () => boolean,
		private readonly timeoutMs = APPROVAL_TIMEOUT_MS,
	) {}

	attach(owner: WebContents): () => void {
		this.detachWindow?.();
		this.owner = owner;
		const cancel = () => this.cancelAll();
		const navigate = (event: WebContentsDidStartNavigationEventParams) => {
			if (event.isMainFrame && !event.isSameDocument) cancel();
		};
		const detach = () => {
			if (this.detachWindow !== detach) return;
			this.detachWindow = undefined;
			this.owner = undefined;
			owner.removeListener("did-start-navigation", navigate);
			owner.removeListener("render-process-gone", cancel);
			owner.removeListener("destroyed", detach);
			cancel();
		};
		this.detachWindow = detach;
		owner.on("did-start-navigation", navigate);
		owner.on("render-process-gone", cancel);
		owner.once("destroyed", detach);
		return detach;
	}

	private available(): boolean {
		return this.owner !== undefined && !this.owner.isDestroyed() && this.enabled();
	}

	forDelivery(context: ApprovalContext, permitted: () => boolean) {
		if (!this.available()) return undefined;
		const generation = this.generation;
		const isCurrent = () => this.generation === generation && permitted();
		return ({ kind, title, details }: ApprovalDetails, signal: AbortSignal) =>
			this.request({ ...context, kind, title, details }, signal, isCurrent);
	}

	private request(
		input: ApprovalContext & ApprovalDetails,
		signal: AbortSignal,
		permitted: () => boolean,
	): Promise<boolean> {
		if (signal.aborted || !this.available() || !permitted() || this.pending.size >= MAX_PENDING) {
			return Promise.resolve(false);
		}
		const approvalId = randomUUID();
		const expiresAt = Date.now() + this.timeoutMs;
		const approval = { ...input, approvalId, expiresAt };
		return new Promise((resolve) => {
			const finish = (decision: Decision) => {
				if (!this.pending.delete(approvalId)) return;
				clearTimeout(timeout);
				signal.removeEventListener("abort", onAbort);
				log.info("external approval settled", {
					approvalId,
					requestId: input.requestId,
					kind: input.kind,
					decision,
				});
				resolve(decision === "approved");
				this.notify();
			};
			const onAbort = () => finish("cancelled");
			const timeout = setTimeout(() => finish("expired"), this.timeoutMs);
			signal.addEventListener("abort", onAbort, { once: true });
			this.pending.set(approvalId, { approval, permitted, finish });
			if (!this.notify()) finish("cancelled");
		});
	}

	list(owner: WebContents): readonly DesktopAgentApproval[] {
		if (this.owner !== owner || !this.available()) return [];
		return [...this.pending.values()]
			.filter(({ approval, permitted }) => approval.expiresAt > Date.now() && permitted())
			.map(({ approval }) => approval);
	}

	respond(owner: WebContents, approvalId: string, approved: boolean): boolean {
		if (this.owner !== owner) return false;
		const pending = this.pending.get(approvalId);
		if (!pending) return false;
		if (pending.approval.expiresAt <= Date.now()) {
			pending.finish("expired");
			return false;
		}
		if (!this.available() || !pending.permitted()) {
			pending.finish("cancelled");
			return false;
		}
		pending.finish(approved ? "approved" : "denied");
		return true;
	}

	cancelAll(): void {
		++this.generation;
		for (const pending of this.pending.values()) pending.finish("cancelled");
	}

	private notify(): boolean {
		if (!this.owner || this.owner.isDestroyed()) return false;
		try {
			this.owner.send(AGENT_BRIDGE_APPROVALS_CHANGED);
			return true;
		} catch {
			return false;
		}
	}
}
