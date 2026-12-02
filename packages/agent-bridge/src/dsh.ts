import { contentText, type JsonRpcLineClient, record, text } from "./process.js";
import { type ExternalAgentSession, type ExternalTurnResult, runTurn } from "./turn.js";

export function dshTurnOutcome(reason: unknown, finalText?: string): ExternalTurnResult {
	const outcome = record(reason);
	switch (outcome.kind) {
		case "completed":
			return { status: "completed", text: finalText };
		case "aborted":
			return { status: "cancelled", text: finalText };
		case "error":
		case "max-tokens":
		case "blocked":
			return {
				status: "failed",
				text: finalText,
				errorMessage: text(record(outcome.error).message) ?? `DSH turn ended: ${outcome.kind}`,
			};
		default:
			return {
				status: "unconfirmed",
				text: finalText,
				errorMessage: "DSH did not report a recognized turn outcome",
			};
	}
}

export async function openDsh(
	client: JsonRpcLineClient,
	options: {
		cwd: string;
		externalSessionId: string;
		resume: boolean;
		provider: string;
		model: string;
		checkCwd?: (cwd: string) => Promise<void>;
	},
): Promise<ExternalAgentSession> {
	const { cwd, externalSessionId, provider, model } = options;
	const initialized = record(
		await client.request("initialize", {
			cwd,
			provider,
			model,
			approvalRequests: true,
			capabilities: { userQuestions: true },
		}),
	);
	if (record(initialized.serverInfo).name !== "deepseek-harness-sdk-runtime") {
		throw new Error("DSH did not identify itself as the Harness SDK runtime");
	}
	if (options.resume) await client.request("session/resume", { sessionId: externalSessionId });
	if (options.checkCwd) {
		const workingDirectory = record(
			await client.request("session/working-directory/get", { sessionId: externalSessionId }),
		);
		await options.checkCwd(text(workingDirectory.cwd) ?? "");
	}
	return {
		externalSessionId,
		async prompt(prompt, observer) {
			let enqueued = false;
			let activeTurn: number | undefined;
			let matchedTurn: number | undefined;
			let settled = false;
			let sawTurnBoundary = false;
			let finalText: string | undefined;
			let reason: ReturnType<typeof record> = {};
			return await runTurn(client, observer, {
				async start() {
					const result = record(
						await client.request("session/prompt", {
							sessionId: externalSessionId,
							contentBlocks: [{ type: "text", text: prompt }],
						}),
					);
					const messageId = text(result.messageId);
					if (!messageId || messageId.length > 512) throw new Error("DSH returned no usable prompt message ID");
					return messageId;
				},
				update(frame, messageId) {
					const params = record(frame.params);
					if (params.sessionId !== externalSessionId) return false;
					if (frame.method === "session.status") return params.status === "idle" && settled;
					if (frame.method !== "session.event") return false;
					const event = record(params.event);
					const data = record(event.data);
					if (event.type === "agent/inbox/spliced") {
						enqueued ||=
							Array.isArray(data.inserted) && data.inserted.some((item) => record(item).id === messageId);
						return false;
					}
					if (event.type === "turn/start" && typeof data.turn === "number") {
						sawTurnBoundary = true;
						activeTurn = data.turn;
					}
					if (event.type === "user/message" && activeTurn !== undefined && data.id === messageId) {
						matchedTurn = activeTurn;
					}
					if (settled || (sawTurnBoundary ? matchedTurn === undefined || activeTurn !== matchedTurn : !enqueued))
						return false;
					switch (event.type) {
						case "assistant/message": {
							const messageText = contentText(record(data.message).content);
							if (messageText) {
								finalText = messageText.slice(0, 64 * 1024);
								observer.emit({ type: "text_delta", text: messageText });
							}
							break;
						}
						case "turn/end":
							if (typeof data.turn === "number" && data.turn !== matchedTurn) return false;
							reason = record(data.reason);
							settled = true;
							break;
						case "tool/call": {
							const toolName = text(data.name);
							if (toolName) observer.emit({ type: "tool_started", toolName, callId: text(data.callId) });
							break;
						}
					}
					return false;
				},
				interrupt: async () => {},
				killOnCancel: true,
				result(): ExternalTurnResult {
					return dshTurnOutcome(reason, finalText);
				},
			});
		},
		async close() {
			try {
				await client.request("shutdown", {}, { timeoutMs: 500 });
			} catch {
				/* Process-tree cleanup also handles a dead or unresponsive client. */
			}
			await client.close();
		},
	};
}
