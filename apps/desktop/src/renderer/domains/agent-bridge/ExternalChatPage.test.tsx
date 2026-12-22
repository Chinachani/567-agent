// @vitest-environment jsdom

import type { DesktopAgentBridgeApi, DesktopAgentChatStatus, DesktopAgentDelivery } from "@/shared/agent-bridge-ipc";
import type { ExternalSession } from "@shared/agent-bridge/external-project";
import { initI18n, i18n } from "@shared/i18n";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExternalChat } from "./ExternalChatPage";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...await importOriginal<typeof import("@tanstack/react-router")>(),
	useNavigate: () => navigate,
}));
vi.mock("@shared/components/RendererMarkdownContent", () => ({
	RendererMarkdownContent: ({ text }: { text: string }) => <p>{text}</p>,
}));

const target: ExternalSession = {
	scope: { project: "/repo a", client: "codex", hostId: null },
	clientName: "Codex",
	targetId: "alpha",
	session: { displayId: "thread", selectionId: "first", title: "Review", targetId: "alpha" },
};

const previous: DesktopAgentDelivery = {
	requestId: "prior", status: "completed", prompt: "继续", updatedAt: 10, text: "上次回复", stateRevision: "rev0",
};

function status(delivery: DesktopAgentDelivery): DesktopAgentChatStatus {
	return { delivery, truncated: false, messages: [] };
}

function prepare(enabled = true) {
	const history = vi.fn<DesktopAgentBridgeApi["history"]>().mockImplementation(async (scope, id) => ({
		cwd: scope.project, externalSessionId: id, model: "model-1",
		messages: [{ role: "user", text: "历史-" + id }], truncated: false,
		usageSummary: { own: { usage: { inputTokens: 100, cachedReadTokens: 25 }, complete: true, turnsWithUsage: 1 } },
	}));
	const chatStatus = vi.fn<DesktopAgentBridgeApi["chatStatus"]>().mockResolvedValue(null);
	const send = vi.fn<DesktopAgentBridgeApi["send"]>();
	const models = vi.fn<DesktopAgentBridgeApi["models"]>().mockResolvedValue({
		current: "model-1",
		options: [{ id: "model-1", label: "Original" }, { id: "vendor/model-2", label: "Alternative" }],
	});
	const fork = vi.fn<DesktopAgentBridgeApi["fork"]>();
	const checkAcpDelivery = vi.fn<DesktopAgentBridgeApi["checkAcpDelivery"]>();
	const set = vi.fn(async () => undefined);
	vi.stubGlobal("agent567", {
		agentBridge: { history, chatStatus, send, fork, checkAcpDelivery, models },
		config: { get: async () => ({ agentBridgeSendEnabled: enabled }), set },
	});
	const store = createStore();
	const refresh = vi.fn(async () => undefined);
	const view = (item: ExternalSession) => (
		<Provider store={store}><ExternalChat key={item.targetId} target={item} refreshCatalog={refresh} /></Provider>
	);
	return { chatStatus, send, history, fork, set, checkAcpDelivery, view, refresh, models };
}

beforeEach(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
	navigate.mockClear();
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function input() {
	return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "消息" });
}

async function submit(text: string) {
	fireEvent.change(input(), { target: { value: text } });
	const button = screen.getByRole<HTMLButtonElement>("button", { name: "发送" });
	await waitFor(() => expect(button.disabled).toBe(false));
	fireEvent.click(button);
}

it("streams a turn, keeps tool results and sends only the next prompt with the latest revision", async () => {
	const { chatStatus, send, view } = prepare();
	let active: DesktopAgentDelivery;
	send.mockImplementation(async ({ requestId, prompt }) => {
		active = { requestId, prompt, updatedAt: 20, status: "running" };
		return active;
	});
	chatStatus.mockResolvedValueOnce(null).mockImplementationOnce(async () => ({
		delivery: active, truncated: false, messages: [{ role: "assistant", text: "正在处理" }],
	})).mockImplementationOnce(async () => ({
		delivery: { ...active, status: "completed", text: "第一轮完成", stateRevision: "rev1", model: "model-2" },
		truncated: true,
		messages: [{ role: "thinking", text: "分析文件" }, { role: "tool", text: "git status" }, { role: "assistant", text: "第一轮完成" }],
	}));
	render(view(target));
	await screen.findByText("历史-first");
	fireEvent.change(input(), { target: { value: "继续" } });
	fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
	fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
	expect(send).not.toHaveBeenCalled();
	fireEvent.keyDown(input(), { key: "Enter" });
	await screen.findByText("正在处理", {}, { timeout: 2500 });
	await screen.findByText("第一轮完成", {}, { timeout: 2500 });
	expect(screen.getByText("内容已截断")).toBeTruthy();
	expect(screen.getByText("分析文件")).toBeTruthy();
	expect(screen.getAllByText("git status")).toHaveLength(2);
	expect(screen.getByText("25%")).toBeTruthy();
	await waitFor(() => expect(input().value).toBe(""));
	chatStatus.mockImplementationOnce(async () => status({
		...active, status: "completed", text: "第二轮完成", stateRevision: "rev2",
	}));
	await submit("继续");
	await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
	expect(send.mock.calls[1][0]).toMatchObject({
		prompt: "继续", selectionId: "first", targetId: "alpha", expectedStateRevision: "rev1",
	});
	expect(send.mock.calls[1][0].requestId).not.toBe(send.mock.calls[0][0].requestId);
	const transcript = within(screen.getByRole("region", { name: "外部会话上下文" }));
	await waitFor(() => expect(transcript.getAllByText("继续")).toHaveLength(2));
	expect(input().value).toBe("");
	await transcript.findByText("第二轮完成", {}, { timeout: 2500 });
	expect(transcript.getAllByText("继续")).toHaveLength(2);
	expect(transcript.getAllByText("第一轮完成")).toHaveLength(1);
	expect(send).toHaveBeenCalledTimes(2);
});

it("reconciles a lost response by request ID without resending or erasing a new identical draft", async () => {
	const { chatStatus, send, view } = prepare();
	send.mockRejectedValueOnce(new Error("lost"));
	chatStatus.mockResolvedValueOnce(null).mockImplementation(async (_scope, _id, requestId) =>
		status({ ...previous, requestId: requestId ?? "incorrect" }));
	render(view(target));
	await screen.findByText("历史-first");
	await submit("继续");
	await screen.findByText("上次回复");
	await waitFor(() => expect(input().value).toBe(""));
	expect(chatStatus.mock.calls[1][2]).toBe(send.mock.calls[0][0].requestId);
	fireEvent.change(input(), { target: { value: "继续" } });
	expect(input().value).toBe("继续");
	expect(send).toHaveBeenCalledTimes(1);
});

it("keeps a draft if recovery finds only an earlier delivery and refreshes the catalog on error", async () => {
	const { chatStatus, send, view, refresh, history } = prepare();
	chatStatus.mockResolvedValueOnce(status(previous)).mockResolvedValueOnce(null);
	send.mockRejectedValueOnce(new Error("selection expired"));
	render(view(target));
	await screen.findByText("上次回复");
	await submit("下一步");
	await screen.findByText("selection expired");
	expect(input().value).toBe("下一步");
	fireEvent.click(screen.getByRole("button", { name: "刷新会话" }));
	expect(refresh).toHaveBeenCalledTimes(1);
	await waitFor(() => expect(history).toHaveBeenCalledTimes(2));
	expect(send).toHaveBeenCalledTimes(1);
});

it("isolates drafts and stops polling after navigation, then recognizes the finished request", async () => {
	const { chatStatus, send, view } = prepare();
	const other = { ...target, targetId: "beta", session: { ...target.session, selectionId: "second", targetId: "beta" } };
	send.mockImplementation(async ({ requestId, prompt }) => ({ requestId, prompt, status: "running", updatedAt: 12 }));
	const page = render(view(target));
	await screen.findByText("历史-first");
	await submit("继续");
	await screen.findByText(i18n.t("project:bridge.status.running"));
	page.rerender(view(other));
	await screen.findByText("历史-second");
	expect(screen.queryByText("历史-first")).toBeNull();
	expect(input().value).toBe("");
	fireEvent.change(input(), { target: { value: "草稿 B" } });
	chatStatus.mockResolvedValueOnce(status({ ...previous, requestId: send.mock.calls[0][0].requestId }));
	page.rerender(view(target));
	await screen.findByText("上次回复");
	await waitFor(() => expect(input().value).toBe(""));
	expect(chatStatus).toHaveBeenCalledWith(target.scope, "first", send.mock.calls[0][0].requestId);
	page.rerender(view(other));
	await screen.findByText("历史-second");
	expect(input().value).toBe("草稿 B");
	expect(send).toHaveBeenCalledTimes(1);
});

function picker() {
	return screen.getByRole<HTMLButtonElement>("button", { name: "切换模型" });
}

it("loads models on demand, distinguishes the next choice and sends its ID only after submission", async () => {
	const user = userEvent.setup();
	const { models, send, view } = prepare();
	send.mockImplementation(async ({ requestId, prompt, model }) => ({ ...previous, requestId, prompt, model }));
	render(view(target));
	await screen.findByText("历史-first");
	expect(models).not.toHaveBeenCalled();
	fireEvent.click(picker());
	expect(screen.getByText("正在读取可用模型…")).toBeTruthy();
	expect(models).not.toHaveBeenCalled();
	const choice = await screen.findByRole("button", { name: /Alternative/ });
	expect(models).toHaveBeenCalledWith(target.scope, "first");
	expect(screen.getByRole("button", { name: /Original/ }).getAttribute("aria-pressed")).toBe("true");
	await user.click(choice);
	expect(picker().textContent).toContain("下次发送");
	expect(picker().textContent).toContain("vendor/model-2");
	expect(send).not.toHaveBeenCalled();
	await submit("继续检查");
	await screen.findByText("上次回复");
	expect(send.mock.calls[0][0]).toMatchObject({ selectionId: "first", model: "vendor/model-2", prompt: "继续检查" });
	expect(picker().textContent).toBe("vendor/model-2");
	await user.click(picker());
	await user.click(await screen.findByRole("button", { name: "跟随客户端" }));
	await submit("下一条");
	await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
	expect(send.mock.calls[1][0]).not.toHaveProperty("model");
});

it("retries a failed list without losing the draft and isolates the next model by conversation", async () => {
	const user = userEvent.setup();
	const { models, send, view } = prepare();
	models.mockRejectedValueOnce(new Error("offline"));
	send.mockImplementation(async ({ requestId, prompt }) => ({ ...previous, requestId, prompt }));
	const page = render(view(target));
	await screen.findByText("历史-first");
	await user.type(input(), "draft");
	await user.click(picker());
	const error = await screen.findByRole("alert");
	await user.click(within(error).getByRole("button"));
	await user.click(await screen.findByRole("button", { name: /Alternative/ }));
	expect(input().value).toBe("draft");
	page.rerender(view({ ...target, targetId: "beta", session: { ...target.session, selectionId: "second", displayId: "thread-2", targetId: "beta" } }));
	await screen.findByText("历史-second");
	expect(picker().textContent).toBe("model-1");
	await submit("新会话");
	await screen.findByText("上次回复");
	expect(send.mock.calls[0][0]).not.toHaveProperty("model");
});

it("restores the selected model when leaving and reopening the same external conversation", async () => {
	const user = userEvent.setup();
	const { models, view } = prepare();
	const page = render(view(target));
	await screen.findByText("历史-first");
	await user.click(picker());
	await user.click(await screen.findByRole("button", { name: /Alternative/ }));
	page.unmount();
	render(view(target));
	await screen.findByText("历史-first");
	expect(picker().textContent).toContain("vendor/model-2");
	expect(models).toHaveBeenCalledTimes(1);
});

it("shows archived history without a composer, model picker or status request", async () => {
	const { chatStatus, view, models } = prepare();
	render(view({ ...target, session: { ...target.session, historyOnly: true } }));
	await screen.findByText("历史-first");
	expect(screen.getByText("model-1")).toBeTruthy();
	expect(screen.queryByRole("button", { name: "切换模型" })).toBeNull();
	expect(models).not.toHaveBeenCalled();
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(chatStatus).not.toHaveBeenCalled();
});

it("requires send permission and explicit review of an unconfirmed request", async () => {
	const { chatStatus, view, set, send } = prepare(false);
	chatStatus.mockResolvedValueOnce(status({ ...previous, status: "unconfirmed" }));
	send.mockImplementation(async ({ requestId }) => ({ ...previous, requestId }));
	render(view(target));
	await screen.findByText("历史-first");
	fireEvent.change(input(), { target: { value: "确认后继续" } });
	const button = screen.getByRole<HTMLButtonElement>("button", { name: "发送" });
	expect(button.disabled).toBe(true);
	fireEvent.click(screen.getByRole("switch"));
	await waitFor(() => expect(set).toHaveBeenCalledWith({ agentBridgeSendEnabled: true }));
	expect(button.disabled).toBe(true);
	fireEvent.click(screen.getByRole("checkbox"));
	await waitFor(() => expect(button.disabled).toBe(false));
	fireEvent.click(button);
	await waitFor(() => expect(send.mock.calls[0][0].checkedUnconfirmedRequestId).toBe("prior"));
});

it("offers a dedicated Codex branch on a writer conflict and navigates by the branch target", async () => {
	const { chatStatus, view, fork } = prepare();
	chatStatus.mockResolvedValueOnce(status({ ...previous, status: "failed", errorCode: "session_writer_conflict", text: undefined }));
	fork.mockResolvedValueOnce({ displayId: "branch", targetId: "new", selectionId: "branch-selection" });
	render(view(target));
	await screen.findByText("原客户端正在占用这个会话", { exact: false });
	fireEvent.click(screen.getByRole("button", { name: "创建 567 Agent 分支" }));
	await waitFor(() => expect(navigate).toHaveBeenCalledWith({
		to: "/external/$cwd/$targetId", params: { cwd: encodeURIComponent("/repo a"), targetId: "new" },
	}));
});

it("recovers the submitted text after a failed turn", async () => {
	const { send, chatStatus, view } = prepare();
	send.mockImplementation(async ({ requestId, prompt }) => ({ requestId, prompt, status: "running", updatedAt: 12 }));
	chatStatus.mockResolvedValueOnce(null).mockImplementationOnce(async (_scope, _id, requestId) =>
		status({ ...previous, requestId: requestId!, status: "failed", text: undefined, errorMessage: "client closed" }));
	render(view(target));
	await screen.findByText("历史-first");
	await submit("继续");
	await screen.findByText(i18n.t("project:bridge.status.running"));
	expect(input().value).toBe("");
	await screen.findByText("client closed");
	expect(input().value).toBe("继续");
	expect(send).toHaveBeenCalledTimes(1);
});

it("waits for the original send after remount and reconciles a newer delivery without replay", async () => {
	const { send, chatStatus, view } = prepare();
	let reject!: (failure: Error) => void;
	send.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
	const page = render(view(target));
	await screen.findByText("历史-first");
	await submit("继续");
	const requestId = send.mock.calls[0][0].requestId;
	page.rerender(<div />);
	page.rerender(view(target));
	chatStatus.mockImplementation(async (_scope, _id, id) => id === requestId
		? status({ ...previous, requestId })
		: status({ ...previous, requestId: "later", prompt: "新的问题", text: "新的回复" }));
	reject(new Error("lost"));
	await screen.findByText("新的回复");
	expect(input().value).toBe("");
	expect(send).toHaveBeenCalledTimes(1);
});

it("saves reasoning per model and session, restores it on reopen and includes it in the next send", async () => {
	const user = userEvent.setup();
	const { models, view, send } = prepare();
	models.mockResolvedValue({ current: "model-1", options: [
		{ id: "model-1", label: "Original", reasoning: { options: [{ id: "low", label: "Low" }, { id: "high", label: "High" }] } },
		{ id: "vendor/model-2", label: "Alternative", reasoning: { options: [{ id: "max", label: "Max" }] } },
	] });
	send.mockImplementation(async ({ requestId, prompt }) => ({ requestId, prompt, status: "completed", updatedAt: 20, text: "done" }));
	const page = render(view(target));
	await screen.findByText("历史-first");
	await user.click(screen.getByRole("button", { name: "思考强度" }));
	await user.click(await screen.findByRole("button", { name: "High" }));
	await user.click(picker());
	await user.click(await screen.findByRole("button", { name: /Alternative/ }));
	expect(screen.getByRole("button", { name: "思考强度" }).textContent).toBe("思考强度");
	await user.click(picker());
	await user.click(await screen.findByRole("button", { name: /Original/ }));
	expect(screen.getByRole("button", { name: "思考强度" }).textContent).toBe("high");
	page.unmount();
	render(view({ ...target, session: { ...target.session, selectionId: "renewed-selection" } }));
	await screen.findByText("历史-renewed-selection");
	expect(screen.getByRole("button", { name: "思考强度" }).textContent).toBe("high");
	await submit("use reasoning");
	await waitFor(() => expect(send.mock.calls[0][0]).toMatchObject({ reasoningEffort: "high", model: "model-1" }));
	await screen.findByText("done");
	await user.click(screen.getByRole("button", { name: "思考强度" }));
	await user.click(await screen.findByRole("button", { name: "跟随客户端" }));
	await submit("default reasoning");
	await waitFor(() => expect(send.mock.calls).toHaveLength(2));
	expect(send.mock.calls[1][0].reasoningEffort).toBeUndefined();
});

it("explains a model configuration timeout and retries successfully", async () => {
	const user = userEvent.setup();
	const { models, view } = prepare();
	models.mockRejectedValueOnce(new Error("session/resume timeout"));
	render(view(target));
	await screen.findByText("历史-first");
	await user.click(picker());
	const alert = await screen.findByRole("alert");
	expect(alert.textContent).toContain("系统代理");
	await user.click(within(alert).getByRole("button", { name: "重试" }));
	await screen.findByRole("button", { name: /Alternative/ });
});
