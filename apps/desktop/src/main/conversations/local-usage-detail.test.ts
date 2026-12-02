import { createAssistantMessage } from "@567agent/ai";
import type { HistoryEntry } from "@567agent/runtime-core";
import { expect, it } from "vitest";
import type { LocalUsageRow } from "../../shared/local-usage-log.js";
import { localUsageCallId, projectLocalUsageCallDetail } from "./local-usage-detail.js";

const session = "/local/session.jsonl";
const timestamp = 1732900000000;

function assistant(entryId?: string): Extract<HistoryEntry, { type: "message" }> {
	const message = createAssistantMessage(
		{ api: "openai-completions", provider: "openai", model: "test" },
		{ timestamp, stopReason: "toolUse" },
	);
	message.content = [
		{ type: "thinking", thinking: "private reasoning" },
		{ type: "toolCall", id: "tool-id", name: "tool-name", arguments: { secret: "private tool arguments" } },
		{ type: "text", text: `Reply ${entryId}\n\nNext paragraph` },
	];
	return { type: "message", entryId, message };
}

const row = (entry: Parameters<typeof localUsageCallId>[1], index?: number): LocalUsageRow => ({
	id: localUsageCallId(session, entry, index),
	sessionId: session,
	sessionName: "Fixture",
	model: "test",
	provider: "openai",
	timestamp,
	status: entry.type === "error" ? "error" : "success",
});

it("matches the saved call by entry, so same-time responses and tool output cannot cross turns", () => {
	const first = assistant("reply-1");
	const target = assistant("reply-2");
	const history: HistoryEntry[] = [
		{ type: "message", message: { role: "user", content: "Wrong turn", timestamp } },
		first,
		{ type: "message", message: { role: "user", content: "Right question\nwith formatting", timestamp } },
		target,
		{ type: "message", message: { role: "user", content: "Later question", timestamp } },
		assistant("reply-3"),
	];
	const detail = projectLocalUsageCallDetail(row(target), history);
	expect(detail).toEqual({
		userMessage: { text: "Right question\nwith formatting", truncated: false },
		reply: { text: "Reply reply-2\n\nNext paragraph", truncated: false },
		error: undefined,
	});
	expect(projectLocalUsageCallDetail(row(target), [first])).toBeNull();
	const withoutId = assistant();
	expect(projectLocalUsageCallDetail(row(withoutId, 0), [withoutId])).toBeNull();
});

it("limits the visible text and returns a redacted provider error without raw diagnostics", () => {
	const failure: HistoryEntry = {
		type: "error",
		origin: "provider",
		entryId: "error-1",
		message: "Request rejected. Authorization: Bearer fixture-private-credential",
		timestamp: new Date(timestamp).toISOString(),
		details: { responseBodyPreview: "fixture-private-body" },
	};
	const detail = projectLocalUsageCallDetail(row(failure), [
		{ type: "message", message: { role: "user", content: "a".repeat(40_000), timestamp } },
		failure,
	]);
	expect(detail?.userMessage).toMatchObject({ truncated: true });
	expect(detail?.userMessage?.text).toHaveLength(32 * 1024);
	expect(detail?.error).toContain("[REDACTED]");
	expect(JSON.stringify(detail)).not.toContain("fixture-private");
	expect(detail?.reply).toBeUndefined();
});
