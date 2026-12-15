import type {
	CodingAgentSandboxAuthorizationDecision,
	CodingAgentSandboxAuthorizationFunctionRequest,
} from "@567agent/coding-agent/function-extensions";
import { PendingConversationRequests } from "./pending-conversation-requests.js";

export type SandboxAuthorizationHandler = (
	request: CodingAgentSandboxAuthorizationFunctionRequest,
	signal?: AbortSignal,
) => Promise<CodingAgentSandboxAuthorizationDecision>;

/** Desktop renderer 生命周期与 Coding Agent sandbox authorization function 之间的可重绑路由。 */
export class DesktopSandboxAuthorizationBroker {
	private readonly pending = new PendingConversationRequests<
		CodingAgentSandboxAuthorizationFunctionRequest,
		CodingAgentSandboxAuthorizationDecision
	>("deny");
	private interactiveHandler: SandboxAuthorizationHandler | undefined;

	hasPending(sessionId: string): boolean {
		return this.pending.list().some((request) => request.sessionId === sessionId);
	}

	listPending(): CodingAgentSandboxAuthorizationFunctionRequest[] {
		return this.pending.list();
	}

	onChanged(
		listener: (request: CodingAgentSandboxAuthorizationFunctionRequest, pending: boolean) => void,
	): () => void {
		return this.pending.onChanged(listener);
	}

	respondOnce(request: CodingAgentSandboxAuthorizationFunctionRequest, decision: "deny" | "allow_once"): boolean {
		return this.pending.respond(request, decision);
	}

	isAvailable(): boolean {
		return this.interactiveHandler !== undefined;
	}

	readonly handle: SandboxAuthorizationHandler = async (request, signal) => {
		if (!this.interactiveHandler) return "deny";
		return this.pending.handle(request, [this.interactiveHandler], signal);
	};

	setInteractiveHandler(handler: SandboxAuthorizationHandler): () => void {
		this.interactiveHandler = handler;
		return () => {
			if (this.interactiveHandler === handler) this.interactiveHandler = undefined;
		};
	}
}

const sharedSandboxAuthorizationBroker = new DesktopSandboxAuthorizationBroker();

export function getDesktopSandboxAuthorizationBroker(): DesktopSandboxAuthorizationBroker {
	return sharedSandboxAuthorizationBroker;
}
