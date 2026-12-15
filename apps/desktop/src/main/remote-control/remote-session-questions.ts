import type {
	CodingAgentQuestionFunctionRequest,
	CodingAgentSandboxAuthorizationFunctionRequest,
} from "@567agent/coding-agent/function-extensions";
import { type RemoteConnection, RemoteEventJournal } from "@567agent/remote-control";
import { z } from "zod";
import { getDesktopSandboxAuthorizationBroker } from "../conversations/sandbox-authorization-broker.js";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import { mainT } from "../i18n/index.js";
import { RemoteOperationError } from "./remote-error-mapping.js";

type Request = CodingAgentQuestionFunctionRequest | CodingAgentSandboxAuthorizationFunctionRequest;
interface Subscription {
	readonly peer: string;
	request?: Request;
}

const responseSchema = z
	.object({
		requestId: z.string().min(1),
		cancelled: z.boolean(),
		answers: z.array(z.object({ question: z.string().min(1), answers: z.array(z.string().min(1)).min(1) }).strict()),
	})
	.strict();

function questionPayload(request: Request) {
	const base = { kind: "question" as const, requestId: request.requestId };
	if ("questions" in request) return { ...base, questions: request.questions };
	return {
		...base,
		interactionType: "sandbox" as const,
		questions: [
			{
				header: request.title,
				question: request.message,
				multiSelect: false,
				options: [
					{ label: "deny", description: "" },
					{ label: "allow_once", description: "" },
				],
			},
		],
	};
}

function invalidAnswer(): never {
	throw new RemoteOperationError("invalid_frame", mainT("remote.invalidAnswer"));
}

function validateQuestionAnswers(
	request: CodingAgentQuestionFunctionRequest,
	answers: z.infer<typeof responseSchema>["answers"],
) {
	if (answers.length !== request.questions.length) invalidAnswer();
	// Match identical question texts by occurrence, preserving the desktop's answer order.
	const remaining = [...answers];
	for (const item of request.questions) {
		const index = remaining.findIndex((answer) => answer.question === item.question);
		if (index < 0) invalidAnswer();
		const values = remaining.splice(index, 1)[0].answers;
		if (!item.multiSelect && values.length !== 1) invalidAnswer();
		const labels = new Set(item.options.map((option) => option.label));
		let hasFreeText = false;
		for (const [position, value] of values.entries()) {
			if (!value.trim()) invalidAnswer();
			if (labels.delete(value)) continue;
			if (hasFreeText) invalidAnswer();
			hasFreeText = true;
			values[position] = value.trim();
		}
	}
}

function noPendingRequest(): never {
	throw new RemoteOperationError("forbidden", mainT("remote.questionUnavailable"));
}

/** Preserve event sequence numbers across reconnects, but only send private questions live.
 * A new connection must read the current request again under its own authorization. */
export class DesktopConversationEventJournal extends RemoteEventJournal {
	override append(input: Parameters<RemoteEventJournal["append"]>[0]) {
		if (input.name !== "session.input") return super.append(input);
		return { ...super.append({ name: input.name }), ...input };
	}
}

/** A subscription belongs to one live paired connection, never the shared turn recovery store. */
export class RemoteSessionQuestions {
	private readonly subscriptions = new Map<string, Subscription>();
	private readonly questions = getDesktopUserQuestionBroker();
	private readonly sandbox = getDesktopSandboxAuthorizationBroker();

	constructor(
		private readonly connection: RemoteConnection,
		private readonly authorizedPeer: (sessionId: string) => string | undefined,
		private readonly checkAccess: (sessionId: string) => Promise<void>,
	) {}

	start(): () => void {
		const changed = (request: Request, pending: boolean) => {
			const { sessionId } = request;
			const subscription = this.subscriptions.get(sessionId);
			if (!subscription) return;
			if (!pending && subscription.request === request) {
				subscription.request = undefined;
				if (this.authorizedPeer(sessionId) === subscription.peer) {
					this.emit(sessionId, { kind: "resolved", requestId: request.requestId });
				}
			}
			if (!subscription.request) void this.push(sessionId, subscription);
		};
		const unsubscribeQuestions = this.questions.onChanged(changed);
		const unsubscribeSandbox = this.sandbox.onChanged(changed);
		return () => {
			unsubscribeQuestions();
			unsubscribeSandbox();
			this.subscriptions.clear();
		};
	}

	clear(): void {
		this.subscriptions.clear();
	}

	forget(sessionId: string): void {
		this.subscriptions.delete(sessionId);
	}

	watch(sessionId: string, peer: string | undefined): void {
		if (!peer || this.authorizedPeer(sessionId) !== peer) return;
		const existing = this.subscriptions.get(sessionId);
		const subscription = existing?.peer === peer ? existing : { peer };
		this.subscriptions.set(sessionId, subscription);
		void this.push(sessionId, subscription);
	}

	// Recovery calls this reader only after it verifies turn ownership and liveness.
	async reader(sessionId: string, peer: string | undefined) {
		if (!peer || !(await this.hasAccess(sessionId, peer))) return () => null;
		return () => {
			if (this.authorizedPeer(sessionId) !== peer) return null;
			if (this.subscriptions.get(sessionId)?.peer !== peer) this.subscriptions.set(sessionId, { peer });
			return this.refresh(sessionId, false);
		};
	}

	private async hasAccess(sessionId: string, peer: string): Promise<boolean> {
		if (this.authorizedPeer(sessionId) !== peer) return false;
		try {
			await this.checkAccess(sessionId);
			return this.authorizedPeer(sessionId) === peer;
		} catch {
			return false;
		}
	}

	private async push(sessionId: string, subscription: Subscription): Promise<void> {
		if (subscription.request || !this.nextRequest(sessionId)) return;
		if (!(await this.hasAccess(sessionId, subscription.peer))) return;
		if (this.subscriptions.get(sessionId) === subscription) this.refresh(sessionId, true);
	}

	private nextRequest(sessionId: string): Request | undefined {
		return (
			this.questions.listPendingQuestions().find((item) => item.sessionId === sessionId) ??
			this.sandbox.listPending().find((item) => item.sessionId === sessionId)
		);
	}

	private refresh(sessionId: string, notify: boolean) {
		const subscription = this.subscriptions.get(sessionId);
		if (!subscription) return null;
		if (this.authorizedPeer(sessionId) !== subscription.peer) {
			this.forget(sessionId);
			return null;
		}
		const previous = subscription.request;
		const request = previous ?? this.nextRequest(sessionId);
		const payload = request ? questionPayload(request) : null;
		// Never truncate an authorization prompt. Leave oversized requests on the desktop.
		const fits = payload && Buffer.byteLength(JSON.stringify(payload)) <= 64 * 1024;
		subscription.request = fits ? request : undefined;
		if (notify && !previous && fits) this.emit(sessionId, payload);
		return fits ? payload : null;
	}

	private emit(sessionId: string, payload: unknown): void {
		void this.connection.emitEvent("session.input", payload, sessionId).catch(() => {
			// A fresh history or turn read recovers the live request after a disconnect.
		});
	}

	async respond(sessionId: string, payload: unknown): Promise<void> {
		const subscription = this.subscriptions.get(sessionId);
		const request = subscription?.request;
		if (
			!subscription ||
			!request ||
			request.sessionId !== sessionId ||
			this.authorizedPeer(sessionId) !== subscription.peer
		)
			noPendingRequest();
		const parsed = responseSchema.safeParse(payload);
		if (!parsed.success) invalidAnswer();
		const { requestId, cancelled, answers } = parsed.data;
		if (requestId !== request.requestId) noPendingRequest();
		if (cancelled && answers.length) invalidAnswer();
		await this.checkAccess(sessionId);
		if (
			this.subscriptions.get(sessionId) !== subscription ||
			subscription.request !== request ||
			this.authorizedPeer(sessionId) !== subscription.peer
		)
			noPendingRequest();
		if ("questions" in request) {
			if (!cancelled) validateQuestionAnswers(request, answers);
			if (!this.questions.respond(request, { cancelled, answers })) noPendingRequest();
			return;
		}
		if (
			!cancelled &&
			(answers.length !== 1 || answers[0].question !== request.message || answers[0].answers.length !== 1)
		)
			invalidAnswer();
		const decision = cancelled ? "deny" : answers[0].answers[0];
		if (decision !== "allow_once" && decision !== "deny") invalidAnswer();
		if (!this.sandbox.respondOnce(request, decision)) noPendingRequest();
	}
}
