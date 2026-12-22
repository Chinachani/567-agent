import { approvalId, type RequestAgentApproval } from "./approval.js";
import { codexApproval, codexFileDetails } from "./codex-approval.js";
import { type CodexRolloutReader, loadCodexHistoryUsage } from "./codex-history-usage.js";
import { CodexUsageCounter } from "./codex-usage.js";
import type {
	AgentCatalogPage,
	AgentCatalogSession,
	AgentHistoryMessage,
	AgentModelCatalog,
	AgentSessionHistory,
} from "./contracts.js";
import {
	AgentRequestRejected,
	contentText,
	JsonRpcLineClient,
	type LineProcess,
	record,
	text,
	type WireRecord,
} from "./process.js";
import { type AgentTurnObserver, appendOutput, type ExternalAgentSession, runTurn } from "./turn.js";

class CodexActiveWriterError extends Error {
	readonly agentErrorCode = "session_writer_conflict" as const;

	constructor(error: unknown) {
		super(
			"Codex thread is already open in another client. Close that Codex session or finish its current turn, then retry.",
			{ cause: error },
		);
		this.name = "CodexActiveWriterError";
	}
}

function normalizeCodexError(error: unknown): unknown {
	if (error instanceof AgentRequestRejected && /already has an active writer/iu.test(error.message)) {
		return new CodexActiveWriterError(error);
	}
	return error;
}

async function requestCodex<T>(request: () => Promise<T>): Promise<T> {
	try {
		return await request();
	} catch (error) {
		throw normalizeCodexError(error);
	}
}

async function initialize(client: JsonRpcLineClient): Promise<void> {
	await client.request("initialize", {
		clientInfo: { name: "agent567", title: "567 Agent", version: "0.1.0" },
		capabilities: { experimentalApi: true },
	});
	await client.notify("initialized");
}

const UNFILTERED_CURSOR_PREFIX = "567agent:codex:all:";

function codexPathKey(value: unknown): string | undefined {
	const raw = text(value);
	if (!raw) return;
	let path = raw.trim();
	if (/^file:/iu.test(path)) {
		try {
			const url = new URL(path);
			path = decodeURIComponent(url.pathname);
			if (url.hostname) path = `//${url.hostname}${path}`;
			if (/^\/[A-Za-z]:\//u.test(path)) path = path.slice(1);
		} catch {
			// Keep the original path when an older client returns a malformed file URI.
		}
	}
	path = path.replaceAll("\\", "/");
	path = path.startsWith("//") ? `//${path.slice(2).replaceAll(/\/{2,}/gu, "/")}` : path.replaceAll(/\/{2,}/gu, "/");
	if (path.length > 1) path = path.replace(/\/+$/u, "");
	if (/^[A-Za-z]:\//u.test(path) || path.startsWith("//")) path = path.toLowerCase();
	return path || "/";
}

function sameCodexPath(first: unknown, second: unknown): boolean {
	const left = codexPathKey(first);
	const right = codexPathKey(second);
	return left !== undefined && left === right;
}

export async function readCodexCatalog(process: LineProcess, cwd: string, cursor?: string): Promise<AgentCatalogPage> {
	const client = new JsonRpcLineClient(process, "codex");
	try {
		await initialize(client);
		return await listCodexCatalog(client, cwd, cursor);
	} finally {
		await client.close();
	}
}

async function codexModels(client: JsonRpcLineClient) {
	const models = new Map<string, AgentModelCatalog["options"][number]>();
	const seen = new Set<string>();
	let cursor: string | undefined;
	do {
		const response = record(await client.request("model/list", { cursor, limit: 100, includeHidden: false }));
		if (!Array.isArray(response.data)) throw new Error("Codex returned an invalid model list");
		for (const item of response.data) {
			const row = record(item);
			const id = text(row.model) ?? text(row.id);
			if (id && id.length <= 512 && row.hidden !== true) {
				const options = Array.isArray(row.supportedReasoningEfforts)
					? row.supportedReasoningEfforts.slice(0, 32).flatMap((value) => {
							const effort = text(record(value).reasoningEffort);
							return effort && effort.length <= 128 ? [{ id: effort, label: effort }] : [];
						})
					: [];
				const defaultEffort = text(row.defaultReasoningEffort);
				models.set(id, {
					id,
					label: text(row.displayName)?.slice(0, 256) ?? id,
					...(options.length && {
						reasoning: {
							options,
							default: options.some((option) => option.id === defaultEffort) ? defaultEffort : undefined,
						},
					}),
				});
			}
			if (models.size >= 2048) return models;
		}
		cursor = text(response.nextCursor);
		if (!cursor || seen.has(cursor)) break;
		seen.add(cursor);
	} while (seen.size < 24);
	return models;
}

export async function readCodexModels(process: LineProcess, cwd: string, threadId: string): Promise<AgentModelCatalog> {
	const client = new JsonRpcLineClient(process, "codex");
	try {
		await initialize(client);
		const thread = await assertCodexTarget(client, cwd, threadId);
		return {
			current: thread.model,
			options: Array.from((await codexModels(client)).values()),
		};
	} finally {
		await client.close();
	}
}

export async function forkCodex(
	process: LineProcess,
	cwd: string,
	threadId: string,
	localManaged = false,
): Promise<NonNullable<AgentCatalogPage["sessions"][number]>> {
	const client = new JsonRpcLineClient(process, "codex");
	try {
		await initialize(client);
		if (localManaged) await assertCodexTarget(client, cwd, threadId);
		const response = record(
			await requestCodex(() =>
				client.request("thread/fork", {
					threadId,
					cwd,
					excludeTurns: true,
					sandbox: "read-only",
					approvalPolicy: "never",
					...(localManaged && { config: { thread_unload_delay_secs: 0 } }),
				}),
			),
		);
		const thread = record(response.thread);
		const externalSessionId = text(thread.id);
		if (!externalSessionId || externalSessionId === threadId || !sameCodexPath(thread.cwd, cwd)) {
			throw new Error("Codex returned an invalid forked thread");
		}
		if (localManaged) await unsubscribeCodex(client, externalSessionId);
		return {
			externalSessionId,
			cwd,
			model: text(thread.model) ?? text(response.model),
			modelProvider: text(thread.modelProvider) ?? text(response.modelProvider),
			title: (text(thread.name) ?? text(thread.preview))?.slice(0, 160),
			updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt * 1000 : undefined,
			section: (() => {
				const section = record(thread.section);
				const id = text(section.id);
				const name = text(section.name);
				return id && name ? { id, name } : undefined;
			})(),
		};
	} finally {
		await client.close();
	}
}

const HISTORY_ITEMS = 80;

function methodUnavailable(error: unknown, method: string): boolean {
	return (
		error instanceof AgentRequestRejected &&
		(error.requestCode === -32601 ||
			(error.requestCode === -32600 &&
				["`", "'", '"'].some((quote) => error.message.includes(`unknown variant ${quote}${method}${quote}`))))
	);
}

async function checkedThread(client: JsonRpcLineClient, cwd: string, threadId: string, includeTurns: boolean) {
	const thread = record(record(await client.request("thread/read", { threadId, includeTurns })).thread);
	if (thread.id !== threadId || !sameCodexPath(thread.cwd, cwd)) {
		throw new Error("Codex returned a different thread or project directory");
	}
	return thread;
}

async function recentCodexItems(client: JsonRpcLineClient, cwd: string, threadId: string, thread: WireRecord) {
	if (thread.historyMode !== "legacy") {
		try {
			const page = record(
				await client.request("thread/items/list", { threadId, limit: HISTORY_ITEMS, sortDirection: "desc" }),
			);
			if (!Array.isArray(page.data)) throw new Error("Codex returned an invalid history page");
			return {
				entries: page.data.slice(0, HISTORY_ITEMS),
				truncated: page.nextCursor != null || page.data.length > HISTORY_ITEMS,
			};
		} catch (error) {
			if (!methodUnavailable(error, "thread/items/list")) throw error;
		}
	}
	const legacy = await checkedThread(client, cwd, threadId, true);
	if (!Array.isArray(legacy.turns)) throw new Error("Codex returned invalid legacy history");
	const entries: WireRecord[] = [];
	for (let turnIndex = legacy.turns.length - 1; turnIndex >= 0; turnIndex--) {
		const turn = record(legacy.turns[turnIndex]);
		if (!Array.isArray(turn.items)) continue;
		for (let index = turn.items.length - 1; index >= 0; index--) {
			if (entries.length >= HISTORY_ITEMS) return { entries, truncated: true };
			const item = record(turn.items[index]);
			entries.push({ item, turnId: turn.id, startedAtMs: item.startedAtMs ?? turn.startedAtMs });
		}
	}
	return { entries, truncated: false };
}

export async function readCodexHistory(
	process: LineProcess,
	cwd: string,
	threadId: string,
	localManaged = false,
	readRollout?: CodexRolloutReader,
): Promise<AgentSessionHistory> {
	const client = new JsonRpcLineClient(process, "codex");
	try {
		await initialize(client);
		if (localManaged || readRollout) await assertCodexTarget(client, cwd, threadId);
		const thread = await checkedThread(client, cwd, threadId, false);
		const { entries, truncated } = await recentCodexItems(client, cwd, threadId, thread);
		const historyUsage = readRollout
			? await loadCodexHistoryUsage(client, thread, threadId, cwd, readRollout)
			: undefined;
		const attributed = new Set<string>();
		const messages: AgentHistoryMessage[] = [];
		for (const entry of entries) {
			const entryRecord = record(entry);
			const item = record(entryRecord.item);
			const type = text(item.type);
			const turnId = text(entryRecord.turnId);
			const identity = turnId ? { turnId } : {};
			const atValue = entryRecord.startedAtMs;
			const at = typeof atValue === "number" ? atValue : undefined;
			if (type === "userMessage") {
				const textValue = contentText(item.content);
				if (textValue) messages.push({ ...identity, role: "user", text: textValue.slice(0, 16 * 1024), at });
			} else if (type === "agentMessage" && text(item.text)) {
				const id = turnId;
				const stats = id && !attributed.has(id) ? historyUsage?.turns?.get(id) : undefined;
				if (id && stats) attributed.add(id);
				messages.push({
					...identity,
					role: "assistant",
					text: text(item.text)!.slice(0, 16 * 1024),
					at,
					...(stats && { usage: stats.usage, model: stats.model }),
				});
			} else if (type === "reasoning" && Array.isArray(item.summary)) {
				const summary = publicSummary(item.summary);
				if (summary) messages.push({ ...identity, role: "thinking", text: summary.slice(0, 16 * 1024), at });
			} else if (type === "commandExecution") {
				const output = [text(item.command), text(item.aggregatedOutput)].filter(Boolean).join("\n");
				if (output) messages.push({ ...identity, role: "tool", text: output.slice(0, 16 * 1024), at });
			}
		}
		const total = messages.reduce((sum, message) => sum + message.text.length, 0);
		const limit = 128 * 1024;
		let remaining = limit;
		const bounded: AgentHistoryMessage[] = [];
		for (const message of messages) {
			if (remaining <= 0) break;
			const textValue = message.text.slice(0, remaining);
			bounded.push({ ...message, text: textValue });
			remaining -= textValue.length;
		}
		return {
			externalSessionId: threadId,
			cwd,
			model: text(thread.model),
			modelProvider: text(thread.modelProvider),
			messages: bounded.reverse(),
			truncated: total > limit || bounded.length < messages.length || truncated,
			...(historyUsage && { usageSummary: { own: historyUsage.own, withSubagents: historyUsage.withSubagents } }),
		};
	} finally {
		await client.close();
	}
}

async function listCodexCatalog(
	client: JsonRpcLineClient,
	cwd: string,
	cursor?: string,
	threadIds?: readonly string[],
): Promise<AgentCatalogPage> {
	const unfiltered = cursor?.startsWith(UNFILTERED_CURSOR_PREFIX) ?? false;
	const nativeCursor = unfiltered ? cursor?.slice(UNFILTERED_CURSOR_PREFIX.length) : cursor;
	const params = {
		...(unfiltered ? {} : { cwd }),
		...(nativeCursor ? { cursor: nativeCursor } : {}),
		limit: threadIds?.length ?? 50,
		...(threadIds && { includedThreadIds: threadIds }),
		sortKey: "updated_at",
		currentAccountOnly: true,
		modelProviders: [],
		useStateDbOnly: true,
	};
	let page = await requestCodexThreadList(client, params);
	let useUnfilteredCursor = unfiltered;
	let sessions = filterCodexCatalog(page, cwd, threadIds);
	// Codex applies cwd as an exact string filter. A symlink, Windows casing, or
	// file URI can therefore hide a valid session before it reaches our local
	// path comparison. Retry from the beginning without the server-side cwd
	// filter, then keep only the requested project in this process.
	const pageSize = threadIds?.length ?? 50;
	const serverMayHaveMoreRows = Array.isArray(page.data) && page.data.length >= pageSize && page.nextCursor != null;
	if (!unfiltered && !nativeCursor && (sessions.length === 0 || (!threadIds && serverMayHaveMoreRows))) {
		page = await requestCodexThreadList(client, {
			...(threadIds && { includedThreadIds: threadIds }),
			limit: pageSize,
			sortKey: "updated_at",
			currentAccountOnly: true,
			modelProviders: [],
			useStateDbOnly: true,
		});
		sessions = filterCodexCatalog(page, cwd, threadIds);
		useUnfilteredCursor = true;
	}
	return {
		sessions,
		nextCursor: text(page.nextCursor)
			? `${useUnfilteredCursor ? UNFILTERED_CURSOR_PREFIX : ""}${text(page.nextCursor)}`
			: undefined,
	};
}

async function requestCodexThreadList(client: JsonRpcLineClient, params: WireRecord): Promise<WireRecord> {
	try {
		return record(await client.request("thread/list", params));
	} catch (error) {
		if (!(error instanceof AgentRequestRejected) || ![-32600, -32601].includes(error.requestCode ?? 0)) throw error;
		const { currentAccountOnly: _account, modelProviders: _providers, useStateDbOnly: _stateDb, ...legacy } = params;
		return record(await client.request("thread/list", legacy));
	}
}

function filterCodexCatalog(
	page: WireRecord,
	cwd: string,
	threadIds?: readonly string[],
): AgentCatalogPage["sessions"] {
	if (!Array.isArray(page.data)) throw new Error("Codex returned an invalid thread catalog");
	return page.data.flatMap((entry) => {
		const row = record(entry);
		const externalSessionId = text(row.id);
		if (
			!externalSessionId ||
			(threadIds && !threadIds.includes(externalSessionId)) ||
			!sameCodexPath(row.cwd, cwd) ||
			row.ephemeral === true ||
			text(row.parentThreadId) ||
			"subagent" in record(row.source)
		)
			return [];
		const section = record(row.section);
		const sectionId = text(section.id);
		const sectionName = text(section.name);
		return [
			{
				externalSessionId,
				cwd,
				title: (text(row.name) ?? text(row.preview))?.slice(0, 160),
				updatedAt:
					typeof row.updatedAt === "number" && Number.isFinite(row.updatedAt) ? row.updatedAt * 1000 : undefined,
				section: sectionId && sectionName ? { id: sectionId, name: sectionName } : undefined,
				model: text(row.model),
				modelProvider: text(row.modelProvider),
			},
		];
	});
}

async function assertCodexTarget(client: JsonRpcLineClient, cwd: string, threadId: string) {
	const { sessions } = await listCodexCatalog(client, cwd, undefined, [threadId]);
	if (sessions.length === 0)
		throw new Error("The Codex thread is no longer visible in this account and project. Refresh the list.");
	return sessions[0];
}

export async function lookupCodexSessions(process: LineProcess, cwd: string, threadIds: readonly string[]) {
	const client = new JsonRpcLineClient(process, "codex");
	try {
		await initialize(client);
		const sessions: AgentCatalogSession[] = [];
		for (let offset = 0; offset < threadIds.length; offset += 50) {
			const page = await listCodexCatalog(client, cwd, undefined, threadIds.slice(offset, offset + 50));
			sessions.push(...page.sessions);
		}
		return sessions;
	} finally {
		await client.close();
	}
}

export type CodexTurnSnapshot = {
	readonly status: "inProgress" | "completed" | "cancelled" | "failed";
	readonly text?: string;
	readonly errorMessage?: string;
};

export async function readCodexTurn(
	process: LineProcess,
	cwd: string,
	threadId: string,
	turnId: string,
): Promise<CodexTurnSnapshot | undefined> {
	const client = new JsonRpcLineClient(process, "codex");
	try {
		await initialize(client);
		await assertCodexTarget(client, cwd, threadId);
		const thread = await checkedThread(client, cwd, threadId, false);
		const turn = await findCodexTurn(client, cwd, threadId, turnId, thread.historyMode === "legacy");
		if (!turn) return;
		if (turn.status === "inProgress") return { status: "inProgress" };
		const output = await readCodexTurnOutput(client, threadId, turnId, turn.items);
		switch (turn.status) {
			case "completed":
				return { status: "completed", text: output };
			case "interrupted":
				return { status: "cancelled", text: output };
			case "failed":
				return { status: "failed", text: output, errorMessage: text(record(turn.error).message) };
		}
	} finally {
		await client.close();
	}
}

async function readCodexTurnOutput(client: JsonRpcLineClient, threadId: string, turnId: string, inline: unknown) {
	let items = Array.isArray(inline) ? inline.map(record).reverse() : [];
	if (items.length === 0) {
		const page = record(
			await client
				.request("thread/items/list", { threadId, turnId, limit: 25, sortDirection: "desc" }, { timeoutMs: 3_000 })
				.catch(() => undefined),
		);
		if (Array.isArray(page.data)) {
			items = page.data
				.map(record)
				.filter((entry) => entry.turnId === turnId)
				.map((entry) => record(entry.item));
		}
	}
	const messages = items.filter((item) => item.type === "agentMessage");
	const last = messages.find((item) => item.phase === "final_answer") ?? messages[0];
	return text(last?.text)?.slice(0, 64 * 1024);
}

async function findCodexTurn(
	client: JsonRpcLineClient,
	cwd: string,
	threadId: string,
	turnId: string,
	legacy: boolean,
) {
	if (!legacy) {
		try {
			let cursor: string | undefined;
			const seen = new Set<string>();
			for (let count = 0; count < 4; count++) {
				const page = record(
					await client.request(
						"thread/turns/list",
						{ threadId, cursor, sortDirection: "desc", limit: 25, itemsView: "notLoaded" },
						{ timeoutMs: 5_000 },
					),
				);
				if (!Array.isArray(page.data)) return;
				const match = page.data.map(record).find((turn) => turn.id === turnId);
				if (match) return match;
				cursor = text(page.nextCursor);
				if (!cursor || seen.has(cursor)) return;
				seen.add(cursor);
			}
			return;
		} catch (error) {
			if (!methodUnavailable(error, "thread/turns/list")) throw error;
		}
	}
	const thread = await checkedThread(client, cwd, threadId, true);
	return Array.isArray(thread.turns) ? thread.turns.map(record).find((turn) => turn.id === turnId) : undefined;
}

async function unsubscribeCodex(client: JsonRpcLineClient, threadId: string): Promise<void> {
	await client.request("thread/unsubscribe", { threadId }, { timeoutMs: 1_000 }).catch(() => undefined);
}

async function resumeCodexThread(client: JsonRpcLineClient, params: WireRecord, localManaged: boolean) {
	const deadline = Date.now() + 5_000;
	for (;;) {
		try {
			return await requestCodex(() => client.request("thread/resume", params));
		} catch (error) {
			if (
				!localManaged ||
				Date.now() >= deadline ||
				!(error instanceof AgentRequestRejected) ||
				error.requestCode !== -32600 ||
				!/is closing; retry/iu.test(error.message)
			)
				throw error;
			await new Promise<void>((resolve) => setTimeout(resolve, 200));
		}
	}
}

function startedTurnId(result: unknown): string {
	const turnId = approvalId(record(record(result).turn).id);
	if (!turnId) throw new Error("Codex returned no valid turn ID");
	return turnId;
}

function publicSummary(summary: unknown) {
	return Array.isArray(summary)
		? summary.filter((value): value is string => typeof value === "string").join("\n")
		: "";
}

// Some servers provide output only at item completion. Match the preceding deltas by item,
// and append only a verified missing suffix. Never read private reasoning content.
function codexAuxiliaryOutput(emit: AgentTurnObserver["emit"]) {
	const prefixes = new Map<string, string>();
	const limit = 128 * 1024;
	return (method: unknown, params: WireRecord, item: WireRecord) => {
		const completed = method === "item/completed";
		const command = method === "item/commandExecution/outputDelta" || (completed && item.type === "commandExecution");
		const summary = method === "item/reasoning/summaryTextDelta" || (completed && item.type === "reasoning");
		if (!command && !summary) return;
		const callId = text(completed ? item.id : params.itemId);
		const key = callId ?? (command ? "commandExecution" : "reasoning");
		let chunk = text(params.delta);
		if (completed) {
			const prefix = prefixes.get(key) ?? "";
			prefixes.delete(key);
			const full = command ? text(item.aggregatedOutput) : publicSummary(item.summary);
			if (!full?.startsWith(prefix)) return;
			chunk = full.slice(prefix.length, limit);
		} else if (chunk && (prefixes.has(key) || prefixes.size < 32)) {
			const prefix = prefixes.get(key) ?? "";
			if (prefix.length < limit) prefixes.set(key, (prefix + chunk).slice(0, limit));
		}
		if (!chunk) return;
		if (command) emit({ type: "tool_output", text: chunk, callId });
		else emit({ type: "thinking_delta", text: chunk });
	};
}

export async function openCodex(
	client: JsonRpcLineClient,
	cwd: string,
	expectedThreadId?: string,
	checkCwd?: (cwd: string) => Promise<void>,
	localManaged = false,
	requestApproval?: RequestAgentApproval,
	model?: string,
	reasoningEffort?: string,
): Promise<ExternalAgentSession> {
	const turnApproval = expectedThreadId && checkCwd ? requestApproval : undefined;
	if (turnApproval) client.trackServerApprovals();
	await initialize(client);
	if (checkCwd && expectedThreadId) {
		await assertCodexTarget(client, cwd, expectedThreadId);
	}
	const availableModels = model || reasoningEffort ? await codexModels(client) : undefined;
	if (model && !availableModels?.has(model)) throw new Error("Codex model is no longer available");
	const response = record(
		expectedThreadId
			? await resumeCodexThread(
					client,
					{
						threadId: expectedThreadId,
						excludeTurns: true,
						...(localManaged && { config: { thread_unload_delay_secs: 0 } }),
						...(checkCwd ? { sandbox: "read-only", approvalPolicy: "never" } : { cwd }),
					},
					localManaged,
				)
			: await requestCodex(() => client.request("thread/start", { cwd })),
	);
	const thread = record(response.thread);
	const externalSessionId = text(thread.id);
	if (!externalSessionId || (expectedThreadId && externalSessionId !== expectedThreadId)) {
		throw new Error("Codex did not open the requested thread");
	}
	if (checkCwd) await checkCwd(text(thread.cwd) ?? "");
	const selectedModel = model ?? text(response.model) ?? text(thread.model);
	if (
		reasoningEffort &&
		!availableModels?.get(selectedModel ?? "")?.reasoning?.options.some((option) => option.id === reasoningEffort)
	) {
		throw new Error(`Codex model does not advertise the requested reasoning effort: ${reasoningEffort}`);
	}
	return {
		externalSessionId,
		model: model ?? text(response.model) ?? text(thread.model),
		async close() {
			client.stopApprovals();
			if (localManaged) await unsubscribeCodex(client, externalSessionId);
			await client.close();
		},
		async prompt(prompt, observer) {
			let output = "";
			let finalText: string | undefined;
			let ending: ReturnType<typeof record> = {};
			const usageCounter = new CodexUsageCounter();
			const publishAuxiliary = codexAuxiliaryOutput(observer.emit);
			const fileItems = new Map<string, string | undefined>();
			return await runTurn(client, observer, {
				approvals: turnApproval && {
					request: turnApproval,
					resolve: (method, params, turnId) =>
						codexApproval(method, params, externalSessionId, turnId, cwd, fileItems),
				},
				async start(admit) {
					const result = await requestCodex(() =>
						client.request(
							"turn/start",
							{
								threadId: externalSessionId,
								input: [{ type: "text", text: prompt, text_elements: [] }],
								...(model && { model }),
								...(reasoningEffort && { effort: reasoningEffort }),
								...(turnApproval && { approvalPolicy: "on-request" }),
							},
							// A server request can be the very next line in the same stdio chunk.
							turnApproval && { onResult: (response) => admit(startedTurnId(response)) },
						),
					);
					return startedTurnId(result);
				},
				update(frame, turnId) {
					const params = record(frame.params);
					if (params.threadId !== externalSessionId) return false;
					if (frame.method === "turn/completed") {
						const turn = record(params.turn);
						if (turn.id !== turnId) return false;
						ending = turn;
						return true;
					}
					if (params.turnId !== turnId) return false;
					if (frame.method === "thread/tokenUsage/updated") {
						const usage = record(params.tokenUsage);
						usageCounter.update(usage.last, usage.total);
					}
					const delta = text(params.delta);
					if (delta && frame.method === "item/agentMessage/delta") {
						output = appendOutput(output, delta);
						observer.emit({ type: "text_delta", text: delta });
					}
					const item = record(params.item);
					publishAuxiliary(frame.method, params, item);
					if (turnApproval) {
						const patchUpdate = frame.method === "item/fileChange/patchUpdated";
						const fileStart = item.type === "fileChange" && frame.method === "item/started";
						const fileEnd = item.type === "fileChange" && frame.method === "item/completed";
						const itemId = approvalId(patchUpdate ? params.itemId : item.id);
						if (
							itemId &&
							(fileStart || fileEnd || patchUpdate) &&
							(fileItems.has(itemId) || fileItems.size < 16)
						) {
							const details = fileStart && !fileItems.has(itemId) ? codexFileDetails(item, cwd) : undefined;
							fileItems.set(itemId, details);
							if (!details) client.revokeApproval(itemId);
						}
					}
					if (frame.method === "item/completed" && item.type === "agentMessage") {
						finalText = text(item.text)?.slice(0, 64 * 1024) ?? finalText;
					}
					if (frame.method === "item/started") {
						if (item.type === "commandExecution" || item.type === "fileChange" || item.type === "mcpToolCall") {
							observer.emit({
								type: "tool_started",
								toolName: text(item.tool) ?? item.type,
								callId: text(item.id),
							});
						}
					}
					return false;
				},
				interrupt: (turnId) => client.request("turn/interrupt", { threadId: externalSessionId, turnId }),
				result() {
					const usage = usageCounter.incomplete ? undefined : usageCounter.usage;
					switch (ending.status) {
						case "completed":
							return { status: "completed", text: finalText ?? output, ...(usage && { usage }) };
						case "interrupted":
							return { status: "cancelled", text: finalText ?? output, ...(usage && { usage }) };
						case "failed":
							return {
								status: "failed",
								text: finalText ?? output,
								...(usage && { usage }),
								errorMessage: text(record(ending.error).message) ?? "Codex turn failed",
							};
						default:
							return {
								status: "unconfirmed",
								text: finalText ?? output,
								errorMessage: "Codex sent an unknown terminal status",
							};
					}
				},
			});
		},
	};
}
