import type { ChatConversationItem } from "@shared/store/atoms";
import { describe, expect, it } from "vitest";
import { historyToChat } from "./chat-service";
import { continuationExcerpt, projectTaskProgress } from "./task-progress";

const reply = (phase: "streaming" | "failed" | "aborted" | "completed" = "streaming"): ChatConversationItem => ({
	kind: "agent",
	role: "assistant",
	id: "reply",
	turnId: "turn",
	authorId: "agent",
	phase,
	blocks: [{ type: "text", id: "text", text: "Working" }],
});

describe("task progress from canonical conversation facts", () => {
	it.each(["question", "permission", "approval"] as const)(
		"marks %s as waiting for the user without allowing recovery",
		(phase) => {
			expect(projectTaskProgress({ messages: [reply()], busy: true, [phase]: true })).toMatchObject({
				phase,
				running: false,
				recovery: null,
			});
		},
	);
	it("follows waiting, output, tool, approval, compaction and retry without claiming task completion", () => {
		expect(projectTaskProgress({ messages: [], busy: true })?.phase).toBe("waiting");
		const message = reply();
		const messages = [message];
		expect(projectTaskProgress({ messages, busy: true })?.phase).toBe("responding");
		if (message.kind !== "agent") throw new Error("fixture");
		message.blocks.push({ type: "tool_call", toolName: "bash", toolCallId: "call", args: {}, status: "pending" });
		expect(projectTaskProgress({ messages, busy: true })?.phase).toBe("tool");
		expect(projectTaskProgress({ messages, busy: true, question: true })?.phase).toBe("question");
		expect(projectTaskProgress({ messages, busy: true, approval: true })?.phase).toBe("approval");
		expect(projectTaskProgress({ messages, busy: true, compacting: true })?.phase).toBe("compacting");
		expect(
			projectTaskProgress({ messages, busy: true, retry: { attempt: 1, maxAttempts: 3, errorMessage: "network" } })
				?.phase,
		).toBe("retrying");
		message.phase = "completed";
		expect(projectTaskProgress({ messages, busy: false })).toMatchObject({
			phase: "replyComplete",
			recovery: "history",
		});
	});
	it("treats manual compaction as active even when the previous turn is idle or failed", () => {
		for (const phase of ["completed", "failed"] as const) {
			const message = reply(phase);
			if (message.kind !== "agent") throw new Error("fixture");
			message.blocks.push({ type: "error", id: "old", kind: "network", text: "old failure" });
			expect(projectTaskProgress({ messages: [message], busy: false, compacting: true })).toEqual({
				phase: "compacting",
				running: true,
				recovery: null,
			});
		}
	});

	it("offers explicit recovery for a failed/stopped reply, but protects persistence failure and paused input queues", () => {
		const message = reply("failed");
		expect(projectTaskProgress({ messages: [message], busy: false })?.recovery).toBe("partial");
		expect(projectTaskProgress({ messages: [message], busy: false, queuePaused: true })?.recovery).toBeNull();
		if (message.kind !== "agent") throw new Error("fixture");
		message.blocks.push({
			type: "error",
			id: "error",
			text: "Cannot persist",
			kind: "unknown",
			details: { code: "TURN_PERSISTENCE" },
		});
		expect(projectTaskProgress({ messages: [message], busy: false })?.recovery).toBeNull();
		expect(projectTaskProgress({ messages: [reply()], busy: false })?.phase).toBe("stopped");
		expect(projectTaskProgress({ messages: [reply("aborted")], busy: false })?.phase).toBe("stopped");
	});
	it("does not revive an old failure when the user has started a new turn or opened an empty conversation", () => {
		const messages: ChatConversationItem[] = [
			reply("failed"),
			{
				kind: "user",
				role: "user",
				id: "next",
				turnId: "next",
				authorId: "user",
				deliveryPhase: "completed",
				text: "next",
			},
		];
		expect(projectTaskProgress({ messages, busy: true })).toMatchObject({ phase: "waiting", recovery: null });
		expect(projectTaskProgress({ messages, busy: false })).toBeNull();
		expect(projectTaskProgress({ messages: [], busy: false })).toBeNull();
	});
	it("distinguishes a terminal tool failure from an earlier error the assistant has already handled", () => {
		const message = reply("completed");
		if (message.kind !== "agent") throw new Error("fixture");
		message.blocks.push({ type: "tool_call", toolCallId: "tool", toolName: "bash", args: {}, status: "error" });
		expect(projectTaskProgress({ messages: [message], busy: false })).toMatchObject({
			phase: "failed",
			recovery: "partial",
		});
		message.blocks.push({
			type: "text",
			id: "handled",
			text: "Explained the failed check and completed the requested report.",
		});
		expect(projectTaskProgress({ messages: [message], busy: false })?.phase).toBe("replyComplete");
	});
	it.each(["length", "aborted", "error"])(
		"restores a partial %s answer and quotes only the visible ending",
		(stopReason) => {
			const messages = historyToChat([
				{
					role: "assistant",
					stopReason,
					content: [
						{ type: "thinking", thinking: "private" },
						{ type: "text", text: `begin${"🍎".repeat(239)}尾` },
					],
				},
			]);
			const answer = messages.at(-1);
			if (answer?.kind !== "agent") throw new Error("fixture");
			expect(projectTaskProgress({ messages, busy: false })?.recovery).toBe("partial");
			expect(continuationExcerpt(answer)).toBe(`${"🍎".repeat(239)}尾`);
		},
	);
	it("never borrows progress from a previous turn or from diagnostics and thinking", () => {
		const messages = historyToChat([
			{ role: "assistant", content: [{ type: "text", text: "Previous result" }] },
			{ role: "user", content: "new task" },
			{
				role: "assistant",
				stopReason: "error",
				errorMessage: "Offline",
				content: [
					{ type: "thinking", thinking: "planning" },
					{ type: "text", text: "  " },
				],
			},
		]);
		expect(projectTaskProgress({ messages, busy: false })?.recovery).toBe("retry");
	});
	it("recognizes interrupted tool execution but not an empty pending call", () => {
		const answer = reply("aborted");
		if (answer.kind !== "agent") throw new Error("fixture");
		const call = { type: "tool_call" as const, toolName: "write", toolCallId: "call", args: {} };
		answer.blocks = [{ ...call, status: "pending" }];
		expect(projectTaskProgress({ messages: [answer], busy: false })?.recovery).toBe("retry");
		answer.blocks[0] = { ...call, status: "cancelled", startedAt: 1 };
		expect(projectTaskProgress({ messages: [answer], busy: false })?.recovery).toBe("partial");
	});
});
