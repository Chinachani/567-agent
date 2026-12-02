import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [client, ...args] = process.argv.slice(2);
const piId = "f94a6bd4-84a1-4ea1-9aad-ca306ce7c196";
const threadId = "codex-thread-fixture";
let dshId;
let input;
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\r\n`);
const note = (method, params) => send({ method, params });
const pi = (type, data = {}) => send({ type, ...data });
const dsh = (type, data, sessionId = dshId) => note("session.event", { sessionId, event: { type, data } });
const codex = (method, params) => note(method, { threadId, turnId: "owned-turn", ...params });
const log = (value) => appendFileSync(process.env.BRIDGE_FIXTURE_LOG, `${JSON.stringify(value)}\n`);
if (client === "codex") assert.deepEqual(args, ["app-server"]);
if (client === "dsh") assert.deepEqual(args, ["--profile", "sdk"]);
if (client === "agy") assert.deepEqual(args, ["acp", "--sandbox"]);
if (client === "opencode") assert.deepEqual(args, ["acp"]);
if (client === "claude") {
	assert.ok(args.includes("--session-id") || args.includes("--resume"));
	assert.match(args.at(-1), /^[\da-f-]{36}$/u);
}
if (client === "pi") {
	assert.deepEqual(args.slice(0, 3), ["--mode", "rpc", "--session-dir"]);
	assert.ok(args[3].includes("tasks-v1"));
	if (args[4]) assert.deepEqual(args.slice(4), ["--session", piId]);
}
log({ client, args, pid: process.pid });

const assistant = (text, stopReason, errorMessage) => ({ role: "assistant", stopReason, errorMessage, content: [{ type: "text", text }] });
const echo = () => `fixture:${input}`;
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
	const frame = JSON.parse(line);
	const { id, method, params, type } = frame;
	if (client === "claude") {
		assert.equal(type, "user");
		const text = `fixture:${frame.message.content[0].text}`;
		send({ type: "result", subtype: "success", session_id: args.at(-1), result: text });
		return;
	}
	if (id === "approval") {
		assert.deepEqual(frame.result, client === "dsh" ? { outcome: "rejected" } : { decision: "decline" });
		log({ decision: frame.result });
		return;
	}
	if (id === "extension-question") {
		assert.equal(frame.cancelled, true);
		log({ decision: "Pi cancelled question" });
		return;
	}
	const response = (result) => client === "pi"
		? send({ id, type: "response", command: type, success: true, data: result })
		: send({ id, result });
	log({ client, method: method ?? type, params, message: frame.message });
	switch (method ?? type) {
		case "initialize":
			if (client === "dsh") assert.equal(params.approvalRequests, true);
			if (client === "agy" || client === "opencode") {
				response({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } });
			} else response({ serverInfo: { name: "deepseek-harness-sdk-runtime", version: "1.0.0" } });
			break;
		case "initialized": break;
		case "thread/list": {
			assert.equal(params.useStateDbOnly, true);
			assert.equal(params.currentAccountOnly, true);
			assert.equal(params.cwd, process.cwd());
			const base = { cwd: params.cwd, updatedAt: 100 };
			response(params.cursor ? { data: [], nextCursor: null } : { data: [
				{ ...base, id: "grouped", name: "Fix project", section: { id: "category-1", name: "Work" } },
				{ ...base, id: "ungrouped", preview: "Recent session" },
				{ ...base, id: "subagent", parentThreadId: "grouped" },
				{ ...base, id: "another-directory", cwd: "other" },
			], nextCursor: "next-fixture" });
			break;
		}
		case "thread/start": response({ thread: { id: threadId } }); break;
		case "thread/resume":
			assert.equal(params.threadId, threadId);
			response({ thread: { id: threadId } });
			break;
		case "session/new":
			assert.equal(params.cwd, process.cwd());
			assert.equal(params.sessionId, undefined);
			response({
				sessionId: piId,
				models: { currentModelId: "model-default", availableModels: [{ modelId: "hydrogen-high" }] },
			});
			break;
		case "session/set_model":
			assert.deepEqual(params, { sessionId: piId, modelId: "hydrogen-high" });
			response({});
			break;
		case "session/resume":
			if (client === "dsh") {
				assert.match(params.sessionId, /^session-[\da-f]{32}$/u);
				response({});
			} else {
				assert.equal(params.sessionId, piId);
				response({ models: { currentModelId: "hydrogen-high" } });
			}
			break;
		case "session/prompt":
			if (client === "agy" || client === "opencode") {
				assert.equal(params.sessionId, piId);
				const value = params.prompt[0].text;
				if (value === "disconnect") { process.exit(0); }
				const text = value === "quota"
					? "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 56h56m57s.\n"
					: `fixture:${value}`;
				note("session/update", { sessionId: piId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
				note("session/update", { sessionId: piId, update: { sessionUpdate: "usage_update", used: 900, size: 1000 } });
				const usage = value === "usage hit"
					? { inputTokens: 40, outputTokens: 12, cachedReadTokens: 24, cachedWriteTokens: 0, thoughtTokens: 4, totalTokens: 52 }
					: value === "usage zero" ? { cachedReadTokens: 0, cachedWriteTokens: 0, inputTokens: -1, outputTokens: "5" } : undefined;
				response({ stopReason: "end_turn", usage });
				break;
			}
			dshId = params.sessionId;
			input = params.contentBlocks[0].text;
			dsh("agent/inbox/spliced", { inserted: [{ id: "receipt" }] });
			send({ id: "approval", method: "approval/request", params: { sessionId: dshId } });
			dsh("turn/start", { turn: 1 });
			dsh("user/message", { id: "unrelated-receipt" });
			dsh("assistant/message", { turn: 1, message: { content: [{ type: "text", text: "previous DSH turn" }] } });
			dsh("turn/end", { turn: 1, reason: { kind: "completed" } });
			dsh("turn/start", { turn: 2 });
			dsh("user/message", { id: "receipt" });
			dsh("assistant/message", { message: { content: [{ type: "text", text: "unrelated DSH session" }] } }, "foreign-session");
			dsh("assistant/message", { turn: 2, message: { content: [{ type: "text", text: echo() }] } });
			if (input === "hold") { response({ messageId: "receipt" }); break; }
			dsh("turn/end", { turn: 2, reason: input === "fail" ? { kind: "error", error: { message: "DSH provider failed" } } : { kind: "completed" } });
			note("session.status", { sessionId: dshId, status: "idle" });
			response({ messageId: "receipt" });
			break;
		case "get_state": response({ sessionId: piId, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }); break;
		case "prompt":
			input = frame.message;
			if (input === "handled") { response({ disposition: "handled" }); break; }
			response({ disposition: "started" });
			pi("agent_start");
			if (input === "hold") {
				pi("message_update", { assistantMessageEvent: { type: "text_delta", delta: echo() } });
				break;
			}
			pi("extension_ui_request", { id: "extension-question", method: "confirm", title: "Would run tool" });
			pi("message_end", { message: assistant("discarded failed retry", "error", "Retry me") });
			pi("agent_end");
			pi("agent_start");
			pi("message_update", { assistantMessageEvent: { type: "text_delta", delta: echo() } });
			pi("message_end", { message: assistant(echo(), "stop") });
			pi("agent_settled", { aborted: false });
			break;
		case "abort":
			response({});
			pi("agent_settled", { aborted: true });
			break;
		case "turn/start":
			input = params.input[0].text;
			codex("turn/completed", { turn: { id: "foreign-turn", status: "completed" } });
			codex("item/agentMessage/delta", { turnId: "foreign-turn", delta: "unrelated Codex turn" });
			codex("item/agentMessage/delta", { delta: echo() });
			send({ id: "approval", method: "item/commandExecution/requestApproval", params: { threadId, turnId: "owned-turn" } });
			if (input !== "hold" && input !== "lose-ack") {
				codex("turn/completed", { turn: { id: "owned-turn", status: input === "fail" ? "failed" : "completed", error: { message: "Codex provider failed" } } });
			}
			if (input === "lose-ack") { process.stdout.write("{invalid JSON\n"); break; }
			response({ turn: { id: "owned-turn", status: "inProgress" } });
			break;
		case "turn/interrupt":
			assert.deepEqual(params, { threadId, turnId: "owned-turn" });
			response({});
			codex("turn/completed", { turn: { id: "owned-turn", status: "interrupted" } });
			break;
		case "shutdown": response({}); rl.close(); break;
		default: throw new Error(`Unexpected external agent frame: ${line}`);
	}
});
