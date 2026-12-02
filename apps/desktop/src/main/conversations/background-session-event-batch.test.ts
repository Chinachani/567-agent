import type { SessionEvent } from "@567agent/runtime-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackgroundSessionEventBatch } from "./background-session-event-batch.js";

const base = { schemaVersion: 1, sessionId: "session", eventId: "event", timestamp: 0, source: "agent" } as const;
const delta = (sequence: number, text: string): SessionEvent => ({
	...base,
	type: "message.delta",
	sequence,
	delta: text,
});

describe("BackgroundSessionEventBatch", () => {
	afterEach(() => vi.useRealTimers());

	it("combines adjacent background deltas using the latest sequence and sends terminal events immediately", () => {
		vi.useFakeTimers();
		const send = vi.fn();
		const batch = new BackgroundSessionEventBatch(send);
		const terminal = { ...base, type: "session.lifecycle", phase: "agent_end", sequence: 3 } as const;
		batch.push(delta(1, "hello"), true);
		batch.push(delta(2, " world"), true);
		expect(send).not.toHaveBeenCalled();
		batch.push(terminal, true);
		expect(send.mock.calls).toEqual([[delta(2, "hello world")], [terminal]]);
		vi.runAllTimers();
		expect(send).toHaveBeenCalledTimes(2);
	});

	it("flushes on a timer, preserves foreground latency and clears a removed subscriber", () => {
		vi.useFakeTimers();
		const send = vi.fn();
		const batch = new BackgroundSessionEventBatch(send);
		batch.push(delta(1, "a"), true);
		vi.advanceTimersByTime(80);
		batch.push(delta(2, "b"), false);
		batch.push(delta(3, "c"), true);
		batch.dispose();
		vi.runAllTimers();
		expect(send.mock.calls).toEqual([[delta(1, "a")], [delta(2, "b")]]);
	});
});
