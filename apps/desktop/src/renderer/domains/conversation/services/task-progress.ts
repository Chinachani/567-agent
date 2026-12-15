import type { CodingAgentGoalState } from "@567agent/coding-agent/session-extensions";
import type {
	ChatAgentMessageViewModel,
	ChatConversationItem,
	ErrorBlock,
	RetryProgress,
	ToolCallBlock,
} from "@shared/store/atoms";
import { presentChatError } from "./error-presentation";

export type TaskPhase =
	| "preparing"
	| "question"
	| "approval"
	| "permission"
	| "retrying"
	| "compacting"
	| "connecting"
	| "tool"
	| "thinking"
	| "responding"
	| "waiting"
	| "failed"
	| "queuePaused"
	| "stopped"
	| "paused"
	| "blocked"
	| "limited"
	| "goalComplete"
	| "replyComplete";

export interface TaskProgress {
	readonly phase: TaskPhase;
	readonly running: boolean;
	readonly recovery: "history" | "retry" | "partial" | null;
	readonly error?: ErrorBlock;
	readonly tool?: ToolCallBlock;
}

export interface TaskProgressInput {
	readonly messages: readonly ChatConversationItem[];
	readonly busy: boolean;
	readonly preparing?: boolean;
	readonly question?: boolean;
	readonly approval?: boolean;
	readonly permission?: boolean;
	readonly compacting?: boolean;
	readonly connecting?: boolean;
	readonly retry?: RetryProgress | null;
	readonly goal?: CodingAgentGoalState | null;
	readonly queuePaused?: boolean;
	readonly recoveryBlocked?: boolean;
}

export function lastConversationMessage(messages: readonly ChatConversationItem[]) {
	for (let index = messages.length - 1; index >= 0; index--) {
		const item = messages[index];
		if (item.kind !== "event") return item;
	}
	return undefined;
}

function hasProgress(answer: ChatAgentMessageViewModel): boolean {
	return answer.blocks.some((block) => {
		if (block.type === "text") return Boolean(block.text.trim());
		if (block.type === "tool_result") return !block.isError || Boolean(block.content.trim());
		return (
			block.type === "tool_call" &&
			(block.status === "success" || block.startedAt !== undefined || Boolean(block.result?.trim()))
		);
	});
}

const MAX_EXCERPT_CHARACTERS = 240;

export function continuationExcerpt(answer: ChatAgentMessageViewModel): string {
	for (let index = answer.blocks.length - 1; index >= 0; index--) {
		const block = answer.blocks[index];
		if (block.type !== "text" || !block.text.trim()) continue;
		const ending = block.text.trimEnd().slice(-2 * MAX_EXCERPT_CHARACTERS);
		return Array.from(ending).slice(-MAX_EXCERPT_CHARACTERS).join("");
	}
	return "";
}

/** A read-only view of existing runtime/history facts, never a second task state machine. */
export function projectTaskProgress(input: TaskProgressInput): TaskProgress | null {
	const tail = lastConversationMessage(input.messages);
	const answer = tail?.kind === "agent" ? tail : undefined;
	const error = answer?.blocks
		.slice()
		.reverse()
		.find((block): block is ErrorBlock => block.type === "error");
	const state = (phase: TaskPhase, running = false, recovery: TaskProgress["recovery"] = null): TaskProgress => ({
		phase,
		running,
		recovery,
		...(error && (phase === "failed" || phase === "stopped") ? { error } : {}),
	});
	if (input.preparing) return state("preparing", true);
	if (input.question) return state("question");
	if (input.permission) return state("permission");
	if (input.approval) return state("approval");
	if (input.compacting) return state("compacting", true);
	if (input.retry) return state("retrying", true);
	if (input.connecting) return state("connecting", true);
	if (input.busy) {
		const tool = answer?.blocks
			.slice()
			.reverse()
			.find((block): block is ToolCallBlock => block.type === "tool_call" && block.status === "pending");
		if (tool) return { ...state("tool", true), tool };
		const last = answer?.blocks.at(-1);
		return state(
			last?.type === "thinking" ? "thinking" : last?.type === "text" && last.text.trim() ? "responding" : "waiting",
			true,
		);
	}
	if (input.queuePaused) return state("queuePaused");
	const canRecover =
		answer &&
		!input.recoveryBlocked &&
		!answer.blocks.some(
			(block) => block.type === "error" && block.details?.code?.toLowerCase() === "turn_persistence",
		);
	if (input.goal && input.goal.status !== "active") {
		const phases = {
			paused: "paused",
			blocked: "blocked",
			usage_limited: "limited",
			complete: "goalComplete",
		} as const;
		return state(phases[input.goal.status], false, canRecover && input.goal.status !== "complete" ? "history" : null);
	}
	if (!answer) return null;
	if (error && presentChatError(error).kind === "tool_round_limit")
		return state("stopped", false, canRecover ? "partial" : null);
	const interrupted = (): TaskProgress["recovery"] => {
		if (!canRecover) return null;
		return hasProgress(answer) ? "partial" : "retry";
	};
	if (answer.phase === "failed" || error) return state("failed", false, interrupted());
	if (answer.phase === "aborted" || answer.outputTruncated) return state("stopped", false, interrupted());
	const lastBlock = answer.blocks.at(-1);
	if (lastBlock?.type === "tool_call" && lastBlock.status === "error")
		return { ...state("failed", false, interrupted()), tool: lastBlock };
	if (lastBlock?.type === "tool_call" && lastBlock.status === "cancelled")
		return state("stopped", false, interrupted());
	// A stale pending reply after restore is interrupted, never reported as still running.
	if (["pending", "streaming", "waiting"].includes(answer.phase)) return state("stopped", false, interrupted());
	return state("replyComplete", false, canRecover ? "history" : null);
}
