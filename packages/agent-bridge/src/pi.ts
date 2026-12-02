import { contentText, type JsonRpcLineClient, record, text } from "./process.js";
import { appendOutput, type ExternalAgentSession, runTurn } from "./turn.js";

export async function openPi(
	client: JsonRpcLineClient,
	expectedSessionId?: string,
	checkSessionFile?: (path: string) => Promise<void>,
): Promise<ExternalAgentSession> {
	const state = record(await client.request("get_state"));
	const externalSessionId = text(state.sessionId);
	if (!externalSessionId || (expectedSessionId && externalSessionId !== expectedSessionId)) {
		throw new Error("Pi did not open the requested session");
	}
	if (state.isStreaming !== false || state.isCompacting !== false || state.pendingMessageCount !== 0) {
		throw new Error("Pi session is not ready for a new prompt");
	}
	if (checkSessionFile) await checkSessionFile(text(state.sessionFile) ?? "");
	return {
		externalSessionId,
		close: () => client.close(),
		async prompt(prompt, observer) {
			let handled = false;
			let aborted = false;
			let assistant: ReturnType<typeof record> = {};
			let output = "";
			let active = false;
			return await runTurn(client, observer, {
				async start() {
					const response = record(await client.request("prompt", { message: prompt }));
					handled = response.disposition === "handled";
					return externalSessionId;
				},
				settledOnAdmission: () => handled,
				update(frame) {
					if (handled) return false;
					if (frame.type === "agent_start") active = true;
					if (!active) return false;
					switch (frame.type) {
						case "message_update": {
							const delta = record(frame.assistantMessageEvent);
							const value = text(delta.delta);
							if (value && delta.type === "text_delta") {
								output = appendOutput(output, value);
								observer.emit({ type: "text_delta", text: value });
							}
							if (value && delta.type === "thinking_delta")
								observer.emit({ type: "thinking_delta", text: value });
							break;
						}
						case "message_end": {
							const message = record(frame.message);
							if (message.role === "assistant") assistant = message;
							break;
						}
						case "tool_execution_start": {
							const toolName = text(frame.toolName);
							if (toolName) observer.emit({ type: "tool_started", toolName, callId: text(frame.toolCallId) });
							break;
						}
						case "tool_execution_end": {
							const result = contentText(record(frame.result).content);
							if (result)
								observer.emit({
									type: "tool_output",
									text: result,
									isError: frame.isError === true,
									callId: text(frame.toolCallId),
								});
							break;
						}
						case "agent_settled":
							aborted = frame.aborted === true;
							return typeof frame.aborted === "boolean";
					}
					return false;
				},
				interrupt: () => client.request("abort"),
				result() {
					const finalText = (contentText(assistant.content) ?? output).slice(0, 64 * 1024);
					if (aborted || assistant.stopReason === "aborted")
						return { status: "cancelled", text: finalText, resumable: false };
					if (assistant.stopReason === "error" || assistant.stopReason === "length") {
						return {
							status: "failed",
							text: finalText,
							errorMessage: text(assistant.errorMessage) ?? `Pi turn ended: ${assistant.stopReason}`,
						};
					}
					if (handled) return { status: "completed", resumable: false };
					if (assistant.stopReason === "stop") return { status: "completed", text: finalText };
					return {
						status: "unconfirmed",
						text: finalText,
						errorMessage: "Pi settled without a recognized assistant outcome",
					};
				},
			});
		},
	};
}
