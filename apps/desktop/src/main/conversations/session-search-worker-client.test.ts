import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNAVAILABLE_RUNTIME_SESSION_ACCESS } from "../../shared/session-access.js";
import type { DesktopSessionSearchEvent, DesktopSessionSearchResult } from "../../shared/session-search.js";
import { SessionSearchWorkerClient } from "./session-search-worker-client.js";
import type { SessionSearchWorkerRequest } from "./session-search-worker-protocol.js";

type StartRequest = Extract<SessionSearchWorkerRequest, { type: "start" }>;

class FakeWorker extends EventEmitter {
	postMessage = vi.fn<(message: SessionSearchWorkerRequest) => void>();
	unref = vi.fn();
	terminate = vi.fn(async () => 0);

	starts(): StartRequest[] {
		return this.postMessage.mock.calls.flatMap(([message]) => (message.type === "start" ? [message] : []));
	}

	reply(request: StartRequest, event: Omit<DesktopSessionSearchEvent, "requestId">): void {
		this.emit("message", { ...event, requestId: request.requestId });
	}
}

const request: StartRequest = {
	type: "start",
	requestId: "one",
	request: { query: "x" },
	sources: [],
	roots: [],
};
const searchFailed: DesktopSessionSearchEvent = { requestId: "one", done: true, error: "search-failed" };
const result: DesktopSessionSearchResult = {
	session: {
		id: "fixture",
		path: "/fixture/sessions/fixture.jsonl",
		cwd: "/fixture",
		firstMessage: "fixture title",
		modifiedAt: 1,
		access: UNAVAILABLE_RUNTIME_SESSION_ACCESS,
	},
	sourceCwd: "/fixture",
	sourceKind: "project",
	match: { field: "assistantMessage", snippet: "already delivered" },
};

function createClient(...workers: FakeWorker[]) {
	const spawn = vi.fn(() => {
		const worker = workers.shift();
		if (!worker) throw new Error("spawn failed");
		return worker as unknown as Worker;
	});
	return { client: new SessionSearchWorkerClient(spawn), spawn };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("SessionSearchWorkerClient", () => {
	it("cancels one request without delivering late results and releases the idle worker", () => {
		const worker = new FakeWorker();
		const { client } = createClient(worker);
		const onEvent = vi.fn();
		const cancel = client.start(request, onEvent);
		const [sent] = worker.starts();
		cancel();
		cancel();
		worker.reply(sent, { done: true });
		expect(onEvent).not.toHaveBeenCalled();
		expect(worker.postMessage).toHaveBeenLastCalledWith({ type: "cancel", requestId: sent.requestId });
		vi.advanceTimersByTime(60_000);
		expect(worker.terminate).toHaveBeenCalledOnce();
	});

	it("retries an unanswered search with its original scope and only delivers replacement results", () => {
		const first = new FakeWorker();
		const second = new FakeWorker();
		const { client, spawn } = createClient(first, second);
		const onEvent = vi.fn();
		const search: StartRequest = {
			...request,
			request: { query: "fixture", projectCwd: "/fixture", limit: 4 },
			sources: [{ cwd: "/fixture", kind: "project" }],
			roots: [{ cwd: "/fixture", sessionDir: "/fixture/sessions" }],
		};
		const original = structuredClone(search);
		client.start(search, onEvent);
		const [sent] = first.starts();
		search.sources.push({ cwd: "/other", kind: "project" });
		search.roots.push({ cwd: "/other", sessionDir: "/other/sessions" });
		vi.advanceTimersByTime(60_000);
		expect(first.terminate).not.toHaveBeenCalled();

		first.emit("error", new Error("worker failed"));
		first.emit("exit", 1);
		vi.advanceTimersByTime(249);
		expect(spawn).toHaveBeenCalledOnce();
		vi.advanceTimersByTime(1);
		expect(spawn).toHaveBeenCalledTimes(2);
		const [retried] = second.starts();
		expect({ ...retried, requestId: "one" }).toEqual(original);
		first.reply(sent, { done: true, error: "search-failed" });
		expect(onEvent).not.toHaveBeenCalled();

		second.reply(retried, { done: false, results: [result] });
		second.reply(retried, { done: true });
		expect(onEvent.mock.calls).toEqual([
			[{ requestId: "one", done: false, results: [result] }],
			[{ requestId: "one", done: true }],
		]);
		vi.advanceTimersByTime(60_000);
		expect(second.terminate).toHaveBeenCalledOnce();
	});

	it("retries only unanswered searches when a shared worker crashes after delivering a hit", () => {
		const first = new FakeWorker();
		const second = new FakeWorker();
		const { client, spawn } = createClient(first, second);
		const answered = vi.fn();
		const unanswered = vi.fn();
		client.start(request, answered);
		client.start({ ...request, requestId: "two" }, unanswered);
		const [firstRequest, secondRequest] = first.starts();
		first.reply(firstRequest, { done: false, results: [result] });
		first.reply(secondRequest, { done: false, results: [] });
		first.emit("exit", 1);
		vi.advanceTimersByTime(250);

		expect(answered.mock.calls).toEqual([[{ requestId: "one", done: false, results: [result] }], [searchFailed]]);
		expect(spawn).toHaveBeenCalledTimes(2);
		expect(second.starts()).toEqual([secondRequest]);
		second.reply(secondRequest, { done: true });
		expect(unanswered.mock.calls).toEqual([
			[{ requestId: "two", done: false, results: [] }],
			[{ requestId: "two", done: true }],
		]);
	});

	it("finishes a search once after the replacement crashes, then lets a new search start", () => {
		const first = new FakeWorker();
		const second = new FakeWorker();
		const third = new FakeWorker();
		const { client, spawn } = createClient(first, second, third);
		const onEvent = vi.fn();
		client.start(request, onEvent);
		first.emit("exit", 1);
		vi.advanceTimersByTime(250);
		second.emit("error", new Error("replacement failed"));
		second.emit("exit", 1);
		vi.advanceTimersByTime(60_000);
		expect(spawn).toHaveBeenCalledTimes(2);
		expect(onEvent).toHaveBeenCalledExactlyOnceWith(searchFailed);

		const later = vi.fn();
		client.start(request, later);
		third.reply(third.starts()[0], { done: true });
		expect(later).toHaveBeenCalledExactlyOnceWith({ requestId: "one", done: true });
	});

	it("does not respawn when the interrupted search is canceled before recovery", () => {
		const first = new FakeWorker();
		const { client, spawn } = createClient(first);
		const onEvent = vi.fn();
		const cancel = client.start(request, onEvent);
		first.emit("error", new Error("worker failed"));
		cancel();
		vi.advanceTimersByTime(60_000);
		expect(spawn).toHaveBeenCalledOnce();
		expect(onEvent).not.toHaveBeenCalled();
	});

	it("cancels a replay and ignores late results even when a new search reuses the public id", () => {
		const first = new FakeWorker();
		const second = new FakeWorker();
		const { client } = createClient(first, second);
		const onEvent = vi.fn();
		const cancel = client.start(request, onEvent);
		first.emit("exit", 1);
		vi.advanceTimersByTime(250);
		const [retried] = second.starts();
		cancel();
		expect(second.postMessage).toHaveBeenLastCalledWith({ type: "cancel", requestId: retried.requestId });

		const later = vi.fn();
		client.start(request, later);
		const [, fresh] = second.starts();
		cancel();
		second.reply(retried, { done: true, results: [result] });
		expect(onEvent).not.toHaveBeenCalled();
		expect(later).not.toHaveBeenCalled();
		second.reply(fresh, { done: true });
		expect(later).toHaveBeenCalledExactlyOnceWith({ requestId: "one", done: true });
	});

	it.each(["before the crash", "before recovery"])("does not replay scope invalidated %s", (when) => {
		const first = new FakeWorker();
		const { client, spawn } = createClient(first);
		const onEvent = vi.fn();
		client.start(request, onEvent);
		if (when === "before the crash") {
			client.invalidate();
			expect(first.postMessage).toHaveBeenLastCalledWith({ type: "invalidate" });
		}
		first.emit("exit", 1);
		if (when === "before recovery") client.invalidate();
		vi.advanceTimersByTime(250);
		expect(spawn).toHaveBeenCalledOnce();
		expect(onEvent).toHaveBeenCalledExactlyOnceWith(searchFailed);
	});

	it("does not replay an old scope into a worker started for a newer search", () => {
		const first = new FakeWorker();
		const second = new FakeWorker();
		const { client, spawn } = createClient(first, second);
		const oldSearch = vi.fn();
		const newSearch = vi.fn();
		client.start(request, oldSearch);
		first.emit("exit", 1);
		client.start({ ...request, roots: [{ cwd: "/new", sessionDir: "/new/sessions" }], requestId: "new" }, newSearch);
		vi.advanceTimersByTime(250);

		expect(spawn).toHaveBeenCalledTimes(2);
		expect(second.starts()).toHaveLength(1);
		expect(oldSearch).toHaveBeenCalledExactlyOnceWith(searchFailed);
		second.reply(second.starts()[0], { done: true });
		expect(newSearch).toHaveBeenCalledExactlyOnceWith({ requestId: "new", done: true });
	});

	it("replays only the current catalog roots when shared worker scope changes before the crash", () => {
		const first = new FakeWorker();
		const second = new FakeWorker();
		const { client } = createClient(first, second);
		const oldSearch = vi.fn();
		const newSearch = vi.fn();
		client.start(request, oldSearch);
		client.start({ ...request, roots: [{ cwd: "/new", sessionDir: "/new/sessions" }], requestId: "new" }, newSearch);
		first.emit("exit", 1);
		vi.advanceTimersByTime(250);

		expect(second.starts()).toEqual([first.starts()[1]]);
		expect(oldSearch).toHaveBeenCalledExactlyOnceWith(searchFailed);
		second.reply(second.starts()[0], { done: true });
		expect(newSearch).toHaveBeenCalledExactlyOnceWith({ requestId: "new", done: true });
	});

	it("fails all interrupted searches after one shared replacement spawn fails", () => {
		const first = new FakeWorker();
		const { client, spawn } = createClient(first);
		const one = vi.fn();
		const two = vi.fn();
		client.start(request, one);
		client.start({ ...request, requestId: "two" }, two);
		first.emit("exit", 1);
		vi.advanceTimersByTime(250);
		expect(spawn).toHaveBeenCalledTimes(2);
		expect(one).toHaveBeenCalledExactlyOnceWith(searchFailed);
		expect(two).toHaveBeenCalledExactlyOnceWith({ ...searchFailed, requestId: "two" });
	});

	it.each(["initial start", "recovery"])("does not retain a subscription when postMessage fails during %s", (when) => {
		const first = new FakeWorker();
		const replacement = new FakeWorker();
		const { client } = createClient(first, replacement);
		const worker = when === "initial start" ? first : replacement;
		worker.postMessage.mockImplementation(() => {
			throw new Error("post failed");
		});
		const onEvent = vi.fn();
		if (when === "initial start") {
			expect(() => client.start(request, onEvent)).toThrow("post failed");
		} else {
			client.start(request, onEvent);
			first.emit("exit", 1);
			vi.advanceTimersByTime(250);
		}
		worker.reply(worker.starts()[0], { done: true });
		expect(onEvent.mock.calls).toEqual(when === "initial start" ? [] : [[searchFailed]]);
		vi.advanceTimersByTime(60_000);
		expect(worker.terminate).toHaveBeenCalledOnce();
	});
});
