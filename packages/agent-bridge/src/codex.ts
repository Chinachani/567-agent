import { approvalId, type RequestAgentApproval } from "./approval.js";
import { codexApproval, codexFileDetails } from "./codex-approval.js";
import { type CodexRolloutReader, loadCodexHistoryUsage } from "./codex-history-usage.js";
import { CodexUsageCounter } from "./codex-usage.js";
import type { AgentCatalogPage, AgentCatalogSession, AgentHistoryMessage, AgentSessionHistory } from "./contracts.js";
import {
	AgentRequestRejected,
	contentText,
	JsonRpcLineClient,
	type LineProcess,
	record,
	text,
	type WireRecord,
} from "./process.js";
import { appendOutput, type ExternalAgentSession, runTurn } from "./turn.js";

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

export async function readCodexCatalog(process: LineProcess, cwd: string, cursor?: string): Promise<AgentCatalogPage> {
	const client = new JsonRpcLineClient(process, "codex");
	try {
		await initialize(client);
		return await listCodexCatalog(client, cwd, cursor);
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
		if (!externalSessionId || externalSessionId === threadId || text(thread.cwd) !== cwd) {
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
	if (thread.id !== threadId || text(thread.cwd) !== cwd) {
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
			const atValue = entryRecord.startedAtMs;
			const at = typeof atValue === "number" ? atValue : undefined;
			if (type === "userMessage") {
				const textValue = contentText(item.content);
				if (textValue) messages.push({ role: "user", text: textValue.slice(0, 16 * 1024), at });
			} else if (type === "agentMessage" && text(item.text)) {
				const id = text(entryRecord.turnId);
				const stats = id && !attributed.has(id) ? historyUsage?.turns?.get(id) : undefined;
				if (id && stats) attributed.add(id);
				messages.push({
					role: "assistant",
					text: text(item.text)!.slice(0, 16 * 1024),
					at,
					...(stats && { usage: stats.usage, model: stats.model }),
				});
			} else if (type === "reasoning" && Array.isArray(item.summary)) {
				const summary = item.summary.filter((value): value is string => typeof value === "string").join("\n");
				if (summary) messages.push({ role: "thinking", text: summary.slice(0, 16 * 1024), at });
			} else if (type === "commandExecution") {
				const output = [text(item.command), text(item.aggregatedOutput)].filter(Boolean).join("\n");
				if (output) messages.push({ role: "tool", text: output.slice(0, 16 * 1024), at });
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
	const page = record(
		await client.request("thread/list", {
			cwd,
			cursor,
			limit: threadIds?.length ?? 50,
			...(threadIds && { includedThreadIds: threadIds }),
			sortKey: "updated_at",
			currentAccountOnly: true,
			useStateDbOnly: true,
		}),
	);
	if (!Array.isArray(page.data)) throw new Error("Codex returned an invalid thread catalog");
	const sessions = page.data.flatMap((entry) => {
		const row = record(entry);
		const externalSessionId = text(row.id);
		if (
			!externalSessionId ||
			(threadIds && !threadIds.includes(externalSessionId)) ||
			row.cwd !== cwd ||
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
	return { sessions, nextCursor: text(page.nextCursor) };
}

async function assertCodexTarget(client: JsonRpcLineClient, cwd: string, threadId: string) {
	const { sessions } = await listCodexCatalog(client, cwd, undefined, [threadId]);
	if (sessions.length === 0)
		throw new Error("The Codex thread is no longer visible in this account and project. Refresh the list.");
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

export async function openCodex(
	client: JsonRpcLineClient,
	cwd: string,
	expectedThreadId?: string,
	checkCwd?: (cwd: string) => Promise<void>,
	localManaged = false,
	requestApproval?: RequestAgentApproval,
): Promise<ExternalAgentSession> {
	const turnApproval = expectedThreadId && checkCwd ? requestApproval : undefined;
	if (turnApproval) client.trackServerApprovals();
	await initialize(client);
	if (checkCwd && expectedThreadId) {
		await assertCodexTarget(client, cwd, expectedThreadId);
	}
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
	return {
		externalSessionId,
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
					if (delta && frame.method === "item/reasoning/summaryTextDelta")
						observer.emit({ type: "thinking_delta", text: delta });
					if (delta && frame.method === "item/commandExecution/outputDelta") {
						observer.emit({ type: "tool_output", text: delta, callId: text(params.itemId) });
					}
					const item = record(params.item);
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
