import type { AgentHistoryMessage, SequencedAgentEvent } from "@567agent/agent-bridge";

const MAX_CHARACTERS = 128 * 1024;
const MAX_BLOCKS = 256;

/** Only displayable output belongs in chat. Keep protocol/session metadata in the main process. */
export class ChatTurnBuffer {
	readonly messages: AgentHistoryMessage[] = [];
	truncated = false;
	private characters = 0;
	private sequence = 0;
	private lastCallId?: string;
	private pendingToolHeader = false;
	private receivedText = false;
	private readonly tools = new Map<string, string>();

	constructor(readonly requestId: string) {}

	append({ sequence, event, at }: SequencedAgentEvent): void {
		if (sequence <= this.sequence) return;
		this.sequence = sequence;
		if (event.type === "tool_started") {
			this.add("tool", event.toolName, at, true, { toolName: event.toolName.slice(0, 256), callId: event.callId });
			if (event.callId) {
				this.tools.set(event.callId, event.toolName.slice(0, 256));
				const oldest = this.tools.keys().next().value;
				if (this.tools.size > MAX_BLOCKS && oldest !== undefined) this.tools.delete(oldest);
			}
			this.lastCallId = event.callId;
			this.pendingToolHeader = true;
		} else if (event.type === "tool_output" && event.text) {
			if (event.snapshot) {
				const index = event.callId
					? this.messages.findIndex((item) => item.callId === event.callId)
					: this.pendingToolHeader && this.messages.at(-1)?.role === "tool"
						? this.messages.length - 1
						: -1;
				const previous = index >= 0 ? this.messages[index] : undefined;
				const message: AgentHistoryMessage = {
					...previous,
					role: "tool",
					text: event.text,
					at,
					...((event.callId ?? previous?.callId) ? { callId: event.callId ?? previous?.callId } : {}),
					...((event.snapshot.toolName ?? previous?.toolName)
						? { toolName: event.snapshot.toolName ?? previous?.toolName }
						: {}),
					...((event.snapshot.toolStatus ?? previous?.toolStatus)
						? { toolStatus: event.snapshot.toolStatus ?? previous?.toolStatus }
						: {}),
				};
				if (index >= 0) {
					this.characters -= this.messages[index].text.length;
					this.messages[index] = message;
				} else this.messages.push(message);
				this.characters += event.text.length;
				this.trim();
				this.pendingToolHeader = false;
				return;
			}
			const separate = this.lastCallId !== event.callId || this.messages.at(-1)?.role !== "tool";
			const name = separate && event.callId ? this.tools.get(event.callId) : undefined;
			const header = name ? `${name}\n` : this.pendingToolHeader && !separate ? "\n" : "";
			this.add("tool", header + event.text, at, separate, { toolName: name, callId: event.callId });
			this.pendingToolHeader = false;
			this.lastCallId = event.callId;
		} else if (event.type === "text_delta" || event.type === "thinking_delta") {
			if (event.type === "text_delta" && event.text) this.receivedText = true;
			this.add(event.type === "text_delta" ? "assistant" : "thinking", event.text, at);
		} else if (event.type === "completed" && event.text && !this.receivedText) {
			this.add("assistant", event.text, at);
		}
	}

	private add(
		role: AgentHistoryMessage["role"],
		text: string,
		at: number,
		separate = false,
		tool?: Pick<AgentHistoryMessage, "toolName" | "callId">,
	): void {
		if (!text) return;
		const last = this.messages.at(-1);
		const merge = !separate && last?.role === role;
		const chunk = text.slice(-MAX_CHARACTERS);
		if (chunk.length < text.length) this.truncated = true;
		if (merge) {
			this.messages[this.messages.length - 1] = { ...last, text: last.text + chunk };
		} else {
			this.messages.push({ role, text: chunk, at, ...tool });
		}
		this.characters += chunk.length;
		this.trim();
	}

	private trim() {
		while (this.characters > MAX_CHARACTERS || this.messages.length > MAX_BLOCKS) {
			this.truncated = true;
			const first = this.messages[0];
			const excess = this.characters - MAX_CHARACTERS;
			if (this.messages.length <= MAX_BLOCKS && first.text.length > excess) {
				this.messages[0] = { ...first, text: first.text.slice(excess) };
				this.characters -= excess;
			} else {
				this.messages.shift();
				this.characters -= first.text.length;
			}
		}
	}
}
