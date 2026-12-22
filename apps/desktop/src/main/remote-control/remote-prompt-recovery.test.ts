import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RemotePromptLedger } from "./remote-prompt-ledger";
import { RemotePromptRecovery } from "./remote-prompt-recovery";

vi.mock("../logger.js", () => ({ getAppLogger: () => ({ warn: vi.fn() }) }));

const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("task recovery snapshots", () => {
	it("keeps admission and terminal receipts across eviction and restart without retaining message text", async () => {
		const root = await mkdtemp(join(tmpdir(), "remote-receipts-"));
		roots.push(root);
		const recovery = new RemotePromptRecovery(new RemotePromptLedger(root));
		const fingerprint = recovery.fingerprint({ text: "private prompt" });
		recovery.start("pending", "s", fingerprint);
		for (let index = 0; index < 17; index++) {
			const turnId = `done-${index}`;
			recovery.start(turnId, "s", fingerprint);
			recovery.record(turnId, { type: "delta", text: "private response" });
			recovery.record(turnId, { type: "state", payload: { state: "completed" } });
		}
		for (const instance of [recovery, new RemotePromptRecovery(new RemotePromptLedger(root))]) {
			expect(instance.read("done-0", "s")).toMatchObject({
				found: true,
				state: "completed",
				historyRequired: true,
				truncated: true,
				text: "",
			});
			expect(instance.read("done-0", "other")).toEqual({ found: false });
			expect(instance.findSession("done-0", fingerprint)).toBe("s");
			expect(() => instance.findSession("done-0", fingerprint, "other")).toThrow("different request");
			expect(() => instance.findSession("done-0", instance.fingerprint({ text: "different" }))).toThrow(
				"different request",
			);
		}
		const restarted = new RemotePromptRecovery(new RemotePromptLedger(root));
		expect(restarted.read("pending", "s")).toEqual({ found: false, accepted: true });
		expect(restarted.findSession("pending", fingerprint, "s")).toBe("s");
		expect(restarted.read("missing", "s")).toEqual({ found: false });
	});

	it("recovers text, tools, question and terminal state for the matching task only", () => {
		const recovery = new RemotePromptRecovery();
		recovery.start("t", "s", "fingerprint");
		recovery.record("t", { type: "delta", text: "Hello" });
		const readQuestion = vi.fn(() => ({ requestId: "q", questions: [] }));
		expect(recovery.read("t", "other", undefined, readQuestion)).toEqual({ found: false });
		expect(readQuestion).not.toHaveBeenCalled();
		expect(recovery.read("t", "s", undefined, readQuestion)).toMatchObject({
			text: "Hello",
			input: { requestId: "q" },
			truncated: false,
		});
		expect(recovery.read("t", "s")).toMatchObject({ input: null });
		recovery.record("t", { type: "state", payload: { state: "completed" } });
		expect(recovery.read("t", "s", undefined, readQuestion)).toMatchObject({ state: "completed", input: null });
		expect(readQuestion).toHaveBeenCalledOnce();
	});
	it("bounds the complete serialized frame including escaped text and all tools", () => {
		const recovery = new RemotePromptRecovery();
		recovery.start("t", "s", "fingerprint");
		recovery.record("t", { type: "delta", text: '\\"汉😀'.repeat(200_000) });
		for (let i = 0; i < 32; i++)
			recovery.record("t", {
				type: "tool",
				payload: { toolCallId: `tool-${i}`, detail: "x".repeat(8000), result: "y".repeat(8000) },
			});
		const response = recovery.read("t", "s", undefined, () => ({ requestId: "q", questions: [] }));
		expect(
			Buffer.byteLength(
				JSON.stringify({ type: "response", payload: response, eventCursor: { publisherId: "p", sequence: 3 } }),
			),
		).toBeLessThan(1_048_576);
		expect(response).toMatchObject({ truncated: true, input: { requestId: "q" } });
		recovery.record("t", { type: "state", payload: { state: "completed" } });
		expect(recovery.read("t", "s")).toMatchObject({ truncated: true, state: "completed" });
	});
});

it("recovers bounded public thinking independently from answer text", () => {
	const recovery = new RemotePromptRecovery();
	recovery.start("t", "s", "f");
	recovery.record("t", { type: "state", payload: { state: "thinking", text: "摘要" } });
	recovery.record("t", { type: "state", payload: { state: "thinking", text: "x".repeat(40_000) } });
	recovery.record("t", { type: "delta", text: "answer" });
	expect(recovery.read("t", "s")).toMatchObject({ text: "answer", thinking: `摘要${"x".repeat(31_998)}` });
});
