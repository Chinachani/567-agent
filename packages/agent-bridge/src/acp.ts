import { isAgentPathWithin, sameAgentPath } from "./agent-path.js";
import {
	type AgentApproval,
	approvalDetails,
	approvalId,
	operationText,
	type RequestAgentApproval,
} from "./approval.js";
import type { AgentCatalogPage, AgentHistoryMessage, AgentModelCatalog, AgentSessionHistory } from "./contracts.js";
import { modelId, optionLabel, reasoningId, reasoningOptions } from "./model-options.js";
import { AgentRequestRejected, JsonRpcLineClient, type LineProcess, record, text, type WireRecord } from "./process.js";
import { toolInputText, toolStatus } from "./tool-details.js";
import { type AgentTurnObserver, appendOutput, type ExternalAgentSession, type ExternalTurnResult } from "./turn.js";
import { parseAgentTurnUsage } from "./usage.js";

type AcpClient = "opencode" | "antigravity";

const ACP_CATALOG_REQUEST_TIMEOUT_MS = 15_000;
const ACP_BACKGROUND_WAIT_DELAY_MS = 1_500;
const ACP_HISTORY_REPLAY_TIMEOUT_MS = 120_000;

interface AcpInitialization {
	readonly protocolVersion: 1 | 2;
	readonly canLoad: boolean;
	readonly canList: boolean;
	readonly canResume: boolean;
}

export class AcpSessionListUnsupported extends Error {
	constructor() {
		super("ACP agent does not support session listing");
	}
}

function supportsSessionMethod(value: unknown): boolean {
	return value === true || (value !== null && typeof value === "object" && !Array.isArray(value));
}

function initializeParams(client: AcpClient, protocolVersion: 1 | 2) {
	const info = { name: "agent567", title: "567 Agent", version: "1.0.0" };
	if (protocolVersion === 2) {
		return {
			protocolVersion,
			info,
			capabilities: {},
			// Keep the legacy fields for v1 agents that tolerate unknown fields. If a
			// strict v1 agent rejects this request, initialize() retries with v1 only.
			clientInfo: info,
			clientCapabilities: {
				fs: { readTextFile: false, writeTextFile: false },
				terminal: false,
			},
			_meta: { "agent567/client": client },
		};
	}
	return {
		protocolVersion,
		clientInfo: info,
		clientCapabilities: {
			fs: { readTextFile: false, writeTextFile: false },
			terminal: false,
		},
		_meta: { "agent567/client": client },
	};
}

async function initialize(client: JsonRpcLineClient, profile: AcpClient): Promise<AcpInitialization> {
	let result: WireRecord;
	try {
		result = record(await client.request("initialize", initializeParams(profile, 2)));
	} catch (error) {
		if (!(error instanceof AgentRequestRejected) || ![-32022, -32600, -32602].includes(error.requestCode ?? 0))
			throw error;
		result = record(await client.request("initialize", initializeParams(profile, 1)));
	}
	const protocolVersion = result.protocolVersion === 2 ? 2 : result.protocolVersion === 1 ? 1 : undefined;
	if (!protocolVersion) {
		throw new Error(`Unsupported ACP protocol version: ${String(result.protocolVersion)}`);
	}
	const capabilities = record(protocolVersion === 2 ? result.capabilities : result.agentCapabilities);
	if (protocolVersion === 2 && capabilities.session !== undefined && !supportsSessionMethod(capabilities.session)) {
		throw new Error("ACP server returned invalid v2 session capabilities");
	}
	if (capabilities.sessionCapabilities && typeof capabilities.sessionCapabilities !== "object") {
		throw new Error("ACP server returned invalid session capabilities");
	}
	const sessionCapabilities = record(capabilities.sessionCapabilities ?? capabilities.session_capabilities);
	const v2Session = protocolVersion === 2 && supportsSessionMethod(capabilities.session);
	return {
		protocolVersion,
		canLoad: protocolVersion === 1 && (capabilities.loadSession ?? capabilities.load_session) === true,
		canList: v2Session || supportsSessionMethod(sessionCapabilities.list),
		canResume: v2Session || supportsSessionMethod(sessionCapabilities.resume),
	};
}

function sessionId(row: Record<string, unknown>): string | undefined {
	return text(row.sessionId) ?? text(row.id);
}

function updatedAt(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
	if (typeof value === "string") {
		const parsed = Date.parse(value);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
}

function sessionWorkspace(row: WireRecord): string | undefined {
	return text(row.cwd) ?? text(row.directory) ?? text(row.projectPath) ?? text(row.workspace);
}

function updateText(update: Record<string, unknown>): string | undefined {
	const content = update.content;
	if (typeof content === "string") return text(content);
	if (Array.isArray(content)) {
		const combined = content
			.map((part) => updateText(record(part)))
			.filter((value): value is string => Boolean(value))
			.join("\n");
		if (combined) return combined;
	}
	const contentRecord = record(content);
	return text(contentRecord.text) ?? text(update.text);
}

function modelSetting(row: WireRecord) {
	const options = Array.isArray(row.configOptions) ? row.configOptions.map(record) : [];
	return options.find((option) => option.category === "model" || (!option.category && option.id === "model"));
}

function reportedModelId(row: WireRecord): string | undefined {
	const modelOption = modelSetting(row);
	const modelRecord = record(row.model);
	const models = record(row.models);
	return (
		text(modelOption?.currentValue) ??
		text(record(modelOption?.currentValue).value) ??
		text(models.currentModelId) ??
		text(models.currentModel) ??
		text(row.currentModelId) ??
		text(row.modelId) ??
		text(row.model_id) ??
		text(row.model_name) ??
		text(modelRecord.id) ??
		text(modelRecord.modelId) ??
		text(modelRecord.name) ??
		text(row.model)
	);
}

function modelFrom(row: WireRecord): { model?: string; modelProvider?: string } {
	const modelRecord = record(row.model);
	return {
		model: modelId(reportedModelId(row)),
		modelProvider:
			text(row.provider) ?? text(row.modelProvider) ?? text(modelRecord.provider) ?? text(modelRecord.modelProvider),
	};
}

function* acpChoices(options: readonly unknown[]): Iterable<unknown> {
	for (const item of options) {
		const group = record(item).options;
		if (Array.isArray(group)) yield* group;
		else yield item;
	}
}

function acpModels(response: WireRecord, includeLegacy = false) {
	const setting = modelSetting(response);
	const configId = setting?.type === "select" ? text(setting.id) : undefined;
	const legacy = record(response.models).availableModels;
	const models = new Map<string, { id: string; label: string; configId?: string }>();
	function add(value: unknown, label: unknown, configId?: string) {
		const option = record(value);
		const id = modelId(text(value) ?? text(option.value) ?? text(option.id) ?? text(option.modelId) ?? option.model);
		if (!id || models.size >= 2048) return;
		const name = text(label) ?? text(option.label) ?? text(option.name) ?? id;
		models.set(id, { id, label: optionLabel(name), configId });
	}
	if (configId && Array.isArray(setting?.options)) {
		for (const choice of acpChoices(setting.options)) {
			add(choice, record(choice).name ?? record(choice).label, configId);
		}
	}
	if (!models.size || includeLegacy) {
		if (Array.isArray(legacy)) {
			for (const item of legacy) {
				const id = text(record(item).modelId);
				if (id && !models.has(id)) add(id, record(item).name);
			}
		}
	}
	return models;
}

function acpReasoning(response: WireRecord) {
	const settings = Array.isArray(response.configOptions) ? response.configOptions.map(record) : [];
	const setting = settings.find(
		(item) =>
			item.category === "thought_level" ||
			(!item.category && ["reasoning_effort", "thinking_level", "thought_level"].includes(String(item.id))),
	);
	const configId = setting?.type === "select" ? text(setting.id) : undefined;
	if (!configId || !Array.isArray(setting?.options)) return undefined;
	const options = reasoningOptions(acpChoices(setting.options), "value");
	if (!options.length) return undefined;
	return { configId, current: reasoningId(setting.currentValue), options };
}

async function selectReasoning(client: JsonRpcLineClient, id: string, response: WireRecord, effort: string) {
	const setting = acpReasoning(response);
	if (!setting?.options.some((option) => option.id === effort)) {
		throw new Error(`ACP agent did not advertise the requested reasoning effort: ${effort}`);
	}
	if (setting.current === effort) return;
	const changed = record(
		await client.request("session/set_config_option", {
			sessionId: id,
			configId: setting.configId,
			value: effort,
		}),
	);
	if (acpReasoning(changed)?.current !== effort) {
		throw new Error(`ACP agent did not select the requested reasoning effort: ${effort}`);
	}
}

async function selectModel(client: JsonRpcLineClient, id: string, response: WireRecord, model: string) {
	if (modelFrom(response).model === model) return response;
	const choice = acpModels(response, true).get(model);
	if (!choice) throw new Error(`ACP agent did not advertise the requested model: ${model}`);
	if (!choice.configId) {
		const changed = record(await client.request("session/set_model", { sessionId: id, modelId: model }));
		// Legacy clients may omit confirmation. An oversized ID is still an explicit mismatch.
		const selected = text(record(changed.models).currentModelId) ?? reportedModelId(changed);
		if (selected && selected !== model) throw new Error(`ACP agent did not select the requested model: ${model}`);
		return { ...response, configOptions: undefined, ...changed };
	}
	const changed = record(
		await client.request("session/set_config_option", {
			sessionId: id,
			configId: choice.configId,
			value: model,
		}),
	);
	if (reportedModelId(changed) !== model) throw new Error(`ACP agent did not select the requested model: ${model}`);
	return { ...response, ...changed };
}

export async function readAcpCatalog(
	process: LineProcess,
	profile: AcpClient,
	cwd: string,
	cursor?: string,
): Promise<AgentCatalogPage> {
	const client = new JsonRpcLineClient(process, "jsonrpc");
	try {
		if (!(await initialize(client, profile)).canList) throw new AcpSessionListUnsupported();
		return await readAcpPage(client, cwd, cursor, { timeoutMs: ACP_CATALOG_REQUEST_TIMEOUT_MS });
	} finally {
		await client.close();
	}
}

interface AcpCatalogPageOptions {
	readonly timeoutMs?: number;
	readonly requireWorkspace?: boolean;
}

async function readAcpPage(
	client: JsonRpcLineClient,
	cwd: string,
	cursor?: string,
	options?: AcpCatalogPageOptions,
): Promise<AgentCatalogPage> {
	try {
		const result = record(
			await client.request(
				"session/list",
				{ cwd, ...(cursor ? { cursor } : {}) },
				options?.timeoutMs === undefined ? undefined : { timeoutMs: options.timeoutMs },
			),
		);
		const rows = Array.isArray(result.sessions) ? result.sessions : [];
		const sessions = rows.flatMap((entry): AgentCatalogPage["sessions"][number][] => {
			const row = record(entry);
			const externalSessionId = sessionId(row);
			if (!externalSessionId) return [];
			const sessionCwd = sessionWorkspace(row);
			if (options?.requireWorkspace && !sessionCwd) return [];
			if (sessionCwd && !sameAgentPath(sessionCwd, cwd)) return [];
			const child = record(record(row._meta)["opencode/child-session"]);
			if (child.parentID || child.parentId) return [];
			return [
				{
					externalSessionId,
					cwd: sessionCwd ?? cwd,
					title: text(row.title) ?? text(row.name),
					updatedAt: updatedAt(row.updatedAt) ?? updatedAt(row.updated_at),
					...modelFrom(row),
				},
			];
		});
		return { sessions, nextCursor: text(result.nextCursor) ?? text(result.next_cursor) };
	} catch (error) {
		if (error instanceof AgentRequestRejected && error.requestCode === -32601) throw new AcpSessionListUnsupported();
		throw error;
	}
}

async function findAcpApprovalCwd(client: JsonRpcLineClient, cwd: string, expectedSession: string) {
	const deadline = performance.now() + 5_000;
	const seen = new Set<string>();
	let cursor: string | undefined;
	for (let page = 0; page < 10; page++) {
		const remaining = deadline - performance.now();
		if (remaining <= 0) return;
		const result = await readAcpPage(client, cwd, cursor, { timeoutMs: remaining, requireWorkspace: true });
		const match = result.sessions.find((session) => session.externalSessionId === expectedSession);
		if (match) return match.cwd;
		cursor = result.nextCursor;
		if (!cursor || seen.has(cursor)) return;
		seen.add(cursor);
	}
}

export async function lookupAcpSessions(
	process: LineProcess,
	profile: AcpClient,
	cwd: string,
	ids: readonly string[],
): Promise<AgentCatalogPage["sessions"]> {
	const client = new JsonRpcLineClient(process, "jsonrpc");
	try {
		if (!(await initialize(client, profile)).canList) throw new AcpSessionListUnsupported();
		const pending = new Set(ids);
		const seen = new Set<string>();
		const found = [];
		let cursor: string | undefined;
		for (let page = 0; page < 20 && pending.size > 0; page++) {
			const result = await readAcpPage(client, cwd, cursor);
			for (const session of result.sessions) {
				if (pending.delete(session.externalSessionId)) found.push(session);
			}
			cursor = result.nextCursor;
			if (!cursor || seen.has(cursor)) break;
			seen.add(cursor);
		}
		return found;
	} finally {
		await client.close();
	}
}

// ACP sends sparse updates keyed by toolCallId. Keep the name and input when the result arrives separately.
function trackTools() {
	const calls = new Map<
		string,
		{ name: string; input?: string; output?: string; status?: AgentHistoryMessage["toolStatus"] }
	>();
	let lastCallId: string | undefined;
	let syntheticId = 0;
	const terminalStatuses = new Set<AgentHistoryMessage["toolStatus"]>(["completed", "failed"]);
	const apply = (update: WireRecord) => {
		const explicitId = text(update.toolCallId) ?? text(update.tool_call_id) ?? text(update.callId) ?? text(update.id);
		const kind = text(update.sessionUpdate);
		const nameHint = text(update.title) ?? text(update.name) ?? text(update.kind);
		let callId = explicitId && explicitId.length <= 512 ? explicitId : undefined;
		if (!callId && kind === "tool_call") {
			syntheticId += 1;
			callId = `acp:tool:${syntheticId}`;
		} else if (!callId && lastCallId) {
			const priorCall = calls.get(lastCallId);
			if (
				priorCall &&
				!terminalStatuses.has(priorCall.status) &&
				(!nameHint || !priorCall.name || priorCall.name === nameHint)
			)
				callId = lastCallId;
		}
		const prior = callId ? calls.get(callId) : undefined;
		const name = (text(update.title) ?? text(update.name) ?? text(prior?.name) ?? text(update.kind))?.slice(0, 256);
		const input = toolInputText(update.rawInput ?? update.input ?? update.arguments) ?? prior?.input;
		const content =
			kind === "tool_call_content_chunk"
				? [prior?.output, updateText(record(update.content))].filter(Boolean).join("\n")
				: updateText(update);
		const outputValue =
			content ??
			text(update.rawOutput) ??
			text(record(update.rawOutput).output) ??
			text(update.output) ??
			text(record(update.result).output) ??
			prior?.output;
		const output = outputValue?.slice(0, 16 * 1024);
		const status = toolStatus(update.status ?? record(update.toolCall).status) ?? prior?.status;
		const details = [input, output].filter(Boolean).join("\n");
		if (callId) {
			calls.set(callId, { name: name ?? "", input, output, status });
			lastCallId = callId;
			if (calls.size > 128) {
				// Keep long-running calls available for sparse updates across later batches.
				const finished = Array.from(calls).find(([, call]) => terminalStatuses.has(call.status));
				const oldest = finished?.[0] ?? calls.keys().next().value;
				if (oldest) calls.delete(oldest);
			}
		}
		if (!name && !details) return;
		return {
			first: !prior?.name,
			callId,
			toolName: name,
			toolStatus: status,
			text: details || name || "",
		};
	};
	return {
		apply,
		hasActiveCalls: () => Array.from(calls.values()).some((call) => !terminalStatuses.has(call.status)),
	};
}

const HISTORY_ROLES: Readonly<Partial<Record<string, AgentHistoryMessage["role"]>>> = {
	user_message: "user",
	user_message_chunk: "user",
	agent_message: "assistant",
	agent_thought_chunk: "thinking",
	agent_thought: "thinking",
	agent_message_chunk: "assistant",
	tool_call_update: "tool",
	tool_call_content_chunk: "tool",
	tool_call: "tool",
};
const HISTORY_MAX_TEXT = 128 * 1024;
const HISTORY_MAX_CHUNKS = 512;

export async function readAcpHistory(
	process: LineProcess,
	profile: AcpClient,
	cwd: string,
	externalSessionId: string,
): Promise<AgentSessionHistory> {
	const client = new JsonRpcLineClient(process, "jsonrpc");
	try {
		const initialized = await initialize(client, profile);
		if (!initialized.canLoad && !(initialized.protocolVersion === 2 && initialized.canResume)) {
			throw new Error("ACP agent does not support loading session history");
		}
		const messages: AgentHistoryMessage[] = [];
		const messageIndexes = new Map<string, number>();
		const messageKeys: Array<string | undefined> = [];
		const rebuildMessageIndexes = () => {
			messageIndexes.clear();
			for (const [index, key] of messageKeys.entries()) {
				if (key !== undefined) messageIndexes.set(key, index);
			}
		};
		const tools = trackTools();
		let observedModel: ReturnType<typeof modelFrom> = {};
		let size = 0;
		let truncated = false;
		let replayFinished = initialized.protocolVersion !== 2;
		let finishReplay: (() => void) | undefined;
		const replayComplete = new Promise<void>((resolve) => {
			finishReplay = resolve;
		});
		const unsubscribe = client.onFrame((frame) => {
			if (frame.method !== "session/update") return;
			const params = record(frame.params);
			if (params.sessionId !== externalSessionId) return;
			const update = record(params.update);
			if (update.sessionUpdate === "replay_complete") {
				replayFinished = true;
				finishReplay?.();
				return;
			}
			const model = modelFrom(update);
			if (model.model) observedModel = model;
			const kind = text(update.sessionUpdate);
			const role = kind && Object.hasOwn(HISTORY_ROLES, kind) ? HISTORY_ROLES[kind] : undefined;
			const tool = role === "tool" ? tools.apply(update) : undefined;
			const value = tool?.text ?? updateText(update);
			if (!role || !value) return;
			const kept = value.slice(-HISTORY_MAX_TEXT);
			truncated ||= kept.length < value.length;
			if (tool) {
				const { toolName, toolStatus, callId } = tool;
				const index = callId ? messages.findIndex((entry) => entry.callId === callId) : -1;
				const message = { role, text: kept, toolName, toolStatus, callId };
				if (index >= 0) {
					size -= messages[index].text.length;
					messages[index] = message;
				} else {
					messages.push(message);
					messageKeys.push(undefined);
				}
			} else {
				const messageId = text(update.messageId);
				const messageKey = messageId === undefined ? undefined : `${role}:${messageId}`;
				const index = messageKey === undefined ? -1 : (messageIndexes.get(messageKey) ?? -1);
				const previous = index >= 0 ? messages[index] : undefined;
				const valueForMessage = kind?.endsWith("_chunk") && previous ? `${previous.text}${kept}` : kept;
				const message = { role, text: valueForMessage, ...(role === "assistant" && observedModel) };
				if (index >= 0) {
					size -= previous!.text.length;
					messages[index] = message;
				} else {
					if (messageKey !== undefined) messageIndexes.set(messageKey, messages.length);
					messages.push(message);
					messageKeys.push(messageKey);
				}
				size += valueForMessage.length;
				while (size > HISTORY_MAX_TEXT || messages.length > HISTORY_MAX_CHUNKS) {
					size -= messages.shift()!.text.length;
					messageKeys.shift();
					rebuildMessageIndexes();
					truncated = true;
				}
				return;
			}
			size += kept.length;
			while (size > HISTORY_MAX_TEXT || messages.length > HISTORY_MAX_CHUNKS) {
				size -= messages.shift()!.text.length;
				messageKeys.shift();
				rebuildMessageIndexes();
				truncated = true;
			}
		});
		try {
			const result = record(
				await client.request(
					initialized.protocolVersion === 2 ? "session/resume" : "session/load",
					initialized.protocolVersion === 2
						? { sessionId: externalSessionId, cwd, replayFrom: { type: "start" } }
						: { sessionId: externalSessionId, cwd, mcpServers: [] },
					{ timeoutMs: 120_000 },
				),
			);
			if (initialized.protocolVersion === 2 && !replayFinished) {
				let timer: ReturnType<typeof setTimeout> | undefined;
				try {
					await Promise.race([
						replayComplete,
						new Promise<never>((_, reject) => {
							timer = setTimeout(
								() => reject(new Error("ACP history replay timed out")),
								ACP_HISTORY_REPLAY_TIMEOUT_MS,
							);
						}),
					]);
				} finally {
					if (timer !== undefined) clearTimeout(timer);
				}
			}
			const returned = record(result.session);
			const resultId = sessionId(result) ?? sessionId(returned);
			const resultCwd = text(result.cwd) ?? text(returned.cwd);
			if ((resultId && resultId !== externalSessionId) || (resultCwd && resultCwd !== cwd)) {
				throw new Error("ACP agent returned history from a different session or project");
			}
			const loaded = modelFrom(result);
			return {
				externalSessionId,
				cwd,
				model: loaded.model ?? observedModel.model,
				modelProvider: loaded.model ? loaded.modelProvider : observedModel.modelProvider,
				messages,
				truncated,
				...(initialized.protocolVersion === 2
					? { stateFreshness: "replayed" as const, replayState: "complete" as const, observedAt: Date.now() }
					: {}),
			};
		} finally {
			unsubscribe();
		}
	} finally {
		await client.close();
	}
}

function acpApproval(params: WireRecord, expectedSession: string, cwd: string): AgentApproval | undefined {
	if (params.sessionId !== expectedSession || !Array.isArray(params.options) || params.options.length > 16) return;
	const optionIds = new Set<string>();
	let allowOnce: string | undefined;
	for (const value of params.options) {
		const option = record(value);
		const id = approvalId(option.optionId);
		if (!id || optionIds.has(id)) return;
		optionIds.add(id);
		if (option.kind === "allow_once") {
			if (allowOnce) return;
			allowOnce = id;
		}
	}
	if (!allowOnce) return;
	const tool = record(params.toolCall);
	const operationId = approvalId(tool.toolCallId);
	if (!operationId || tool.status !== "pending" || Object.hasOwn(record(tool._meta), "opencode/child-session")) return;
	const input = record(tool.rawInput);
	const keys = Object.keys(input);
	if (tool.args != null) {
		const args = record(tool.args);
		if (Object.keys(args).length !== keys.length || keys.some((key) => args[key] !== input[key])) return;
	}
	const accept = { outcome: { outcome: "selected", optionId: allowOnce } };
	if (tool.kind === "execute" && (tool.name === "shell" || tool.name === "bash")) {
		const hasVerifiedWorkdir =
			input.cwd === undefined
				? input.workdir === cwd || input.workdir === "."
				: input.cwd === cwd && input.workdir === undefined;
		if (
			!operationText(input.command) ||
			!hasVerifiedWorkdir ||
			(input.timeout !== undefined && !nonNegativeInteger(input.timeout)) ||
			(input.description !== undefined && !operationText(input.description)) ||
			(input.background !== undefined && input.background !== false) ||
			keys.some((key) => !["command", "cwd", "workdir", "timeout", "description", "background"].includes(key))
		)
			return;
		const details = approvalDetails({ ...input, cwd });
		if (details) return { request: { kind: "command", operationId, title: "Run command", details }, accept };
	}
	if (tool.kind === "read" && tool.name === "read") {
		const readPath = input.path ?? input.filePath;
		if (
			!operationText(readPath) ||
			(input.path !== undefined && input.filePath !== undefined) ||
			(input.offset !== undefined && !nonNegativeInteger(input.offset)) ||
			(input.limit !== undefined && !nonNegativeInteger(input.limit)) ||
			keys.some((key) => !["path", "filePath", "offset", "limit"].includes(key)) ||
			!isAgentPathWithin(cwd, readPath)
		)
			return;
		const details = approvalDetails({ ...input, cwd });
		if (details)
			return {
				request: { kind: "tool", operationId, title: "Read file", details, reviewable: true },
				accept,
			};
	}
}

function nonNegativeInteger(value: unknown): boolean {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function prepareAcpSession(
	client: JsonRpcLineClient,
	profile: AcpClient,
	options: { cwd: string; externalSessionId?: string; checkCwd?: (cwd: string) => Promise<void> },
) {
	const { checkCwd } = options;
	const initialized = await initialize(client, profile);
	if (options.externalSessionId && !initialized.canResume && !initialized.canLoad) {
		throw new Error("ACP agent does not support resuming or loading sessions");
	}
	const setupMethod = !options.externalSessionId
		? "session/new"
		: initialized.canResume
			? "session/resume"
			: "session/load";
	// Some ACP adapters replay the active model as a notification before answering session/resume.
	let notification: WireRecord | undefined;
	const stopWatchingModel = client.onFrame((frame) => {
		if (!options.externalSessionId || frame.method !== "session/update") return;
		const params = record(frame.params);
		if (params.sessionId !== options.externalSessionId) return;
		const update = record(params.update);
		if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) notification = update;
	});
	const response = record(
		await client
			.request(
				setupMethod,
				{
					...(options.externalSessionId ? { sessionId: options.externalSessionId } : {}),
					cwd: options.cwd,
					mcpServers: [],
				},
				{ timeoutMs: 120_000 },
			)
			.finally(stopWatchingModel),
	);
	const reportedId = sessionId(response) ?? sessionId(record(response.session));
	const externalSessionId = options.externalSessionId ?? reportedId;
	if (!externalSessionId || (reportedId && reportedId !== externalSessionId)) {
		throw new Error("ACP agent did not open the requested session");
	}
	const reportedCwd = text(response.cwd) ?? text(record(response.session).cwd);
	if (reportedCwd && checkCwd) await checkCwd(reportedCwd);
	if (notification && (!Array.isArray(response.configOptions) || !response.configOptions.length)) {
		response.configOptions = notification.configOptions;
	}
	return { externalSessionId, reportedCwd, response, initialized };
}

export async function readAcpModels(
	process: LineProcess,
	profile: AcpClient,
	cwd: string,
	externalSessionId: string,
): Promise<AgentModelCatalog> {
	const client = new JsonRpcLineClient(process, "jsonrpc");
	try {
		const { response, reportedCwd } = await prepareAcpSession(client, profile, { cwd, externalSessionId });
		if (reportedCwd && reportedCwd !== cwd) throw new Error("ACP session belongs to a different project");
		return {
			current: modelFrom(response).model,
			reasoning: acpReasoning(response),
			options: Array.from(acpModels(response).values(), ({ id, label }) => ({ id, label })),
		};
	} finally {
		await client.close();
	}
}

export async function openAcp(
	client: JsonRpcLineClient,
	profile: AcpClient,
	options: {
		cwd: string;
		externalSessionId?: string;
		checkCwd?: (cwd: string) => Promise<void>;
		model?: string;
		reasoningEffort?: string;
		idempotencyKey?: string;
		requestApproval?: RequestAgentApproval;
	},
): Promise<ExternalAgentSession> {
	const { checkCwd } = options;
	const approvalHandler =
		profile === "opencode" && options.externalSessionId && checkCwd ? options.requestApproval : undefined;
	if (approvalHandler) client.trackServerApprovals();
	const { externalSessionId, reportedCwd, response, initialized } = await prepareAcpSession(client, profile, options);
	let verifiedApprovalCwd = approvalHandler && reportedCwd;
	if (approvalHandler && checkCwd && !verifiedApprovalCwd && initialized.canList) {
		try {
			const listedCwd = await findAcpApprovalCwd(client, options.cwd, externalSessionId);
			if (listedCwd) {
				await checkCwd(listedCwd);
				verifiedApprovalCwd = listedCwd;
			}
		} catch {
			// Preserve ordinary ACP sends when an older client cannot prove approval scope.
		}
	}
	const configured = options.model ? await selectModel(client, externalSessionId, response, options.model) : response;
	if (options.reasoningEffort) await selectReasoning(client, externalSessionId, configured, options.reasoningEffort);
	let prompting = false;
	let usableForApproval = true;
	return {
		externalSessionId,
		model: options.model ?? modelFrom(response).model,
		async prompt(prompt: string, observer: AgentTurnObserver): Promise<ExternalTurnResult> {
			if (observer.signal.aborted) return { status: "cancelled", resumable: false };
			// ACP v1 has no turn ID. Permit one outstanding prompt on the connection.
			if (prompting) return { status: "failed", errorMessage: "ACP already has an active prompt" };
			if (approvalHandler && verifiedApprovalCwd && !usableForApproval) {
				return { status: "failed", errorMessage: "The previous ACP prompt did not settle on this connection" };
			}
			prompting = true;
			let stopApprovals: (() => void) | undefined;
			let finalText = "";
			let stopped = false;
			let interactionDenied = false;
			const tools = trackTools();
			const v2 = initialized.protocolVersion === 2;
			let waitingForApproval = false;
			let requiresAction = false;
			let terminal = false;
			const stopTurn = () => {
				if (terminal) return;
				terminal = true;
				clearBackgroundWait();
				stopApprovals?.();
			};
			let backgroundWaitTimer: ReturnType<typeof setTimeout> | undefined;
			const clearBackgroundWait = () => {
				if (backgroundWaitTimer !== undefined) clearTimeout(backgroundWaitTimer);
				backgroundWaitTimer = undefined;
			};
			const reportActivity = () => {
				clearBackgroundWait();
				if (!terminal) observer.onStatus?.(waitingForApproval || requiresAction ? "waiting_user" : "running");
			};
			const scheduleBackgroundWait = () => {
				if (
					waitingForApproval ||
					requiresAction ||
					tools.hasActiveCalls() ||
					!finalText.trim() ||
					backgroundWaitTimer !== undefined
				)
					return;
				backgroundWaitTimer = setTimeout(() => {
					backgroundWaitTimer = undefined;
					observer.onStatus?.("waiting_external");
				}, ACP_BACKGROUND_WAIT_DELAY_MS);
			};
			const stopWatchingInteractions = client.onDeniedInteraction((sessionId) => {
				if (!terminal && (!sessionId || sessionId === externalSessionId)) interactionDenied = true;
			});
			// One inactivity window spans both prompt insertion and the v2 foreground stream.
			const deadline = new AbortController();
			let idleTimer: ReturnType<typeof setTimeout> | undefined;
			const touchActivity = () => {
				if (stopped) return;
				clearTimeout(idleTimer);
				idleTimer = setTimeout(() => {
					deadline.abort(
						new Error(stopped ? "ACP did not confirm cancellation" : "ACP session prompt idle timeout"),
					);
				}, observer.timeoutMs);
			};
			let promptMessageId: string | undefined;
			let sawPromptActivity = false;
			let pendingIdleUpdate: WireRecord | undefined;
			const observedUserMessages = new Set<string>();
			let finishPrompt!: (update: WireRecord) => void;
			const promptFinished = new Promise<WireRecord>((resolve) => {
				finishPrompt = resolve;
			});
			const acceptIdle = (update: WireRecord) => {
				// Freeze foreground output at idle, even if we still have to await insertion.
				if (sawPromptActivity || (promptMessageId && observedUserMessages.has(promptMessageId))) {
					stopTurn();
					finishPrompt(update);
				} else if (!promptMessageId && observedUserMessages.size) {
					pendingIdleUpdate ??= update;
				}
			};
			// The transport can deliver the response, terminal event and background updates
			// in one read. Record insertion before the next frame, not after awaiting the RPC.
			const onInserted = (result: unknown) => {
				promptMessageId = text(record(result).messageId);
				if (pendingIdleUpdate && promptMessageId && observedUserMessages.has(promptMessageId)) {
					acceptIdle(pendingIdleUpdate);
				}
				touchActivity();
			};
			const unsubscribe = client.onFrame((frame) => {
				if (terminal || frame.method !== "session/update") return;
				const params = record(frame.params);
				if (text(params.sessionId) !== externalSessionId) return;
				touchActivity();
				const update = record(params.update);
				const kind = text(update.sessionUpdate);
				if (v2 && (kind === "user_message" || kind === "user_message_chunk")) {
					const messageId = text(update.messageId);
					if (messageId && !observedUserMessages.has(messageId)) {
						pendingIdleUpdate = undefined;
						observedUserMessages.add(messageId);
					}
				}
				if (v2 && kind === "state_update") {
					if (update.state === "idle") acceptIdle(update);
					if (update.state === "running" || update.state === "requires_action") {
						pendingIdleUpdate = undefined;
						sawPromptActivity = true;
						requiresAction = update.state === "requires_action";
						reportActivity();
					}
				}
				if (kind === "agent_message_chunk" || kind === "agent_message" || kind === "agent_thought_chunk") {
					const textValue = updateText(update);
					if (!textValue) return;
					reportActivity();
					sawPromptActivity = true;
					if (kind === "agent_thought_chunk") {
						observer.emit({ type: "thinking_delta", text: textValue });
					} else {
						if (textValue.trim()) interactionDenied = false;
						finalText = appendOutput(finalText, textValue);
						observer.emit({ type: "text_delta", text: textValue });
					}
				}
				if (kind === "tool_call" || kind === "tool_call_update" || kind === "tool_call_content_chunk") {
					// A queued tool is ordinary work. Only an explicit interaction requires the user.
					reportActivity();
					const tool = tools.apply(update);
					if (!tool) return;
					const { first, toolName, toolStatus, callId } = tool;
					if (first && toolName) observer.emit({ type: "tool_started", toolName, callId });
					observer.emit({
						type: "tool_output",
						text: tool.text,
						callId,
						snapshot: { toolName, toolStatus },
						isError: toolStatus === "failed",
					});
				}
				if (kind === "usage_update") scheduleBackgroundWait();
			});
			const abort = () => {
				if (terminal) return;
				touchActivity();
				stopped = true;
				stopApprovals?.();
				void client.notify("session/cancel", { sessionId: externalSessionId }).catch(() => undefined);
			};
			observer.signal.addEventListener("abort", abort, { once: true });
			try {
				const approvalCwd = verifiedApprovalCwd;
				if (approvalHandler && approvalCwd) {
					stopApprovals = client.watchApprovals(
						(_method, params) => acpApproval(params, externalSessionId, approvalCwd),
						async (request, signal) => {
							waitingForApproval = true;
							reportActivity();
							try {
								return await approvalHandler(request, signal);
							} finally {
								waitingForApproval = false;
								reportActivity();
							}
						},
						observer.timeoutMs,
					);
				}
				touchActivity();
				let result = record(
					await client.request(
						"session/prompt",
						{
							sessionId: externalSessionId,
							prompt: [{ type: "text", text: prompt }],
							...(v2 && options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
						},
						{
							timeoutSignal: deadline.signal,
							onResult: v2 ? onInserted : undefined,
							onSettled: v2 ? undefined : stopTurn,
						},
					),
				);
				if (v2) {
					if (!promptMessageId) {
						usableForApproval = false;
						return { status: "failed", text: finalText, errorMessage: "ACP v2 did not confirm prompt insertion" };
					}
					result = await client.untilExit(promptFinished, deadline.signal, "ACP session prompt");
				}
				// usage_update describes context occupancy. Only the terminal frame carries turn usage.
				const stopReason = text(result.stopReason);
				const usage = parseAgentTurnUsage(result.usage);
				if (v2 && stopReason === "error") {
					return {
						status: "failed",
						text: finalText,
						usage,
						errorMessage: text(record(result.error).message) ?? "ACP v2 turn failed",
					};
				}
				if (stopReason === "cancelled") return { status: "cancelled", text: finalText, usage };
				if (["max_tokens", "max_turn_requests", "refusal"].includes(stopReason ?? ""))
					return { status: "failed", text: finalText, usage, errorMessage: `ACP turn ended: ${stopReason}` };
				if (stopReason === "end_turn") {
					const notice = finalText.trim();
					if (!notice || interactionDenied) {
						return {
							status: "failed",
							text: finalText || undefined,
							usage,
							errorMessage: interactionDenied
								? "The external agent did not reply after an interactive request was declined. Open the session in its own app to continue."
								: "The external agent ended its turn without a final answer.",
						};
					}
					if (
						profile === "antigravity" &&
						/^⚠\uFE0F? Individual quota reached\. Please upgrade your subscription to increase your limits\. Resets in (?:\d+h)?(?:\d+m)?\d+s\.$/u.test(
							notice,
						)
					)
						return { status: "failed", usage, errorMessage: notice, resumable: false };
					return { status: "completed", text: finalText, usage };
				}
				usableForApproval = false;
				return {
					status: "unconfirmed",
					text: finalText,
					usage,
					errorMessage: stopped
						? "ACP did not confirm cancellation"
						: `ACP returned an unrecognized stop reason: ${stopReason ?? "missing"}`,
				};
			} catch (error) {
				usableForApproval = false;
				return {
					status: "unconfirmed",
					text: finalText,
					errorMessage: error instanceof Error ? error.message : String(error),
				};
			} finally {
				clearTimeout(idleTimer);
				stopTurn();
				prompting = false;
				unsubscribe();
				stopWatchingInteractions();
				observer.signal.removeEventListener("abort", abort);
			}
		},
		close: () => client.close(),
	};
}

/**
 * Create a new ACP session and return a live session handle.
 *
 * The caller owns the returned handle and must close it after the session ID
 * has been recorded or when the session is no longer needed.
 */
export async function createAcpSession(
	process: LineProcess,
	profile: AcpClient,
	options: { cwd: string; model?: string; reasoningEffort?: string },
): Promise<ExternalAgentSession> {
	const client = new JsonRpcLineClient(process, "jsonrpc");
	try {
		return await openAcp(client, profile, options);
	} catch (error) {
		await client.kill().catch(() => undefined);
		throw error;
	}
}
