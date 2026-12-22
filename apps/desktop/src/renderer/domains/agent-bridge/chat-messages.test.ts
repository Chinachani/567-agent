import type { AgentHistoryMessage } from "@567agent/agent-bridge";
import { expect, it } from "vitest";
import type { DesktopAgentChatStatus, DesktopAgentDelivery } from "@/shared/agent-bridge-ipc";
import { chatMessages } from "./chat-messages";

function block(role: AgentHistoryMessage["role"], text: string, turnId = "t1"): AgentHistoryMessage {
	return { role, text, turnId };
}

const prompt = block("user", "继续");

it("updates replayed tools with live completion and preserves completion on reopening", () => {
	const pending: AgentHistoryMessage = {
		role: "tool",
		text: "Reading file",
		callId: "read-1",
		toolName: "read_file",
		toolStatus: "pending",
		turnId: "t1",
	};
	const completed: AgentHistoryMessage = {
		...pending,
		text: "File contents",
		toolStatus: "completed",
		toolName: undefined,
	};
	const rows = chatMessages([prompt, pending], turn([completed]), false);
	expect(rows).toHaveLength(2);
	expect(rows[1]).toMatchObject({ text: "File contents", toolName: "read_file", toolStatus: "completed" });
	expect(chatMessages(rows, turn([pending]), false)[1]).toMatchObject({
		text: "File contents",
		toolStatus: "completed",
		toolName: "read_file",
	});
});

function turn(messages: AgentHistoryMessage[], overrides: Partial<DesktopAgentDelivery> = {}): DesktopAgentChatStatus {
	return {
		delivery: {
			requestId: "req",
			prompt: "继续",
			codexTurnId: "t1",
			updatedAt: 10,
			status: "completed",
			...overrides,
		},
		truncated: false,
		messages,
	};
}

it("keeps identical prompts and answers in different native turns", () => {
	const history = [block("user", "继续", "t0"), block("assistant", "完成", "t0")];
	const status = turn([], { text: "完成" });
	const rows = chatMessages(history, status, false);
	expect(rows.map(({ turnId }) => turnId)).toEqual(["t0", "t0", "t1", "t1"]);
	expect(chatMessages(rows, status, false)).toEqual(rows);
	expect(chatMessages(rows, turn([], { codexTurnId: "t0", text: "旧答复" }), false)).toEqual(rows);
});

it("preserves earlier tools, repeated results and public summaries when the stream starts late", () => {
	const check = block("tool", "check");
	const summary = block("thinking", "计划");
	const history = [prompt, summary, check, check, block("thinking", "复核"), block("assistant", "完")];
	const status = turn([check, block("thinking", "复核"), block("assistant", "完成")], {
		model: "m",
		usage: { totalTokens: 42 },
	});
	const rows = chatMessages(history, status, false);
	expect(rows.map(({ text }) => text)).toEqual(["继续", "计划", "check", "check", "复核", "完成"]);
	expect(rows.at(-1)).toMatchObject({ model: "m", usage: { totalTokens: 42 } });
});

it("retains distinct streamed tool calls in a truncated native turn", () => {
	const history = [block("tool", "git status\nclean"), block("assistant", "完成")];
	const status = turn([block("tool", "commandExecution\nclean"), block("tool", "test"), block("assistant", "完成")]);
	expect(chatMessages(history, status, false).map(({ text }) => text)).toEqual([
		"继续",
		"git status\nclean",
		"test",
		"完成",
	]);
});

it("completes a split stream once and keeps a separate final reply after a tool", () => {
	const stream = [block("assistant", "检查"), block("tool", "test"), block("assistant", "成")];
	for (const text of ["检查成功", "成功"]) {
		expect(chatMessages([], turn(stream, { text }), true).map((item) => item.text)).toEqual([
			"继续",
			"检查",
			"test",
			"成功",
		]);
	}
	expect(chatMessages([], turn(stream.slice(0, 2), { text: "另一个答复" }), true).map((item) => item.text)).toEqual([
		"继续",
		"检查",
		"test",
		"另一个答复",
	]);
});

it("leaves newer legacy history and failures without output alone", () => {
	const history = [{ ...prompt, turnId: undefined, at: 20 }];
	expect(chatMessages(history, turn([], { codexTurnId: undefined, text: "旧回复" }), false)).toBe(history);
	expect(chatMessages(history, turn([], { status: "failed" }), true)).toBe(history);
});

it("keeps a final-only reply after a tool even when the reply includes the preceding text", () => {
	const plan = block("assistant", "检查");
	const tool = block("tool", "test");
	const status = turn([plan, tool], { text: "检查完成" });
	expect(chatMessages([], status, true).map((item) => item.text)).toEqual(["继续", "检查", "test", "完成"]);
	expect(chatMessages([prompt, plan, tool], turn([], { text: "完成" }), false).map((item) => item.text)).toEqual([
		"继续",
		"检查",
		"test",
		"完成",
	]);
});
