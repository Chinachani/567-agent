import { addCodexUsage, CodexUsageCounter, readCodexUsage } from "./codex-usage.js";
import type { AgentHistoryUsageSummary } from "./contracts.js";
import { type JsonRpcLineClient, record, text, type WireRecord } from "./process.js";
import type { AgentTurnUsage } from "./usage.js";

interface TurnUsage {
	readonly usage: AgentTurnUsage;
	readonly model?: string;
}

export interface CodexRolloutReadRequest {
	readonly path: string;
	readonly threadId: string;
}

export type CodexRolloutReader = (
	request: CodexRolloutReadRequest,
) => Promise<{ readonly jsonl: string; readonly complete: boolean } | undefined>;

const MAX_CHILD_THREADS = 32;
const MAX_CHILD_PAGES = 6;

export async function loadCodexHistoryUsage(
	client: JsonRpcLineClient,
	thread: WireRecord,
	threadId: string,
	cwd: string,
	readRollout: CodexRolloutReader,
) {
	const empty: AgentHistoryUsageSummary = { turnsWithUsage: 0, complete: false };
	const seenResponses = new Set<string>();
	const load = async (row: WireRecord, id: string, parent?: string) => {
		const path = text(row.path);
		if (!path) return;
		const source = await readRollout({ path, threadId: id }).catch(() => undefined);
		if (!source) return;
		return readCodexRolloutUsage(source.jsonl, id, cwd, source.complete, seenResponses, parent);
	};
	const root = await load(thread, threadId);
	const own = root?.summary ?? empty;
	const listed = await listCodexDescendants(client, threadId, cwd);

	const descendants = new Map<string, { row: WireRecord; parent: string }>();
	const conflicts = new Set<string>();
	let complete = own.complete && listed.complete;
	let ambiguous = false;
	for (const item of listed.rows) {
		const row = record(item);
		const id = text(row.id);
		const subagent = record(record(row.source).subagent ?? record(row.source).subAgent);
		const reportedParent = text(row.parentThreadId);
		const spawnParent = text(record(subagent.thread_spawn).parent_thread_id);
		const parent = reportedParent ?? spawnParent;
		if (
			!id ||
			id === threadId ||
			!parent ||
			(reportedParent && spawnParent && reportedParent !== spawnParent) ||
			row.cwd !== cwd ||
			row.ephemeral === true
		) {
			ambiguous = true;
			continue;
		}
		const existing = descendants.get(id);
		if (conflicts.has(id) || (existing && (existing.parent !== parent || existing.row.path !== row.path))) {
			ambiguous = true;
			conflicts.add(id);
			descendants.delete(id);
			continue;
		}
		descendants.set(id, { row, parent });
	}
	let usage = own.usage;
	let subagents = 0;
	let turnsWithUsage = own.turnsWithUsage;
	for (const [id, child] of descendants) {
		if (!reachesRoot(descendants, child.parent, threadId)) {
			ambiguous = true;
			continue;
		}
		subagents++;
		const stats = (await load(child.row, id, child.parent))?.summary ?? empty;
		if (stats.usage) usage = addCodexUsage(usage, stats.usage);
		turnsWithUsage += stats.turnsWithUsage;
		complete &&= stats.complete;
	}
	return {
		turns: root?.turns,
		own,
		...(subagents > 0 && { withSubagents: { usage, complete: complete && !ambiguous, turnsWithUsage, subagents } }),
	};
}

async function listCodexDescendants(client: JsonRpcLineClient, threadId: string, cwd: string) {
	const rows: unknown[] = [];
	let pages = 0;
	for (const archived of [false, true]) {
		let cursor: string | undefined;
		const seen = new Set<string>();
		do {
			const limit = Math.min(16, MAX_CHILD_THREADS - rows.length);
			if (limit === 0 || ++pages > MAX_CHILD_PAGES) return { rows, complete: false };
			const page = await client
				.request(
					"thread/list",
					{
						cwd,
						ancestorThreadId: threadId,
						sourceKinds: ["subAgentThreadSpawn"],
						currentAccountOnly: true,
						modelProviders: [],
						useStateDbOnly: true,
						archived,
						limit,
						...(cursor && { cursor }),
					},
					{ timeoutMs: 3_000 },
				)
				.then(record, () => undefined);
			if (!Array.isArray(page?.data)) return { rows, complete: false };
			rows.push(...page.data.slice(0, limit));
			if (page.data.length > limit) return { rows, complete: false };
			cursor = text(page.nextCursor);
			if (cursor && seen.has(cursor)) return { rows, complete: false };
			if (cursor) seen.add(cursor);
		} while (cursor);
	}
	return { rows, complete: true };
}

function reachesRoot(
	descendants: ReadonlyMap<string, { readonly parent: string }>,
	start: string,
	root: string,
): boolean {
	let parent: string | undefined = start;
	for (let depth = 0; parent && depth <= descendants.size; depth++) {
		if (parent === root) return true;
		parent = descendants.get(parent)?.parent;
	}
	return false;
}

export function readCodexRolloutUsage(
	jsonl: string,
	threadId: string,
	cwd: string,
	complete: boolean,
	seenResponses = new Set<string>(),
	expectedParent?: string,
): { turns: ReadonlyMap<string, TurnUsage>; summary: AgentHistoryUsageSummary } | undefined {
	const lines = jsonl.split(/\r?\n/u);
	const header = readLine(lines.shift() ?? "");
	const meta = record(header.payload);
	if (header.type !== "session_meta" || meta.id !== threadId || meta.cwd !== cwd) return;
	const spawnParent = text(record(record(record(meta.source).subagent).thread_spawn).parent_thread_id);
	if (
		expectedParent &&
		[text(meta.parent_thread_id), spawnParent].some((parent) => parent && parent !== expectedParent)
	)
		return;
	// Legacy counters do not identify their thread, so copied prefixes cannot be attributed safely.
	const hasInheritedPrefix = Boolean(
		meta.forked_from_id ||
			meta.parent_thread_id ||
			spawnParent ||
			expectedParent ||
			meta.history_base ||
			meta.subagent_history_start_ordinal,
	);
	const native = new Map<string, TurnUsage>();
	const legacy = new Map<string, CodexUsageCounter>();
	const nativeTurnIds = new Set<string>();
	const modelByTurn = new Map<string, string>();
	const completed = new Set<string>();
	const started = new Set<string>();
	let activeTurn: string | undefined;
	let uncertain = hasInheritedPrefix || !complete;
	for (const line of lines) {
		if (!line.trim()) continue;
		const entry = readLine(line);
		if (Object.keys(entry).length === 0) uncertain = true;
		const payload = record(entry.payload);
		const turnId = text(payload.turn_id) ?? text(payload.turnId);
		if (entry.type === "token_usage_record") {
			if (payload.thread_id !== threadId || !turnId) continue;
			nativeTurnIds.add(turnId);
			const usage = readCodexUsage(payload.usage);
			const responseId = text(payload.response_id);
			if (!responseId || !usage) {
				uncertain = true;
				continue;
			}
			if (seenResponses.has(responseId)) continue;
			seenResponses.add(responseId);
			const previous = native.get(turnId);
			const model = text(payload.model) ?? modelByTurn.get(turnId);
			native.set(turnId, {
				usage: addCodexUsage(previous?.usage, usage),
				model: previous && previous.model !== model ? undefined : model,
			});
		} else if (entry.type === "turn_context" && turnId && typeof payload.model === "string") {
			modelByTurn.set(turnId, payload.model);
		} else if (entry.type === "event_msg") {
			if ((payload.type === "task_started" || payload.type === "turn_started") && turnId) {
				activeTurn = turnId;
				started.add(turnId);
			} else if (payload.type === "token_count" && !hasInheritedPrefix) {
				const info = record(payload.info);
				const owner = turnId ?? activeTurn;
				if (!owner || Object.keys(info).length === 0) continue;
				const counter = legacy.get(owner) ?? new CodexUsageCounter();
				counter.update(info.last_token_usage, info.total_token_usage);
				legacy.set(owner, counter);
			} else if (["task_complete", "turn_complete", "turn_aborted"].includes(String(payload.type)) && turnId) {
				completed.add(turnId);
				if (activeTurn === turnId) activeTurn = undefined;
			}
		}
	}
	const turns = new Map(native);
	for (const [id, counter] of legacy) {
		if (nativeTurnIds.has(id)) {
			// Mixed legacy and native observations for a turn have no shared request identity.
			if (counter.incomplete || (counter.usage?.totalTokens ?? 0) > (native.get(id)?.usage.totalTokens ?? 0))
				uncertain = true;
			continue;
		}
		if (counter.usage && completed.has(id)) turns.set(id, { usage: counter.usage, model: modelByTurn.get(id) });
		if (counter.incomplete) uncertain = true;
	}
	let usage: AgentTurnUsage | undefined;
	for (const turn of turns.values()) usage = addCodexUsage(usage, turn.usage);
	return {
		turns,
		summary: {
			usage,
			turnsWithUsage: turns.size,
			complete:
				!uncertain &&
				turns.size > 0 &&
				[...started].every((id) => completed.has(id)) &&
				[...completed].every((id) => turns.has(id)) &&
				[...turns.keys()].every((id) => completed.has(id)),
		},
	};
}

function readLine(line: string) {
	try {
		return record(JSON.parse(line));
	} catch {
		return {};
	}
}
