import type { AgentEvent } from "@567agent/agent-bridge";
import { expect, it } from "vitest";
import { ChatTurnBuffer } from "./chat-turn-buffer.js";

it("preserves ordered public output and tool chunks across interleaved calls", () => {
	const turn = new ChatTurnBuffer("first");
	const events: AgentEvent[] = [
		{ type: "thinking_delta", text: "review" },
		{ type: "tool_started", toolName: "read", callId: "a" },
		{ type: "tool_started", toolName: "list", callId: "b" },
		{ type: "tool_output", text: "fi", callId: "b" },
		{ type: "tool_output", text: "le", callId: "b" },
		{ type: "tool_output", text: "contents", callId: "a" },
		{ type: "text_delta", text: "done" },
		{ type: "completed", text: "done" },
	];
	for (const [index, event] of events.entries()) {
		turn.append({ sequence: index + 1, at: index, event });
	}
	turn.append({ sequence: 7, at: 8, event: { type: "text_delta", text: "duplicate" } });
	expect(turn.messages.map(({ role, text }) => [role, text])).toEqual([
		["thinking", "review"],
		["tool", "read"],
		["tool", "list\nfile"],
		["tool", "read\ncontents"],
		["assistant", "done"],
	]);
});

it("keeps a bounded tail and uses final-only replies", () => {
	const turn = new ChatTurnBuffer("second");
	for (let sequence = 1; sequence <= 300; sequence++) {
		turn.append({ sequence, at: sequence, event: { type: "tool_started", toolName: "read" } });
	}
	expect(turn.messages).toHaveLength(256);
	expect(turn.truncated).toBe(true);
	turn.append({ sequence: 301, at: 302, event: { type: "completed", text: `${"x".repeat(200_000)}end` } });
	expect(turn.messages).toHaveLength(1);
	expect(turn.messages[0].text).toHaveLength(128 * 1024);
	expect(turn.messages[0].text.endsWith("end")).toBe(true);
});

it("keeps the tool name when a later snapshot only carries status and output", () => {
	const turn = new ChatTurnBuffer("third");
	turn.append({ sequence: 1, at: 1, event: { type: "tool_started", toolName: "shell", callId: "call-1" } });
	turn.append({
		sequence: 2,
		at: 2,
		event: {
			type: "tool_output",
			text: "exit 0",
			callId: "call-1",
			snapshot: { toolStatus: "completed" },
		},
	});
	expect(turn.messages).toEqual([
		expect.objectContaining({ role: "tool", toolName: "shell", toolStatus: "completed", text: "exit 0" }),
	]);
});
