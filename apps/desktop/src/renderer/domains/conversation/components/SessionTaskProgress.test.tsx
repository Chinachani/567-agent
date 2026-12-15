// @vitest-environment jsdom

import { ConfirmDialog } from "@shared/components/ui/confirm-dialog";
import { initI18n } from "@shared/i18n";
import {
	activeSessionAtom,
	activeSessionStreamingAtom,
	batchProjectsAtom,
	chatMessagesAtom,
	confirmDialogAtom,
	goalStateBySessionAtom,
	inputValueAtom,
	isCompactingAtom,
	isReloadingMcpAtom,
	mentionedFilesAtom,
	pendingMessageEditAtom,
	pendingPlanReviewsAtom,
	pendingQuestionsAtom,
	pendingScrollToEntryAtom,
	pendingSessionSendAtom,
	promptAttachmentAtom,
	retryProgressAtom,
	sandboxPermissionDrawerAtom,
	sendMessageFnRef,
} from "@shared/store/atoms";
import { dismissToast, toastsAtom } from "@shared/store/toast-atoms";
import { messageQueueBySessionAtom, messageQueuePausedBySessionAtom } from "@shared/store/message-queue-atoms";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import i18n from "i18next";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSessionMessageSender } from "../hooks/useSessionMessageSender";
import {
	appendError,
	appendTextDelta,
	finishAssistantTurn,
	fullHistoryToChat,
	historyToChat,
	resetStreamState,
	startAssistantTurn,
} from "../services/chat-service";
import { SessionTaskProgress } from "./SessionTaskProgress";

vi.mock("@domains/plugins/runtime/plugin-events", () => ({ waitForPluginHostFirstReady: async () => undefined }));
vi.mock("@domains/project/hooks/useProjects", () => ({
	useProjectActions: () => ({ loadSessions: async () => undefined, ensureLocalSession: vi.fn() }),
}));

const store = getDefaultStore();
const resume = vi.fn(async () => {});
const session = { runtimeId: "runtime", cwd: "/workspace", sessionPath: "/session.jsonl" };
beforeEach(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
	resume.mockReset();
	resume.mockResolvedValue(undefined);
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { session: { continue: resume, resumeGoal: vi.fn() } },
	});
	store.set(activeSessionAtom, session);
	store.set(activeSessionStreamingAtom, false);
	store.set(batchProjectsAtom, []);
	store.set(chatMessagesAtom, [
		{
			kind: "agent",
			role: "assistant",
			id: "reply",
			entryId: "entry",
			turnId: "turn",
			authorId: "agent",
			phase: "failed",
			blocks: [{ type: "error", id: "error", kind: "network", text: "Connection closed" }],
		},
	]);
	store.set(goalStateBySessionAtom, {});
	store.set(sandboxPermissionDrawerAtom, null);
	store.set(confirmDialogAtom, null);
	store.set(isCompactingAtom, false);
	store.set(retryProgressAtom, null);
	store.set(pendingSessionSendAtom, null);
	store.set(pendingMessageEditAtom, null);
	store.set(promptAttachmentAtom, null);
	store.set(mentionedFilesAtom, []);
	store.set(isReloadingMcpAtom, false);
	store.set(pendingQuestionsAtom, {});
	store.set(pendingPlanReviewsAtom, {});
	store.set(messageQueuePausedBySessionAtom, new Map());
	store.set(messageQueueBySessionAtom, new Map());
	store.set(inputValueAtom, "My unsent draft");
});
afterEach(() => {
	cleanup();
	resetStreamState();
	sendMessageFnRef.current = null;
	for (const toast of store.get(toastsAtom)) dismissToast(toast.id);
	vi.restoreAllMocks();
});

function mountSender() {
	const prompt = vi.fn(async () => ({ status: "completed" as const }));
	Object.assign(window.agent567.session, { prompt });
	const sender = renderHook(() => useSessionMessageSender({ bumpSuggestionToken: vi.fn() }));
	sendMessageFnRef.current = sender.result.current.sendMessage;
	return prompt;
}

it("offers only retry for a failed reply with no progress, keeping history and the unsent draft", async () => {
	render(
		<>
			<SessionTaskProgress />
			<ConfirmDialog />
		</>,
	);
	expect(screen.getByRole("status").textContent).toContain("本轮未完成");
	fireEvent.click(screen.getByRole("button", { name: "查看原因" }));
	expect(store.get(pendingScrollToEntryAtom)).toEqual({ entryId: "entry" });
	expect(screen.queryByRole("button", { name: "继续" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "重试" }));
	expect(await screen.findByText("重试本轮？")).toBeTruthy();
	expect(resume).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "确认重试" }));
	await waitFor(() => expect(resume).toHaveBeenCalledWith("runtime"));
	expect(resume).toHaveBeenCalledTimes(1);
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
	expect(store.get(chatMessagesAtom)[0].id).toBe("reply");
});

it("continues a partial reply through the normal sender exactly once without consuming draft attachments", async () => {
	const history = historyToChat([
		{ role: "user", content: "original request" },
		{ role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "already written" }] },
	]);
	const attachment = { ownerPluginId: "test", id: "next", label: "next", instructions: ["draft only"] };
	const files = [{ path: "/draft.md", isDirectory: false, name: "draft.md", sizeBytes: 1 }];
	store.set(chatMessagesAtom, history);
	store.set(promptAttachmentAtom, attachment);
	store.set(mentionedFilesAtom, files);
	const prompt = mountSender();
	render(<SessionTaskProgress />);
	expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "继续" }));
	const confirmation = store.get(confirmDialogAtom);
	expect(prompt).not.toHaveBeenCalled();
	act(() => {
		confirmation?.onConfirm(false);
		confirmation?.onConfirm(false);
	});
	expect(screen.getByRole("button", { name: "正在继续…" }).hasAttribute("disabled")).toBe(true);
	await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
	expect(prompt).toHaveBeenCalledWith(
		"runtime",
		expect.objectContaining({ text: expect.stringContaining("already written") }),
		undefined,
	);
	expect(JSON.stringify(prompt.mock.calls)).not.toMatch(/original request|draft only|draft\.md|My unsent draft/);
	expect(resume).not.toHaveBeenCalled();
	expect(store.get(chatMessagesAtom)).toEqual([
		...history,
		expect.objectContaining({ kind: "user", mentionedFiles: [] }),
	]);
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
	expect(store.get(promptAttachmentAtom)).toBe(attachment);
	expect(store.get(mentionedFilesAtom)).toBe(files);
	expect(screen.queryByRole("button", { name: "继续" })).toBeNull();
});

it.each(["live", "restored"])("continues a %s tool round limit pause as one new request", async (source) => {
	const message = "Agent run ended with status: max_tool_rounds";
	const history = fullHistoryToChat([
		{ type: "message", message: { role: "user", content: "original request", timestamp: 1 } },
		{
			type: "error",
			entryId: "limit",
			turnId: "turn",
			code: "turn_failed",
			origin: "runtime",
			retryable: false,
			message,
			timestamp: "2026-12-01T00:00:00Z",
		},
	]);
	if (source === "live") {
		const started = startAssistantTurn(history.slice(0, 1), 2);
		const failed = appendError(appendTextDelta(started, "partial summary"), message, undefined, "turn", {
			code: "turn_failed",
			origin: "runtime",
		});
		store.set(chatMessagesAtom, finishAssistantTurn(failed, 3));
		resetStreamState();
	} else {
		store.set(chatMessagesAtom, history);
	}
	const prompt = mountSender();
	render(
		<>
			<SessionTaskProgress />
			<ConfirmDialog />
		</>,
	);
	expect(screen.getByText(/工具调用轮数上限/)).toBeTruthy();
	expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
	act(() => store.set(pendingQuestionsAtom, { runtime: { requestId: "q", sessionId: "runtime", questions: [] } }));
	expect(screen.queryByText(/工具调用轮数上限/)).toBeNull();
	expect(screen.queryByRole("button", { name: "继续" })).toBeNull();
	expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
	act(() => store.set(pendingQuestionsAtom, {}));
	fireEvent.click(screen.getByRole("button", { name: "继续" }));
	fireEvent.click(await screen.findByRole("button", { name: "确认继续" }));
	await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
	expect(prompt).toHaveBeenCalledWith(
		"runtime",
		expect.objectContaining({ text: expect.stringContaining("沿用已有工具结果") }),
		undefined,
	);
	expect(JSON.stringify(prompt.mock.calls)).not.toMatch(/original request|max_tool_rounds|streamingBehavior/);
	if (source === "live") expect(JSON.stringify(prompt.mock.calls)).toContain("partial summary");
	expect(resume).not.toHaveBeenCalled();
	act(() => {
		const started = startAssistantTurn(store.get(chatMessagesAtom), 4);
		store.set(chatMessagesAtom, finishAssistantTurn(appendTextDelta(started, "remaining work"), 5));
	});
	expect(store.get(chatMessagesAtom).map((item) => item.kind)).toEqual(["user", "agent", "user", "agent"]);
	expect(screen.queryByText(/工具调用轮数上限/)).toBeNull();
	expect(screen.getByRole("button", { name: "从历史继续" })).toBeTruthy();
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
});

it("keeps the retry path for a partial reply and prevents a second action across remounts", async () => {
	const history = historyToChat([{ role: "assistant", stopReason: "length", content: [{ type: "text", text: "half" }] }]);
	store.set(chatMessagesAtom, history);
	const prompt = mountSender();
	const view = render(<SessionTaskProgress />);
	fireEvent.click(screen.getByRole("button", { name: "重试" }));
	act(() => store.get(confirmDialogAtom)?.onConfirm(false));
	view.unmount();
	render(<SessionTaskProgress />);
	expect(screen.getByRole("button", { name: "继续" }).hasAttribute("disabled")).toBe(true);
	expect(screen.getByRole("button", { name: "正在重试…" }).hasAttribute("disabled")).toBe(true);
	await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
	expect(prompt).not.toHaveBeenCalled();
	expect(store.get(chatMessagesAtom)).toBe(history);
});

it("continues a paused batch through its scheduler without a second prompt or a failure toast", async () => {
	store.set(batchProjectsAtom, [{
		id: "project",
		name: "Batch",
		prompt: "task",
		concurrency: 1,
		createdAt: 1,
		updatedAt: 1,
		tasks: [{
			id: "task",
			name: "Task",
			cwd: session.cwd,
			sourcePath: "/task",
			sessionId: session.runtimeId,
			status: "paused",
			createdAt: 1,
			updatedAt: 1,
		}],
	}]);
	const resumeTaskWithText = vi.fn(async () => undefined);
	Object.assign(window.agent567, { batchTasks: { resumeTaskWithText } });
	store.set(chatMessagesAtom, historyToChat([
		{ role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "partial" }] },
	]));
	const prompt = mountSender();
	render(<SessionTaskProgress />);
	fireEvent.click(screen.getByRole("button", { name: "继续" }));
	act(() => store.get(confirmDialogAtom)?.onConfirm(false));
	await waitFor(() => expect(resumeTaskWithText).toHaveBeenCalledWith("project", "task", expect.stringContaining("partial")));
	expect(prompt).not.toHaveBeenCalled();
	expect(store.get(toastsAtom)).toHaveLength(0);
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
});

it("uses tool history without resending tool arguments, results or diagnostics", async () => {
	const send = vi.fn(async () => ({ status: "sent" as const }));
	sendMessageFnRef.current = send;
	store.set(chatMessagesAtom, historyToChat([
		{ role: "assistant", content: [{ type: "toolCall", id: "call", name: "write", arguments: { path: "private" } }] },
		{ role: "toolResult", toolCallId: "call", content: "sensitive output" },
		{ role: "assistant", stopReason: "error", errorMessage: "offline", content: [] },
	]));
	render(
		<>
			<SessionTaskProgress />
			<ConfirmDialog />
		</>,
	);
	fireEvent.click(screen.getByRole("button", { name: "继续" }));
	fireEvent.click(await screen.findByRole("button", { name: "确认继续" }));
	await waitFor(() =>
		expect(send).toHaveBeenCalledWith(expect.stringContaining("沿用已有工具结果"), { source: "continuation" }),
	);
	expect(JSON.stringify(send.mock.calls)).not.toMatch(/private|sensitive output|offline/);
});

it.each(["running", "editing", "changed reply", "auto retry"])("rejects stale continuation when %s", (change) => {
	const send = vi.fn(async () => ({ status: "sent" as const }));
	sendMessageFnRef.current = send;
	const messages = historyToChat([
		{ role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "partial" }] },
	]);
	store.set(chatMessagesAtom, messages);
	render(<SessionTaskProgress />);
	fireEvent.click(screen.getByRole("button", { name: "继续" }));
	const confirmation = store.get(confirmDialogAtom);
	act(() => {
		if (change === "running") store.set(activeSessionStreamingAtom, true);
		if (change === "editing") store.set(pendingMessageEditAtom, { entryId: "user" });
		if (change === "auto retry") store.set(retryProgressAtom, { attempt: 1, maxAttempts: 2, errorMessage: "offline" });
		if (change === "changed reply") {
			store.set(chatMessagesAtom, historyToChat([
				{ role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "different" }] },
			]));
		}
		confirmation?.onConfirm(false);
	});
	expect(store.get(toastsAtom).some((toast) => toast.message.includes("状态已变化"))).toBe(true);
	expect(send).not.toHaveBeenCalled();
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
});

it("rejects a confirmation belonging to a conversation that has since changed", async () => {
	render(<SessionTaskProgress />);
	fireEvent.click(screen.getByRole("button", { name: "重试" }));
	const confirmation = store.get(confirmDialogAtom);
	act(() => store.set(activeSessionAtom, { ...session, runtimeId: "other", sessionPath: "/other.jsonl" }));
	await act(async () => confirmation?.onConfirm(false));
	expect(resume).not.toHaveBeenCalled();
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
});

it("deduplicates repeated confirmations and keeps a failed recovery available", async () => {
	let reject: (reason: Error) => void = () => {};
	resume.mockImplementation(
		() =>
			new Promise<void>((_resolve, rejectPromise) => {
				reject = rejectPromise;
			}),
	);
	render(<SessionTaskProgress />);
	fireEvent.click(screen.getByRole("button", { name: "重试" }));
	const confirmation = store.get(confirmDialogAtom);
	act(() => {
		confirmation?.onConfirm(false);
		confirmation?.onConfirm(false);
	});
	await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
	await act(async () => reject(new Error("offline")));
	await waitFor(() => expect(screen.getByRole("button", { name: "重试" }).hasAttribute("disabled")).toBe(false));
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
});

it("shows live compaction and waiting-for-answer states and removes them when stopped", () => {
	act(() => store.set(activeSessionStreamingAtom, true));
	render(<SessionTaskProgress />);
	act(() => store.set(isCompactingAtom, true));
	expect(screen.getByRole("status").textContent).toContain("正在整理上下文");
	const grant = {
		requestId: "grant",
		runtimeId: "other",
		title: "Permission",
		message: "Allow write?",
		onConfirm: () => {},
		onCancel: () => {},
	};
	act(() => store.set(sandboxPermissionDrawerAtom, grant));
	expect(screen.getByRole("status").textContent).toContain("正在整理上下文");
	act(() => store.set(sandboxPermissionDrawerAtom, { ...grant, runtimeId: "runtime" }));
	expect(screen.getByRole("status").textContent).toContain("等待工具授权");
	act(() => store.set(sandboxPermissionDrawerAtom, null));
	act(() =>
		store.set(pendingQuestionsAtom, { runtime: { requestId: "question", sessionId: "runtime", questions: [] } }),
	);
	expect(screen.getByRole("status").textContent).toContain("等待你的回答");
	act(() => {
		store.set(pendingQuestionsAtom, {});
		store.set(isCompactingAtom, false);
		store.set(activeSessionStreamingAtom, false);
	});
	expect(screen.getByRole("status").textContent).toContain("本轮未完成");
});

it("offers an explicit continuation after a completed reply without labeling it verified task success", async () => {
	act(() =>
		store.set(chatMessagesAtom, [
			{
				kind: "agent",
				role: "assistant",
				id: "done",
				turnId: "turn",
				authorId: "agent",
				phase: "completed",
				blocks: [{ type: "text", id: "text", text: "Done" }],
			},
		]),
	);
	render(<SessionTaskProgress />);
	expect(screen.queryByRole("status")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "从历史继续" }));
	expect(resume).not.toHaveBeenCalled();
	act(() => store.get(confirmDialogAtom)?.onConfirm(false));
	await waitFor(() => expect(resume).toHaveBeenCalledWith("runtime"));
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
	expect(store.get(chatMessagesAtom)[0].id).toBe("done");
});
it("respects queued input, but an empty paused queue does not prevent continuing", () => {
	act(() => store.set(messageQueuePausedBySessionAtom, new Map([["runtime", true]])));
	render(<SessionTaskProgress />);
	expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
	act(() =>
		store.set(
			messageQueueBySessionAtom,
			new Map([["runtime", [{ id: "queued", displayText: "next", behavior: "followUp", kind: "message" }]]]),
		),
	);
	expect(screen.getByRole("status").textContent).toContain("排队输入已暂停");
	expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
});
it("resumes a restored goal through its existing goal controller", async () => {
	const goal = {
		goalId: "goal",
		objective: "Finish the report",
		status: "paused" as const,
		tokensUsed: 10,
		timeUsedSeconds: 1,
		continuationCount: 1,
		createdAt: "2026-10-28T00:00:00Z",
		updatedAt: "2026-10-28T00:00:00Z",
	};
	const resumeGoal = vi.fn(async () => ({ ...goal, status: "active" as const }));
	window.agent567.session.resumeGoal = resumeGoal;
	act(() => store.set(goalStateBySessionAtom, { runtime: goal }));
	render(<SessionTaskProgress />);
	fireEvent.click(screen.getByRole("button", { name: "从历史继续" }));
	act(() => store.get(confirmDialogAtom)?.onConfirm(false));
	await waitFor(() => expect(resumeGoal).toHaveBeenCalledWith("runtime", "goal"));
	expect(resume).not.toHaveBeenCalled();
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
});

it.each(["history", "question", "compaction"])(
	"notifies when %s changes after confirmation but before the next paint",
	async (change) => {
		const frames: FrameRequestCallback[] = [];
		vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			frames.push(cb);
			return frames.length;
		});
		render(<SessionTaskProgress />);
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		act(() => store.get(confirmDialogAtom)?.onConfirm(false));
		expect(resume).not.toHaveBeenCalled();
		act(() => {
			if (change === "history") store.set(chatMessagesAtom, []);
			else if (change === "compaction") store.set(isCompactingAtom, true);
			else
				store.set(pendingQuestionsAtom, {
					runtime: { requestId: "late-question", sessionId: "runtime", questions: [] },
				});
		});
		await act(async () => {
			while (frames.length) frames.shift()?.(0);
		});
		await waitFor(() =>
			expect(store.get(toastsAtom).some((toast) => toast.message === "当前会话或任务状态已变化，请重新确认。")).toBe(
				true,
			),
		);
		expect(resume).not.toHaveBeenCalled();
	},
);
it("keeps stop on the composer and omits a duplicate action from live task information", () => {
	act(() => store.set(activeSessionStreamingAtom, true));
	render(<SessionTaskProgress />);
	expect(screen.getByRole("status")).toBeTruthy();
	expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
});

it("leaves ordinary first-token waiting in the message stream, but surfaces retry and user intervention", () => {
	act(() => {
		store.set(activeSessionStreamingAtom, true);
		store.set(chatMessagesAtom, [
			{
				kind: "agent",
				role: "assistant",
				id: "live",
				turnId: "turn",
				authorId: "agent",
				phase: "waiting",
				blocks: [],
			},
		]);
	});
	render(<SessionTaskProgress />);
	expect(screen.queryByRole("status")).toBeNull();
	act(() => store.set(retryProgressAtom, { attempt: 1, maxAttempts: 3, errorMessage: "offline" }));
	expect(screen.getByRole("status").textContent).toContain("正在等待重试");
	act(() => {
		store.set(retryProgressAtom, null);
		store.set(pendingQuestionsAtom, { runtime: { requestId: "question", sessionId: "runtime", questions: [] } });
	});
	const status = screen.getByRole("status");
	expect(status.textContent).toContain("等待你的回答");
	expect(status.querySelector("span")?.className).not.toContain("animate-spin");
	act(() => {
		store.set(pendingQuestionsAtom, {});
		store.set(activeSessionStreamingAtom, false);
	});
	expect(screen.getByRole("status").textContent).toContain("已停止");
});

it("shows manual compaction beside the composer even between turns, then restores continuation without changing the draft", () => {
	store.set(chatMessagesAtom, [
		{
			kind: "agent",
			role: "assistant",
			id: "done",
			turnId: "turn",
			authorId: "agent",
			phase: "completed",
			blocks: [{ type: "text", id: "text", text: "Done" }],
		},
	]);
	render(<SessionTaskProgress />);
	expect(screen.getByRole("button", { name: "从历史继续" })).toBeTruthy();
	act(() => store.set(isCompactingAtom, true));
	expect(screen.getByRole("status").textContent).toContain("正在整理上下文");
	expect(screen.queryByRole("button", { name: "从历史继续" })).toBeNull();
	expect(screen.queryByText("本轮未完成")).toBeNull();
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
	act(() => store.set(isCompactingAtom, false));
	expect(screen.queryByRole("status")).toBeNull();
	expect(screen.getByRole("button", { name: "从历史继续" })).toBeTruthy();
	expect(store.get(inputValueAtom)).toBe("My unsent draft");
});
