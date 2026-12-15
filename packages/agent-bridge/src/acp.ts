import {
	type AgentApproval,
	approvalDetails,
	approvalId,
	operationText,
	type RequestAgentApproval,
} from "./approval.js";
import type { AgentCatalogPage, AgentHistoryMessage, AgentSessionHistory } from "./contracts.js";
import { AgentRequestRejected, JsonRpcLineClient, type LineProcess, record, text, type WireRecord } from "./process.js";
import { type AgentTurnObserver, appendOutput, type ExternalAgentSession, type ExternalTurnResult } from "./turn.js";
import { parseAgentTurnUsage } from "./usage.js";

type AcpClient = "opencode" | "antigravity";

// The CLI timeout is an inactivity window for ACP streams. The request itself
// gets a longer protocol deadline so a live thinking stream is not cut off.
const ACP_PROTOCOL_REQUEST_TIMEOUT_MS = 60 * 60 * 1_000;

interface AcpInitialization {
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

function initializeParams(client: AcpClient) {
	return {
		protocolVersion: 1,
		clientInfo: { name: "agent567", title: "567 Agent", version: "1.0.0" },
		clientCapabilities: {
			fs: { readTextFile: false, writeTextFile: false },
			terminal: false,
		},
		_meta: { "agent567/client": client },
	};
}

async function initialize(client: JsonRpcLineClient, profile: AcpClient): Promise<AcpInitialization> {
	const result = record(await client.request("initialize", initializeParams(profile)));
	if (result.protocolVersion !== 1) {
		throw new Error(`Unsupported ACP protocol version: ${String(result.protocolVersion)}`);
	}
	const capabilities = record(result.agentCapabilities);
	if (capabilities.sessionCapabilities && typeof capabilities.sessionCapabilities !== "object") {
		throw new Error("ACP server returned invalid session capabilities");
	}
	const sessionCapabilities = record(capabilities.sessionCapabilities ?? capabilities.session_capabilities);
	return {
		canLoad: (capabilities.loadSession ?? capabilities.load_session) === true,
		canList: supportsSessionMethod(sessionCapabilities.list),
		canResume: supportsSessionMethod(sessionCapabilities.resume),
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

function updateText(update: Record<string, unknown>): string | undefined {
	if (typeof update.content === "string") return text(update.content);
	const content = record(update.content);
	return text(content.text) ?? text(update.text);
}

function modelFrom(value: unknown): { model?: string; modelProvider?: string } {
	const row = record(value);
	const options = Array.isArray(row.configOptions) ? row.configOptions.map(record) : [];
	const modelOption = options.find((option) => option.category === "model");
	return {
		model:
			text(record(row.models).currentModelId) ??
			text(modelOption?.currentValue) ??
			text(row.model) ??
			text(row.modelId),
		modelProvider: text(row.provider) ?? text(row.modelProvider),
	};
}

async function selectModel(client: JsonRpcLineClient, id: string, response: Record<string, unknown>, model: string) {
	if (modelFrom(response).model === model) return;
	const models = record(response.models).availableModels;
	if (Array.isArray(models) && models.some((item) => record(item).modelId === model)) {
		await client.request("session/set_model", { sessionId: id, modelId: model });
		return;
	}
	const options = Array.isArray(response.configOptions) ? response.configOptions.map(record) : [];
	const modelOption = options.find((option) => option.category === "model" && option.type === "select");
	const configId = text(modelOption?.id);
	const choices = Array.isArray(modelOption?.options) ? modelOption.options.map(record) : [];
	const available = choices.flatMap((choice) =>
		Array.isArray(choice.options) ? choice.options.map(record) : [choice],
	);
	if (!configId || !available.some((choice) => choice.value === model)) {
		throw new Error(`ACP agent did not advertise the requested model: ${model}`);
	}
	const changed = await client.request("session/set_config_option", { sessionId: id, configId, value: model });
	if (modelFrom(changed).model !== model) throw new Error(`ACP agent did not select the requested model: ${model}`);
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
		return await readAcpPage(client, cwd, cursor);
	} finally {
		await client.close();
	}
}

async function readAcpPage(
	client: JsonRpcLineClient,
	cwd: string,
	cursor?: string,
	verification?: { timeoutMs: number },
): Promise<AgentCatalogPage> {
	try {
		const result = record(await client.request("session/list", { cwd, ...(cursor ? { cursor } : {}) }, verification));
		const rows = Array.isArray(result.sessions) ? result.sessions : [];
		const sessions = rows.flatMap((entry): AgentCatalogPage["sessions"][number][] => {
			const row = record(entry);
			const externalSessionId = sessionId(row);
			if (!externalSessionId) return [];
			const sessionCwd = text(row.cwd);
			if (verification && !sessionCwd) return [];
			if (sessionCwd && sessionCwd !== cwd) return [];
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
		const result = await readAcpPage(client, cwd, cursor, { timeoutMs: remaining });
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

const HISTORY_ROLES: Readonly<Partial<Record<string, AgentHistoryMessage["role"]>>> = {
	user_message_chunk: "user",
	agent_thought_chunk: "thinking",
	agent_message_chunk: "assistant",
	tool_call_update: "tool",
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
		if (!initialized.canLoad) throw new Error("ACP agent does not support loading session history");
		const messages: AgentHistoryMessage[] = [];
		let observedModel: ReturnType<typeof modelFrom> = {};
		let size = 0;
		let truncated = false;
		const unsubscribe = client.onFrame((frame) => {
			if (frame.method !== "session/update") return;
			const params = record(frame.params);
			if (params.sessionId !== externalSessionId) return;
			const update = record(params.update);
			const model = modelFrom(update);
			if (model.model) observedModel = model;
			const kind = text(update.sessionUpdate);
			const role = kind && Object.hasOwn(HISTORY_ROLES, kind) ? HISTORY_ROLES[kind] : undefined;
			const value = updateText(update);
			if (!role || !value) return;
			const kept = value.slice(-HISTORY_MAX_TEXT);
			truncated ||= kept.length < value.length;
			messages.push({ role, text: kept });
			size += kept.length;
			while (size > HISTORY_MAX_TEXT || messages.length > HISTORY_MAX_CHUNKS) {
				size -= messages.shift()!.text.length;
				truncated = true;
			}
		});
		try {
			const result = record(
				await client.request(
					"session/load",
					{ sessionId: externalSessionId, cwd, mcpServers: [] },
					{ timeoutMs: 120_000 },
				),
			);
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
		if (
			!operationText(input.path ?? input.filePath) ||
			(input.path !== undefined && input.filePath !== undefined) ||
			(input.offset !== undefined && !nonNegativeInteger(input.offset)) ||
			(input.limit !== undefined && !nonNegativeInteger(input.limit)) ||
			keys.some((key) => !["path", "filePath", "offset", "limit"].includes(key))
		)
			return;
		const details = approvalDetails({ ...input, cwd });
		if (details) return { request: { kind: "tool", operationId, title: "Read file", details }, accept };
	}
}

function nonNegativeInteger(value: unknown): boolean {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export async function openAcp(
	client: JsonRpcLineClient,
	profile: AcpClient,
	options: {
		cwd: string;
		externalSessionId?: string;
		checkCwd?: (cwd: string) => Promise<void>;
		model?: string;
		requestApproval?: RequestAgentApproval;
	},
): Promise<ExternalAgentSession> {
	const { checkCwd } = options;
	const approvalHandler =
		profile === "opencode" && options.externalSessionId && checkCwd ? options.requestApproval : undefined;
	if (approvalHandler) client.trackServerApprovals();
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
	let resumedModel: string | undefined;
	const stopWatchingModel = client.onFrame((frame) => {
		if (!options.externalSessionId || frame.method !== "session/update") return;
		const params = record(frame.params);
		if (params.sessionId !== options.externalSessionId) return;
		const update = record(params.update);
		if (update.sessionUpdate === "config_option_update") resumedModel = modelFrom(update).model ?? resumedModel;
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
	if (options.model) await selectModel(client, externalSessionId, response, options.model);
	let prompting = false;
	let usableForApproval = true;
	return {
		externalSessionId,
		model: options.model ?? modelFrom(response).model ?? resumedModel,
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
			const stopWatchingInteractions = client.onDeniedInteraction((sessionId) => {
				if (!sessionId || sessionId === externalSessionId) interactionDenied = true;
			});
			let idleTimer: ReturnType<typeof setTimeout> | undefined;
			let rejectIdle!: (error: Error) => void;
			const idleTimeout = new Promise<never>((_, reject) => {
				rejectIdle = reject;
			});
			const touchActivity = () => {
				if (idleTimer !== undefined) clearTimeout(idleTimer);
				idleTimer = setTimeout(() => rejectIdle(new Error("ACP session prompt idle timeout")), observer.timeoutMs);
			};
			const unsubscribe = client.onFrame((frame) => {
				if (frame.method !== "session/update") return;
				const params = record(frame.params);
				if (text(params.sessionId) !== externalSessionId) return;
				touchActivity();
				const update = record(params.update);
				const kind = text(update.sessionUpdate);
				const textValue = updateText(update);
				if (kind === "agent_message_chunk" && textValue) {
					finalText = appendOutput(finalText, textValue);
					observer.emit({ type: "text_delta", text: textValue });
				}
				if (kind === "agent_thought_chunk" && textValue) observer.emit({ type: "thinking_delta", text: textValue });
				if ((kind === "tool_call" || kind === "tool_call_update") && textValue)
					observer.emit({ type: "tool_started", toolName: textValue });
			});
			const abort = () => {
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
						approvalHandler,
						observer.timeoutMs,
					);
				}
				const result = record(
					await (async () => {
						touchActivity();
						try {
							return await Promise.race([
								client.request(
									"session/prompt",
									{ sessionId: externalSessionId, prompt: [{ type: "text", text: prompt }] },
									{ timeoutMs: ACP_PROTOCOL_REQUEST_TIMEOUT_MS, onSettled: stopApprovals },
								),
								idleTimeout,
							]);
						} finally {
							if (idleTimer !== undefined) clearTimeout(idleTimer);
						}
					})(),
				);
				const stopReason = text(result.stopReason);
				usableForApproval = ["end_turn", "cancelled", "max_tokens", "max_turn_requests", "refusal"].includes(
					stopReason ?? "",
				);
				// usage_update is session context occupancy. The prompt response describes this turn.
				const usage = parseAgentTurnUsage(result.usage);
				if (stopReason === "cancelled") return { status: "cancelled", text: finalText, usage };
				if (["max_tokens", "max_turn_requests", "refusal"].includes(stopReason ?? ""))
					return { status: "failed", text: finalText, usage, errorMessage: `ACP turn ended: ${stopReason}` };
				if (stopReason === "end_turn") {
					const notice = finalText.trim();
					if (!notice) {
						return {
							status: "failed",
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
				stopApprovals?.();
				prompting = false;
				unsubscribe();
				stopWatchingInteractions();
				observer.signal.removeEventListener("abort", abort);
			}
		},
		close: () => client.close(),
	};
}
