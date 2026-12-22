import type { AgentHistoryMessage } from "@567agent/agent-bridge";
import type { DesktopAgentChatStatus } from "@/shared/agent-bridge-ipc";

export type HistoryWorkStatus = "completed" | "running" | "failed";

export type HistoryBlock =
	| { readonly kind: "message"; readonly message: AgentHistoryMessage }
	| {
			readonly kind: "work";
			readonly messages: readonly AgentHistoryMessage[];
			readonly status: HistoryWorkStatus;
	  };

function workStatus(messages: readonly AgentHistoryMessage[]): HistoryWorkStatus {
	if (messages.some((message) => message.toolStatus === "failed")) return "failed";
	if (messages.some((message) => message.toolStatus === "pending" || message.toolStatus === "in_progress")) {
		return "running";
	}
	return "completed";
}

/** Group adjacent thinking and tool records into one collapsible work process. */
export function groupHistoryMessages(messages: readonly AgentHistoryMessage[]): readonly HistoryBlock[] {
	const blocks: HistoryBlock[] = [];
	for (const message of messages) {
		if (message.role !== "thinking" && message.role !== "tool") {
			blocks.push({ kind: "message", message });
			continue;
		}
		const previous = blocks.at(-1);
		if (previous?.kind === "work") {
			const grouped = [...previous.messages, message];
			blocks[blocks.length - 1] = { kind: "work", messages: grouped, status: workStatus(grouped) };
		} else {
			blocks.push({ kind: "work", messages: [message], status: workStatus([message]) });
		}
	}
	return blocks;
}

function lastRole(messages: readonly AgentHistoryMessage[], role: AgentHistoryMessage["role"]) {
	for (let index = messages.length - 1; index >= 0; index--) {
		if (messages[index].role === role) return index;
	}
	return -1;
}

function turnOutput({ delivery, messages }: DesktopAgentChatStatus): AgentHistoryMessage[] {
	const turnId = delivery.codexTurnId ?? delivery.externalTurnId;
	const output: AgentHistoryMessage[] = messages.map((message) => ({ ...message, turnId }));
	let last = lastRole(output, "assistant");
	const final = delivery.text;
	if (final && last < 0) {
		output.push({ role: "assistant", text: final, turnId });
		last = output.length - 1;
	} else if (final && delivery.status === "completed") {
		const text = output[last].text;
		const combined = output
			.filter((item) => item.role === "assistant")
			.map((item) => item.text)
			.join("");
		// A client may return the complete stream, only its tail, or a separate final answer.
		if (last < output.length - 1 && final !== combined && final !== text) {
			output.push({
				role: "assistant",
				text: final.startsWith(combined) ? final.slice(combined.length) : final,
				turnId,
			});
			last = output.length - 1;
		} else if (final.startsWith(combined)) {
			output[last] = { ...output[last], text: text + final.slice(combined.length) };
		} else if (final.startsWith(text)) {
			output[last] = { ...output[last], text: final };
		} else if (!text.endsWith(final) && !combined.startsWith(final) && !text.startsWith(final)) {
			output.push({ role: "assistant", text: final, turnId });
			last = output.length - 1;
		}
	}
	if (last >= 0) {
		const answer = output[last];
		output[last] = { ...answer, model: delivery.model ?? answer.model, usage: delivery.usage ?? answer.usage };
	}
	return output;
}

function sameBlock(saved: AgentHistoryMessage, live: AgentHistoryMessage) {
	if (saved.role !== live.role) return false;
	if (saved.role === "tool" && saved.callId && live.callId) return saved.callId === live.callId;
	if (saved.text === live.text) return true;
	if (saved.role === "tool") {
		// Codex history names the command, while streaming identifies its item type.
		return (
			live.text.startsWith("commandExecution\n") && saved.text.endsWith(live.text.slice("commandExecution".length))
		);
	}
	return saved.text.startsWith(live.text) || live.text.startsWith(saved.text);
}

// Match each block at most once and keep the relative order from both sources.
function mergeTurn(existing: readonly AgentHistoryMessage[], output: readonly AgentHistoryMessage[]) {
	const merged: AgentHistoryMessage[] = [];
	let cursor = 0;
	for (const message of output) {
		const match = existing.findIndex((saved, index) => index >= cursor && sameBlock(saved, message));
		if (match < 0) {
			// The native snapshot may already contain tools that fell out of the live buffer.
			if (message === output.at(-1) && message.role === "assistant") {
				merged.push(...existing.slice(cursor));
				cursor = existing.length;
			}
			merged.push(message);
			continue;
		}
		merged.push(...existing.slice(cursor, match));
		const saved = existing[match];
		// Tool snapshots replace their previous output. A stale live buffer must not
		// turn a terminal history entry back into a pending/running tool.
		const savedFinished = saved.toolStatus === "completed" || saved.toolStatus === "failed";
		const liveFinished = message.toolStatus === "completed" || message.toolStatus === "failed";
		const sameTool = message.role === "tool" && message.callId === saved.callId && !!message.callId;
		const liveTool = sameTool && (!savedFinished || liveFinished);
		merged.push({
			...saved,
			text: (sameTool ? liveTool : message.text.startsWith(saved.text)) ? message.text : saved.text,
			toolName: message.toolName ?? saved.toolName,
			toolStatus: liveTool ? (message.toolStatus ?? saved.toolStatus) : saved.toolStatus,
			turnId: saved.turnId ?? message.turnId,
			model: saved.model ?? message.model,
			usage: saved.usage ?? message.usage,
		});
		cursor = match + 1;
	}
	return [...merged, ...existing.slice(cursor)];
}

// History can already contain the active turn. This projection never changes delivery state.
export function chatMessages(
	history: readonly AgentHistoryMessage[],
	turn: DesktopAgentChatStatus | null | undefined,
	sentHere: boolean,
): readonly AgentHistoryMessage[] {
	if (!turn) return history;
	const { delivery } = turn;
	const turnId = delivery.codexTurnId ?? delivery.externalTurnId;
	const output = turnOutput(turn);
	if ((delivery.status === "failed" || delivery.status === "cancelled") && !output.length) return history;
	const prompt: AgentHistoryMessage = { role: "user", text: delivery.prompt, turnId };
	if (sentHere || !history.length) return [...history, prompt, ...output];

	const nativeIndex = turnId ? history.findIndex((message) => message.turnId === turnId) : -1;
	const userIndex = lastRole(history, "user");
	const user = history[userIndex];
	if (nativeIndex >= 0 && (userIndex > nativeIndex || !output.length)) return history;
	if (nativeIndex < 0 && history.some((message) => (message.at ?? 0) > delivery.updatedAt)) return history;
	// For clients without native IDs, only compare the latest user turn.
	const samePrompt = user?.text === delivery.prompt && !(user.turnId && turnId && user.turnId !== turnId);
	const start = nativeIndex >= 0 ? nativeIndex : samePrompt ? userIndex : -1;
	if (start < 0) return [...history, prompt, ...output];

	const existing = history.slice(start);
	const assistant = existing[lastRole(existing, "assistant")];
	const answer = output[lastRole(output, "assistant")];
	if (nativeIndex < 0 && assistant && assistant.text !== answer?.text && !answer?.text.startsWith(assistant.text)) {
		return [...history, prompt, ...output];
	}
	const hasPrompt = existing[0].role === "user";
	const body = hasPrompt ? existing.slice(1) : existing;
	return [...history.slice(0, start), hasPrompt ? existing[0] : prompt, ...mergeTurn(body, output)];
}
