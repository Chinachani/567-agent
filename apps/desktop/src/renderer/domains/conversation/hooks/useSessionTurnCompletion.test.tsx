// @vitest-environment jsdom
import type { HistoryEntry, RuntimeTurnPromptOutcome, SessionEvent } from "@567agent/runtime-core";
import { act, renderHook, cleanup } from "@testing-library/react";
import { createConversationUserMessage } from "@shared/conversation";
import { activeSessionAtom, activeSessionStreamingAtom, chatMessagesAtom, lastTurnUsageAtom, retryProgressAtom } from "@shared/store/atoms";
import { bumpQueuedDispatchSeq } from "@shared/store/message-queue-atoms";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetStreamState } from "../services/chat-service";
import { useSessionEventController } from "./useSessionEventController";
import { useSessionMessageSender } from "./useSessionMessageSender";

vi.mock("@domains/project/hooks/useProjects", () => ({ useProjectActions: () => ({ loadSessions: async () => {}, ensureLocalSession: () => {} }) }));
vi.mock("@domains/plugins/runtime/plugin-events", () => ({ waitForPluginHostFirstReady: async () => {} }));
vi.mock("@shared/lib/app-monitor-events", () => ({ BUILTIN_KNOWLEDGE_RETRIEVAL_ACTION_ID: "knowledge", recordInputActionsUsed: () => {}, recordInputContextUsed: () => {} }));

function deferred<T>() {
 let resolve!: (value: T) => void;
 const promise = new Promise<T>((done) => { resolve = done; });
 return { promise, resolve };
}
const session = { runtimeId: "completion-test", cwd: "/workspace", sessionPath: "/sessions/test.jsonl" };
const store = getDefaultStore();
const prompt = vi.fn<() => Promise<RuntimeTurnPromptOutcome>>();
const getState = vi.fn(async () => ({ isStreaming: false }));
const getFullHistory = vi.fn<() => Promise<HistoryEntry[]>>();
let sequence = 0;
function event(fields: Record<string, unknown>): SessionEvent {
 return { schemaVersion: 1, channel: "runtime", source: "runtime-core", sessionId: session.runtimeId, eventId: String(++sequence), timestamp: 1000, ...fields } as SessionEvent;
}
function mount() {
 return renderHook(() => {
  const controller = useSessionEventController({ activeSessionRef: { current: session } });
  const sender = useSessionMessageSender({ bumpSuggestionToken: controller.bumpSuggestionToken });
  return { ...sender, handle: controller.createSessionEventHandler(session.runtimeId) };
 });
}
beforeEach(() => {
 vi.useFakeTimers();
 vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
 vi.clearAllMocks();
 resetStreamState();
 store.set(activeSessionAtom, session);
 store.set(activeSessionStreamingAtom, false);
 store.set(chatMessagesAtom, []);
 store.set(retryProgressAtom, null);
 getState.mockImplementation(async () => ({ isStreaming: false }));
 getFullHistory.mockImplementation(() => new Promise(() => {}));
 vi.stubGlobal("agent567", { session: { prompt, getState, getFullHistory, abort: vi.fn(async () => {}) }, config: { get: async () => ({}) }, api567: { refreshQuota: async () => {} } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); resetStreamState(); });

it.each(["completed", "cancelled", "failed"] as const)("settles a %s receipt when the terminal lifecycle event is lost", async (status) => {
 const receipt = deferred<RuntimeTurnPromptOutcome>();
 prompt.mockReturnValue(receipt.promise);
 const { result } = mount();
 let sending: ReturnType<typeof result.current.sendMessage>;
 await act(async () => { sending = result.current.sendMessage("first"); });
 act(() => {
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_start" }));
  result.current.handle(event({ type: "message.delta", delta: "partial answer" }));
 });
 await act(async () => {
  receipt.resolve({ status, turnId: "turn-1", ...(status === "failed" ? { error: { code: "AI_TRANSPORT_FAILED", message: "failed", origin: "provider", retryable: false } } : {}) });
  await sending;
  vi.advanceTimersByTime(100);
 });
 expect(store.get(activeSessionStreamingAtom)).toBe(false);
 expect(store.get(chatMessagesAtom).at(-1)).toMatchObject({ phase: status === "cancelled" ? "aborted" : status, text: "partial answer", endedAt: expect.any(Number) });
});

it.each(["completed", "cancelled", "failed"] as const)("an old %s receipt cannot stop the following turn", async (status) => {
 const receipt = deferred<RuntimeTurnPromptOutcome>();
 prompt.mockReturnValue(receipt.promise);
 const { result } = mount();
 let sending: ReturnType<typeof result.current.sendMessage>;
 await act(async () => { sending = result.current.sendMessage("first"); });
 act(() => result.current.handle(event({ type: "session.lifecycle", phase: "agent_start" })));
 await act(async () => { await result.current.abortMessage(); });
 act(() => {
  result.current.handle(event({ type: "session.lifecycle", phase: "aborted", timestamp: 2000 }));
  store.set(chatMessagesAtom, [...store.get(chatMessagesAtom), createConversationUserMessage({ id: "next-user", text: "next" })]);
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_start", timestamp: 3000 }));
 });
 getState.mockResolvedValue({ isStreaming: true });
 await act(async () => { receipt.resolve({ status }); await sending; });
 expect(store.get(activeSessionStreamingAtom)).toBe(true);
 expect(store.get(chatMessagesAtom).at(-1)).toMatchObject({ phase: "streaming", startedAt: 3000 });
});

it.each(["queued", "handled"] as const)("a %s receipt leaves a running task active", async (status) => {
 store.set(activeSessionStreamingAtom, true);
 prompt.mockResolvedValue({ status, queueItemId: "q" });
 const { result } = mount();
 await act(async () => { await result.current.sendMessage("queued input"); });
 expect(store.get(activeSessionStreamingAtom)).toBe(true);
 expect(getState).not.toHaveBeenCalled();
});

it("keeps a live task after a nonterminal error and long silence", () => {
 getState.mockResolvedValue({ isStreaming: true });
 const { result } = mount();
 act(() => {
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_start" }));
  result.current.handle(event({ type: "error", error: { code: "TEMPORARY", message: "temporary", origin: "tool", retryable: true } }));
  vi.advanceTimersByTime(3600_000);
 });
 expect(store.get(activeSessionStreamingAtom)).toBe(true);
});

it("does not overlap runtime state probes while the previous probe is pending", async () => {
 const state = deferred<{ isStreaming: boolean }>();
 getState.mockReturnValue(state.promise);
 const { result } = mount();
 act(() => result.current.handle(event({ type: "session.lifecycle", phase: "agent_start" })));

 await act(async () => {
  await vi.advanceTimersByTimeAsync(15_000);
 });

 expect(getState).toHaveBeenCalledTimes(1);
 state.resolve({ isStreaming: true });
 await act(async () => {});
});

it("recovers a stale busy state after the runtime has stopped without a terminal event", async () => {
 getState.mockResolvedValue({ isStreaming: false });
 getFullHistory.mockResolvedValue([]);
 const { result } = mount();
 act(() => result.current.handle(event({ type: "session.lifecycle", phase: "agent_start", timestamp: 1000 })));

 await act(async () => {
  await vi.advanceTimersByTimeAsync(10_000);
 });

 expect(getState).toHaveBeenCalledTimes(2);
 expect(store.get(activeSessionStreamingAtom)).toBe(false);
 expect(store.get(chatMessagesAtom).at(-1)).toMatchObject({
  phase: "aborted",
  endedAt: expect.any(Number),
 });
});

it("unblocks the session when the runtime stopped but history recovery fails", async () => {
 getState.mockResolvedValue({ isStreaming: false });
 getFullHistory.mockRejectedValue(new Error("history unavailable"));
 const { result } = mount();
 act(() => {
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_start", timestamp: 1000 }));
  result.current.handle(event({ type: "message.delta", delta: "partial answer" }));
 });

 await act(async () => {
  await vi.advanceTimersByTimeAsync(10_000);
 });

 expect(store.get(activeSessionStreamingAtom)).toBe(false);
 expect(store.get(chatMessagesAtom).at(-1)).toMatchObject({
  phase: "aborted",
  text: "partial answer",
  endedAt: expect.any(Number),
 });
});

it.each([false, true])("ignores old end history after another turn starts (queue=%s)", async (queued) => {
 const history = deferred<HistoryEntry[]>();
 getFullHistory.mockReturnValue(history.promise);
 const { result } = mount();
 act(() => {
  store.set(chatMessagesAtom, [createConversationUserMessage({ id: "u1", text: "first" })]);
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_start" }));
  result.current.handle(event({ type: "message.delta", delta: "first answer" }));
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_end", timestamp: 2000 }));
  if (queued) bumpQueuedDispatchSeq(session.runtimeId);
  store.set(chatMessagesAtom, [...store.get(chatMessagesAtom), createConversationUserMessage({ id: "u2", text: "second" })]);
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_start", timestamp: 3000 }));
  result.current.handle(event({ type: "message.delta", delta: "second answer" }));
  vi.advanceTimersByTime(100);
 });
 const before = store.get(chatMessagesAtom);
 await act(async () => { history.resolve([]); });
 expect(store.get(chatMessagesAtom)).toBe(before);
 expect(store.get(activeSessionStreamingAtom)).toBe(true);
});

it("uses the runtime clock for usage duration even when the renderer clock is far ahead", () => {
 const { result } = mount();
 act(() => {
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_start", timestamp: 1000 }));
  result.current.handle(event({ type: "usage.update", timestamp: 6000, input: 10, output: 50, contextWindow: 1000 }));
 });
 expect(store.get(lastTurnUsageAtom)).toEqual({ durationSeconds: 5, outputSpeed: 10 });
});

it("finalizes usage duration at the runtime turn end", () => {
 const { result } = mount();
 act(() => {
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_start", timestamp: 1000 }));
  result.current.handle(event({ type: "usage.update", timestamp: 6000, input: 10, output: 50, contextWindow: 1000 }));
  result.current.handle(event({ type: "session.lifecycle", phase: "agent_end", timestamp: 11_000 }));
 });

 expect(store.get(lastTurnUsageAtom)).toEqual({ durationSeconds: 10, outputSpeed: 10 });
});
