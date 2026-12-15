import { FakeRelay, RemoteConnection } from "@567agent/remote-control";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDesktopSandboxAuthorizationBroker } from "../conversations/sandbox-authorization-broker.js";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import {
	DesktopConversationRemoteOperations,
	DesktopRemoteConversationState,
} from "./desktop-conversation-remote-operations.js";
import { DesktopRemoteConnector } from "./desktop-remote-connector.js";
import { RemotePromptRecovery } from "./remote-prompt-recovery.js";
import { DesktopConversationEventJournal } from "./remote-session-questions.js";

vi.mock("../i18n/index.js", () => ({ mainT: (key: string) => key }));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));

const questions = getDesktopUserQuestionBroker();
const sandbox = getDesktopSandboxAuthorizationBroker();
const sessionId = "s";
const approval = {
	requestId: "a",
	sessionId,
	title: "Permission",
	message: "Write example.txt?",
	toolName: "write",
	capability: "file.write" as const,
	target: "example.txt",
	resolvedTarget: "/example.txt",
	sensitive: true,
};
const question = {
	requestId: "q",
	sessionId,
	questions: [
		{
			header: "Colors",
			question: "Which?",
			multiSelect: true,
			options: [
				{ label: "blue", description: "" },
				{ label: "red", description: "" },
			],
		},
	],
};
const answer = { requestId: "q", cancelled: false, answers: [{ question: "Which?", answers: ["blue", "red"] }] };
const allow = { requestId: "a", cancelled: false, answers: [{ question: approval.message, answers: ["allow_once"] }] };
const cancel = { requestId: "a", cancelled: true, answers: [] };
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
	for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function setup(run = async () => {}, pairingId: string | undefined = "pair") {
	const session = {
		sessionId,
		sessionPath: "/s.jsonl",
		cwd: "/project",
		listCwd: "/project",
		source: "interactive" as const,
	};
	const access = { readHistory: true, resume: true, rename: true, delete: true };
	const paired = vi.fn(() => true);
	const resolveSessionAccess = vi.fn(async () => access);
	const selectRemoteSessionModel = vi.fn(async () => {});
	const state = new DesktopRemoteConversationState();
	const recovery = new RemotePromptRecovery();
	async function connect() {
		const operations = new DesktopConversationRemoteOperations(
			{
				createSession: async () => session,
				openSession: async () => session,
				listSessions: async () => [
					{
						id: sessionId,
						path: session.sessionPath,
						cwd: session.cwd,
						firstMessage: "hello",
						modifiedAt: 1,
						access,
					},
				],
				resolveSessionAccess,
				selectRemoteSessionModel,
				readRemoteModelCatalog: () => ({
					currentModelId: "provider/chat",
					currentModelUnavailable: false,
					currentReasoningLevel: "low",
					supportsReasoningSelection: true as const,
					lastUserMessageId: null,
					models: [],
				}),
				readRemoteSessionHistory: () => [],
				runTurn: async () => {
					await run();
					return {
						...session,
						status: "completed" as const,
						stopReason: "stop",
						assistantText: "done",
						messageCount: 2,
					};
				},
			},
			{ cwd: session.cwd, pairingId: "pair", canInteract: paired },
			state,
		);
		const relay = new FakeRelay();
		const capabilities = { chat: true, sessionRead: true };
		const mobile = new RemoteConnection(relay.createTransport("pair", "mobile"), {
			role: "mobile",
			deviceId: "phone",
			deviceName: "Phone",
			capabilities,
		});
		const desktop = new RemoteConnection(relay.createTransport("pair", "desktop"), {
			role: "desktop",
			deviceId: "desktop",
			deviceName: "Desktop",
			capabilities,
		});
		const connector = new DesktopRemoteConnector(desktop, operations, recovery, pairingId);
		const inputs: unknown[] = [];
		mobile.onEvent((event) => {
			if (event.type === "remote-event" && event.event.name === "session.input") inputs.push(event.event.payload);
		});
		await mobile.connect();
		await connector.start();
		cleanup.push(
			() => mobile.close(),
			() => connector.stop(),
		);
		return {
			inputs,
			mobile,
			connector,
			history: () => mobile.request("session.history", { offset: 0, limit: 20 }, sessionId),
			respond: (payload: unknown, id = sessionId) => mobile.request("session.respond", payload, id),
		};
	}
	const controller = new AbortController();
	cleanup.push(() => controller.abort());
	return { ...(await connect()), connect, paired, access, resolveSessionAccess, selectRemoteSessionModel, controller };
}

function presentLocally() {
	const local = { closed: vi.fn(), deny: () => {} };
	cleanup.push(
		sandbox.setInteractiveHandler(
			(_request, signal) =>
				new Promise((resolve) => {
					signal?.addEventListener("abort", local.closed);
					local.deny = () => resolve("deny");
				}),
		),
		questions.setInteractiveHandler(
			(_request, signal) =>
				new Promise((resolve) => {
					signal?.addEventListener("abort", () => resolve({ cancelled: true, answers: [] }));
				}),
		),
	);
	return local;
}

describe("paired conversation interactions", () => {
	it("keeps the event cursor without replaying approval details to a replacement peer", () => {
		const journal = new DesktopConversationEventJournal("paired");
		const live = journal.append({ name: "session.input", sessionId, payload: approval });
		const progress = journal.append({ name: "session.message", sessionId, payload: { text: "continued" } });
		expect(live.payload).toBe(approval);
		expect(journal.after(0)).toEqual([
			{ type: "event", name: "session.input", eventId: live.eventId, sequence: 1 },
			progress,
		]);
	});

	it("recovers desktop questions from history and advances to the next pending request once", async () => {
		const { history, inputs, respond, controller } = await setup();
		const local = presentLocally();
		const result = questions.handle(question, controller.signal);
		expect(inputs).toEqual([]);
		await expect(respond(answer)).rejects.toThrow();
		await expect(history()).resolves.toMatchObject({
			messages: [],
			pendingQuestion: { kind: "question", requestId: "q", questions: question.questions },
		});
		const decision = sandbox.handle(approval, controller.signal);
		await expect(respond({ ...answer, answers: [{ question: "other", answers: ["blue"] }] })).rejects.toThrow();
		await expect(respond(answer)).resolves.toEqual({ responded: true });
		await expect(result).resolves.toEqual({ cancelled: false, answers: answer.answers });
		expect(inputs).toMatchObject([
			{ kind: "resolved", requestId: "q" },
			{
				kind: "question",
				interactionType: "sandbox",
				requestId: "a",
				questions: [
					{
						question: approval.message,
						multiSelect: false,
						options: [{ label: "deny" }, { label: "allow_once" }],
					},
				],
			},
		]);
		const attempts = await Promise.allSettled([respond(allow), respond(allow)]);
		expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
		await expect(decision).resolves.toBe("allow_once");
		expect(local.closed).toHaveBeenCalledOnce();
		expect(inputs.at(-1)).toEqual({ kind: "resolved", requestId: "a" });
		await expect(history()).resolves.toMatchObject({ pendingQuestion: null });
		await expect(respond(allow)).rejects.toThrow();
	});

	it("rejects crossed, malformed, ambiguous and persistent decisions without consuming the request", async () => {
		const { history, respond, controller, access } = await setup();
		presentLocally();
		await history();
		const result = sandbox.handle(approval, controller.signal);
		await expect(respond(allow, "other")).rejects.toThrow();
		for (const body of [
			{ ...allow, requestId: "wrong" },
			{ ...allow, decision: "allow_session" },
			{ ...allow, cancelled: true },
			{ ...allow, answers: [...allow.answers, null] },
			{ ...allow, answers: [{ question: "other", answers: ["allow_once"] }] },
			...[["allow_session"], ["yes"], ["allow_once", 1], ["deny", "allow_once"]].map((answers) => ({
				...allow,
				answers: [{ question: approval.message, answers }],
			})),
		])
			await expect(respond(body)).rejects.toThrow();
		access.resume = false;
		await expect(respond(allow)).rejects.toThrow();
		expect(sandbox.hasPending(sessionId)).toBe(true);
		access.resume = true;
		await expect(respond(cancel)).resolves.toEqual({ responded: true });
		await expect(result).resolves.toBe("deny");
	});

	it("rechecks the live pairing after an async access check, and honors desktop resolution and abort", async () => {
		const { history, paired, respond, controller, resolveSessionAccess, access, inputs } = await setup();
		const local = presentLocally();
		await history();
		const result = sandbox.handle(approval, controller.signal);
		await vi.waitFor(() => expect(inputs.at(-1)).toMatchObject({ kind: "question", requestId: "a" }));
		resolveSessionAccess.mockImplementationOnce(async () => {
			paired.mockReturnValue(false);
			return access;
		});
		await expect(respond(allow)).rejects.toThrow();
		paired.mockReturnValue(true);
		local.deny();
		await expect(result).resolves.toBe("deny");
		await expect(respond(allow)).rejects.toThrow();
		const next = questions.handle(question, controller.signal);
		await vi.waitFor(() => expect(inputs.at(-1)).toMatchObject({ kind: "question", requestId: "q" }));
		controller.abort();
		await expect(next).resolves.toEqual({ cancelled: true, answers: [] });
		await expect(respond(answer)).rejects.toThrow();
		expect(inputs.at(-1)).toEqual({ kind: "resolved", requestId: "q" });
	});

	it("accepts a typed single answer and one free-text addition to a multi-select answer", async () => {
		const { history, respond, controller } = await setup();
		presentLocally();
		const single = { ...question.questions[0], question: "Name?", multiSelect: false };
		const result = questions.handle({ ...question, questions: [single, ...question.questions] }, controller.signal);
		await expect(history()).resolves.toMatchObject({ pendingQuestion: { requestId: "q" } });
		const name = { question: "Name?", answers: ["  自定义名字  "] };
		const colors = { question: "Which?", answers: ["blue", "  绿色  "] };
		for (const answers of [
			[name, name],
			[name, { ...colors, answers: ["  "] }],
			[{ ...name, answers: ["blue", "red"] }, colors],
			[name, { ...colors, answers: ["green", "orange"] }],
		])
			await expect(respond({ ...answer, answers })).rejects.toThrow();
		await respond({ ...answer, answers: [name, colors] });
		await expect(result).resolves.toEqual({
			cancelled: false,
			answers: [
				{ question: "Name?", answers: ["自定义名字"] },
				{ question: "Which?", answers: ["blue", "绿色"] },
			],
		});
	});

	it("withholds both live and historical approvals if resume access is revoked after opening", async () => {
		const { access, history, inputs, respond, controller } = await setup();
		presentLocally();
		await history();
		access.resume = false;
		const decision = sandbox.handle(approval, controller.signal);
		await expect(history()).resolves.toMatchObject({ pendingQuestion: null });
		expect(inputs).toEqual([]);
		await expect(respond(allow)).rejects.toThrow();
		access.resume = true;
		await expect(history()).resolves.toMatchObject({ pendingQuestion: { requestId: "a" } });
		await respond(cancel);
		await expect(decision).resolves.toBe("deny");
	});

	it("routes effort updates to the opened paired session only, including null resets and legacy selections", async () => {
		const { mobile, history, access, paired, selectRemoteSessionModel } = await setup();
		const select = (patch: object, id = sessionId) =>
			mobile.request("session.model.select", { modelKey: "provider/chat", ...patch }, id);
		await history();
		await expect(select({ reasoningLevel: "low" }, "different")).rejects.toThrow();
		await expect(select({ sessionId: "different", reasoningLevel: "low" })).rejects.toThrow();
		for (const reasoningLevel of [false, 1, ["low"], {}, "  "])
			await expect(select({ reasoningLevel })).rejects.toThrow();
		access.resume = false;
		await expect(select({ reasoningLevel: "low" })).rejects.toThrow();
		access.resume = true;
		paired.mockReturnValue(false);
		await expect(select({ reasoningLevel: null })).rejects.toThrow();
		expect(selectRemoteSessionModel).not.toHaveBeenCalled();
		paired.mockReturnValue(true);
		await expect(select({ reasoningLevel: "low" })).resolves.toMatchObject({
			currentReasoningLevel: "low",
			supportsReasoningSelection: true,
		});
		await select({ reasoningLevel: null });
		await select({});
		expect(selectRemoteSessionModel.mock.calls).toEqual([
			[sessionId, "provider/chat", "low"],
			[sessionId, "provider/chat", null],
			[sessionId, "provider/chat", undefined],
		]);
	});

	it("keeps requests in read-only sessions on the desktop", async () => {
		const { access, history, respond, inputs, controller } = await setup();
		presentLocally();
		access.resume = false;
		const decision = sandbox.handle(approval, controller.signal);
		await expect(history()).resolves.toMatchObject({ pendingQuestion: null });
		await expect(respond(allow)).rejects.toThrow();
		expect(inputs).toEqual([]);
		controller.abort();
		await expect(decision).resolves.toBe("deny");
	});

	it("leaves oversized approvals on the desktop without truncating them or accepting a guessed response", async () => {
		const { history, respond, inputs, controller } = await setup();
		presentLocally();
		await history();
		const decision = sandbox.handle({ ...approval, message: "界".repeat(32_000) }, controller.signal);
		await expect(history()).resolves.toMatchObject({ pendingQuestion: null });
		expect(inputs).toEqual([]);
		await expect(respond(cancel)).rejects.toThrow();
		controller.abort();
		await expect(decision).resolves.toBe("deny");
	});

	it.each(["", "other"])("withholds prompts from an unpaired or mismatched connector (%s)", async (pairingId) => {
		const { mobile, history, inputs, respond, controller } = await setup(undefined, pairingId);
		presentLocally();
		await history();
		const decision = sandbox.handle(approval, controller.signal);
		await expect(
			mobile.request("session.model.select", { modelKey: "provider/chat", reasoningLevel: "low" }, sessionId),
		).rejects.toThrow();
		expect(inputs).toHaveLength(0);
		await expect(history()).resolves.toMatchObject({ pendingQuestion: null });
		await expect(respond(allow)).rejects.toThrow();
		controller.abort();
		await expect(decision).resolves.toBe("deny");
	});

	it("recovers a phone turn after reconnect, requiring a fresh subscription even with shared session state", async () => {
		const local = presentLocally();
		const done = vi.fn();
		const first = await setup(async () => {
			done(await sandbox.handle(approval, first.controller.signal));
			done(await questions.handle(question, first.controller.signal));
		});
		const turn = { turnId: "turn-1" };
		await first.mobile.request("session.prompt", { ...turn, text: "test" }, sessionId);
		expect(first.inputs[0]).toMatchObject({ interactionType: "sandbox", requestId: "a" });
		await first.connector.stop();
		const second = await first.connect();
		await expect(second.respond(allow)).rejects.toThrow();
		const readTurn = () => second.mobile.request("session.turn.read", turn, sessionId);
		await expect(readTurn()).resolves.toMatchObject({
			found: true,
			input: { requestId: "a" },
			pendingQuestion: { requestId: "a" },
		});
		await second.respond({ ...allow, answers: [{ question: approval.message, answers: ["deny"] }] });
		expect(local.closed).toHaveBeenCalledOnce();
		await vi.waitFor(() => expect(second.inputs.at(-1)).toMatchObject({ kind: "question", requestId: "q" }));
		await second.respond(answer);
		await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(2));
		expect(done.mock.calls).toEqual([["deny"], [{ cancelled: false, answers: answer.answers }]]);
		await expect(readTurn()).resolves.toMatchObject({ found: true, input: null, pendingQuestion: null });
	});
});
