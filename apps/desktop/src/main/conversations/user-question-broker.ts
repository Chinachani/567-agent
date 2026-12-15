import type {
	CodingAgentQuestionFunctionRequest,
	CodingAgentQuestionResult,
} from "@567agent/coding-agent/function-extensions";
import { PendingConversationRequests } from "./pending-conversation-requests.js";

export type UserQuestionHandler = (
	request: CodingAgentQuestionFunctionRequest,
	signal?: AbortSignal,
) => Promise<CodingAgentQuestionResult>;

export interface UserQuestionResolvedEvent {
	requestId: string;
	sessionId: string;
}

type UserQuestionResolvedListener = (event: UserQuestionResolvedEvent) => void;

const CANCELLED_QUESTION: CodingAgentQuestionResult = { cancelled: true, answers: [] };

export class DesktopUserQuestionBroker {
	private interactiveHandler: UserQuestionHandler | undefined;
	private readonly debugHandlers = new Map<string, UserQuestionHandler>();
	private readonly remoteTurns = new Map<string, Set<CodingAgentQuestionFunctionRequest>>();
	private readonly pending = new PendingConversationRequests<
		CodingAgentQuestionFunctionRequest,
		CodingAgentQuestionResult
	>(CANCELLED_QUESTION);

	readonly handle: UserQuestionHandler = async (request, signal) => {
		const handlers = [this.debugHandlers.get(request.sessionId), this.interactiveHandler].filter(
			(handler): handler is UserQuestionHandler => handler !== undefined,
		);
		if (handlers.length) return this.pending.handle(request, handlers, signal);
		const remote = this.remoteTurns.get(request.sessionId);
		if (!remote) return CANCELLED_QUESTION;
		remote.add(request);
		try {
			return await this.pending.handle(request, [], signal);
		} finally {
			remote.delete(request);
		}
	};

	isAvailable(): boolean {
		return this.interactiveHandler !== undefined || this.debugHandlers.size > 0 || this.remoteTurns.size > 0;
	}

	listPendingQuestions(): CodingAgentQuestionFunctionRequest[] {
		return this.pending.list();
	}

	// A phone-started turn can still ask questions while the desktop window is absent.
	beginRemoteTurn(sessionId: string): () => void {
		const remote = new Set<CodingAgentQuestionFunctionRequest>();
		this.remoteTurns.set(sessionId, remote);
		return () => {
			if (this.remoteTurns.get(sessionId) === remote) this.remoteTurns.delete(sessionId);
			for (const request of remote) this.pending.respond(request, CANCELLED_QUESTION);
		};
	}

	respond(request: CodingAgentQuestionFunctionRequest, result: CodingAgentQuestionResult): boolean {
		return this.pending.respond(request, result);
	}

	onChanged(listener: (request: CodingAgentQuestionFunctionRequest, pending: boolean) => void): () => void {
		return this.pending.onChanged(listener);
	}

	onQuestionResolved(listener: UserQuestionResolvedListener): () => void {
		return this.pending.onChanged(({ requestId, sessionId }, pending) => {
			if (!pending) listener({ requestId, sessionId });
		});
	}

	setInteractiveHandler(handler: UserQuestionHandler): () => void {
		this.interactiveHandler = handler;
		return () => {
			if (this.interactiveHandler === handler) this.interactiveHandler = undefined;
		};
	}

	registerDebugHandler(sessionId: string, handler: UserQuestionHandler): () => void {
		if (this.debugHandlers.has(sessionId)) {
			throw new Error(`A debug question handler is already registered for session ${sessionId}.`);
		}
		this.debugHandlers.set(sessionId, handler);
		return () => {
			if (this.debugHandlers.get(sessionId) === handler) this.debugHandlers.delete(sessionId);
		};
	}
}

const sharedUserQuestionBroker = new DesktopUserQuestionBroker();

export function getDesktopUserQuestionBroker(): DesktopUserQuestionBroker {
	return sharedUserQuestionBroker;
}
