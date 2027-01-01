import { lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type * as Sqlite from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	type AgentCatalogSession,
	type AgentHistoryMessage,
	type AgentHistoryUsageSummary,
	type AgentSessionHistory,
	type AgentTurnUsage,
	parseAgentTurnUsage,
	toolInputText,
	toolStatus,
} from "@567agent/agent-bridge";
import { mainT } from "../i18n/messages.js";
import { isMissing, type SessionFiles } from "./session-files.js";

type AcpCatalogClient = "opencode" | "antigravity";
type OpenCodeTable = "session" | "session_v2";
const AGY_STORES = ["antigravity-cli", "antigravity", "antigravity-insiders"] as const;
type AgyStore = (typeof AGY_STORES)[number];
type SessionSource = OpenCodeTable | AgyStore;
type Row = Record<string, unknown>;
type HistoryRole = AgentHistoryMessage["role"];

export interface DatabaseCatalogSession extends AgentCatalogSession {
	readonly database: string;
	readonly databaseIdentity: string;
	readonly source: SessionSource;
	readonly updatedAt: number;
	readonly readOnly: boolean;
}

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
const TEXT_LIMIT = 128 * 1024;
const LOG_BYTES = 8 * 1024 * 1024;
const HISTORY_ROWS = 256;
const ROW_BYTES = 16 * 1024;

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function record(value: unknown): Row {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}

function json(value: unknown): unknown {
	if (typeof value !== "string") return undefined;
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

function sameWorkspace(files: SessionFiles, cwd: string, path: unknown): boolean {
	return typeof path === "string" && files.isAbsolute(path) && files.samePath(resolve(path), cwd);
}

function agyWorkspaceMatches(files: SessionFiles, cwd: string, value: unknown): boolean {
	const uris = json(value);
	return (
		Array.isArray(uris) &&
		uris.some((uri: unknown) => {
			if (typeof uri !== "string" || !uri.startsWith("file:///")) return false;
			try {
				const url = new URL(uri);
				return url.host === "" && !url.search && !url.hash && sameWorkspace(files, cwd, fileURLToPath(url));
			} catch {
				return false;
			}
		})
	);
}

async function locateDatabase(files: SessionFiles, source: SessionSource) {
	const home = await files.home();
	let path: string;
	if (source === "session" || source === "session_v2") {
		const data = process.env.XDG_DATA_HOME;
		const directory = files.join(
			data && files.isAbsolute(data) ? data : files.join(home, ".local", "share"),
			"opencode",
		);
		const configured = process.env.OPENCODE_DB;
		if (configured === ":memory:") return undefined;
		path =
			configured && files.isAbsolute(configured) ? configured : files.join(directory, configured || "opencode.db");
	} else {
		path = files.join(home, ".gemini", source, "conversation_summaries.db");
	}
	try {
		const canonical = await files.realPath(path);
		const stat = await lstat(canonical, { bigint: true });
		if (!stat.isFile()) throw new Error(mainT("agentBridge.localCatalogUnavailable"));
		return { path: canonical, identity: [stat.dev, stat.ino, stat.birthtimeNs].join(":") };
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
}

function isBusy(cause: unknown): boolean {
	const code = record(cause).errcode;
	if (typeof code !== "number") return false;
	// Extended SQLite error codes carry the primary result in the low byte.
	const primary = code & 0xff;
	return primary === 5 || primary === 6;
}

async function readDatabase<T>(path: string, read: (database: Sqlite.DatabaseSync) => T): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			const sqlite: typeof Sqlite | undefined = process.getBuiltinModule("node:sqlite");
			if (!sqlite) throw new Error("SQLite unavailable");
			const database = new sqlite.DatabaseSync(path, { readOnly: true });
			try {
				database.exec("PRAGMA trusted_schema = OFF; BEGIN");
				return read(database);
			} finally {
				database.close();
			}
		} catch (cause) {
			if (!isBusy(cause) || attempt >= 2) throw new Error(mainT("agentBridge.localCatalogUnavailable"), { cause });
			// Release the read transaction before yielding to the writer and main loop.
			await delay(25 * (attempt + 1));
		}
	}
}

function columns(database: Sqlite.DatabaseSync, table: OpenCodeTable | "conversation_summaries"): Set<unknown> {
	return new Set(
		database
			.prepare("SELECT name FROM pragma_table_info(?)")
			.all(table)
			.map((row) => row.name),
	);
}

function model(value: unknown): { model?: string; modelProvider?: string } {
	const fields = record(typeof value === "string" ? json(value) : value);
	return {
		model: text(fields.modelID) ?? text(fields.modelId) ?? text(fields.id) ?? text(fields.model),
		modelProvider: text(fields.providerID) ?? text(fields.providerId) ?? text(fields.provider),
	};
}

function openCodeTables(database: Sqlite.DatabaseSync): OpenCodeTable[] {
	const tables = new Set(
		database
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
			.all()
			.map((row) => row.name),
	);
	if (!tables.has("session_v2")) {
		if (tables.has("session")) return ["session"];
		throw new Error("OpenCode session schema missing");
	}
	const migration = tables.has("kv")
		? database.prepare("SELECT substr(value, 1, 4096) AS value FROM kv WHERE key = 'migration.v1-v2'").get()?.value
		: undefined;
	if (tables.has("session") && record(json(migration)).phase !== "completed") return ["session_v2", "session"];
	return ["session_v2"];
}

function sourceQuery(database: Sqlite.DatabaseSync, source: SessionSource, openCode: readonly OpenCodeTable[]): string {
	if (source === "session" || source === "session_v2") {
		const fields = columns(database, source);
		return `SELECT id, substr(title, 1, 2048) AS title, coalesce(time_updated, 0) AS updated_at,
			${fields.has("model") ? "substr(model, 1, 4096)" : "NULL"} AS model
			FROM ${source} WHERE length(id) BETWEEN 1 AND 256 AND coalesce(parent_id, '') = ''
			AND ${fields.has("time_archived") ? "time_archived IS NULL AND " : ""}project_match(directory)
			${source === "session" && openCode.includes("session_v2") ? "AND id NOT IN (SELECT id FROM session_v2)" : ""}`;
	}
	const fields = columns(database, "conversation_summaries");
	return `SELECT conversation_id AS id, substr(title, 1, 2048) AS title,
		CAST(unixepoch(last_modified_time, 'subsec') * 1000 AS INTEGER) AS updated_at, NULL AS model
		FROM conversation_summaries WHERE valid_uuid(conversation_id) AND unixepoch(last_modified_time) > 0
		AND ${fields.has("parent_conversation_id") ? "coalesce(parent_conversation_id, '') = '' AND " : ""}
		${fields.has("app_data_dir") ? `coalesce(app_data_dir, '') IN ('', '${source}') AND ` : ""}
		project_match(substr(workspace_uris, 1, 65536))`;
}

function withSource<T>(
	files: SessionFiles,
	cwd: string,
	path: string,
	source: SessionSource,
	read: (database: Sqlite.DatabaseSync, query: string, source: SessionSource) => T,
): Promise<T[]> {
	return readDatabase(path, (database) => {
		if (source === "session" || source === "session_v2") {
			database.function("project_match", (directory) => Number(sameWorkspace(files, cwd, directory)));
			const tables = openCodeTables(database);
			return tables.map((table) => read(database, sourceQuery(database, table, tables), table));
		}
		database.function("project_match", (uris) => Number(agyWorkspaceMatches(files, cwd, uris)));
		database.function("valid_uuid", (id) => Number(typeof id === "string" && UUID.test(id)));
		return [read(database, sourceQuery(database, source, []), source)];
	});
}

function compareSessions(left: DatabaseCatalogSession, right: DatabaseCatalogSession): number {
	return (
		right.updatedAt - left.updatedAt ||
		Buffer.compare(Buffer.from(left.externalSessionId), Buffer.from(right.externalSessionId)) ||
		(left.source < right.source ? -1 : Number(left.source !== right.source))
	);
}

function sumCount(left: number | undefined, right: number | undefined): number | undefined {
	if (left === undefined || right === undefined) return undefined;
	const total = left + right;
	return Number.isSafeInteger(total) ? total : undefined;
}

function addUsage(current: AgentTurnUsage | undefined, next: AgentTurnUsage): AgentTurnUsage {
	if (!current) return next;
	return {
		inputTokens: sumCount(current.inputTokens, next.inputTokens),
		outputTokens: sumCount(current.outputTokens, next.outputTokens),
		cachedReadTokens: sumCount(current.cachedReadTokens, next.cachedReadTokens),
		cachedWriteTokens: sumCount(current.cachedWriteTokens, next.cachedWriteTokens),
		thoughtTokens: sumCount(current.thoughtTokens, next.thoughtTokens),
		totalTokens: sumCount(current.totalTokens, next.totalTokens),
	};
}

function historyUsageSummary(
	messages: readonly AgentHistoryMessage[],
	truncated: boolean,
): AgentHistoryUsageSummary | undefined {
	const measured = messages.filter((message) => message.role === "assistant" && message.usage !== undefined);
	if (!measured.length) return undefined;
	const userTurns = messages.filter((message) => message.role === "user").length;
	return {
		usage: measured.reduce<AgentTurnUsage | undefined>(
			(total, message) => addUsage(total, message.usage!),
			undefined,
		),
		turnsWithUsage: measured.length,
		complete: !truncated && (userTurns === 0 || measured.length >= userTurns),
	};
}

export type DatabaseSnapshots = Map<string, { observedAt: number; sessions: DatabaseCatalogSession[] }>;

interface CatalogStore {
	readonly source: SessionSource;
	readonly path: string;
	readonly identity: string;
}

export interface DatabaseCursor {
	readonly last: DatabaseCatalogSession;
	readonly stores: readonly CatalogStore[];
}

interface CatalogQuery {
	readonly files: SessionFiles;
	readonly cwd: string;
	readonly limit: number;
	readonly after?: DatabaseCursor;
	readonly ids?: readonly string[];
}

async function readStorePage(selection: CatalogQuery, store: SessionSource, file: { path: string; identity: string }) {
	const { files, cwd, ids } = selection;
	const limit = selection.limit + 1;
	const { path, identity } = file;
	const after = selection.after?.last;
	const page = await withSource(files, cwd, path, store, (database, query, source) => {
		const pastCursor = after
			? `AND (updated_at < ? OR (updated_at = ? AND id ${source > after.source ? ">=" : ">"} ?))`
			: "";
		const rows = database
			.prepare(`SELECT * FROM (${query}) WHERE updated_at IS NOT NULL ${pastCursor}
				${ids ? "AND id IN (SELECT value FROM json_each(?))" : ""}
				ORDER BY updated_at DESC, id COLLATE BINARY LIMIT ?`)
			.all(
				...(after ? [after.updatedAt, after.updatedAt, after.externalSessionId] : []),
				...(ids ? [JSON.stringify(ids)] : []),
				limit,
			);
		return rows.flatMap((row): DatabaseCatalogSession[] => {
			const id = text(row.id);
			if (!id || typeof row.updated_at !== "number") return [];
			const readOnly = source === "antigravity" || source === "antigravity-insiders";
			return [
				{
					database: path,
					databaseIdentity: identity,
					source,
					cwd,
					externalSessionId: id,
					title: text(row.title),
					updatedAt: row.updated_at,
					readOnly,
					section: readOnly
						? {
								id: source,
								name: mainT(
									source === "antigravity"
										? "agentBridge.antigravityDesktop"
										: "agentBridge.antigravityInsiders",
								),
							}
						: undefined,
					...model(row.model),
				},
			];
		});
	});
	const observedAt = Date.now();
	return page.flat().map((session) => ({ ...session, observedAt }));
}

export async function listDatabaseSessions(
	client: AcpCatalogClient,
	options: CatalogQuery & { snapshots?: DatabaseSnapshots; scopeKey?: string },
) {
	const { files, cwd, after, ids, limit } = options;
	const snapshots = after || ids ? undefined : options.snapshots;
	const stores: readonly SessionSource[] =
		after?.stores.map(({ source }) => source) ?? (client === "opencode" ? ["session"] : AGY_STORES);
	const pages = await Promise.allSettled(
		stores.map(async (store, index) => {
			const file = await locateDatabase(files, store);
			const previous = after?.stores[index];
			if (previous && (previous.identity !== file?.identity || previous.path !== file.path)) {
				throw new Error(mainT("agentBridge.catalogExpired"));
			}
			if (!file) return;
			const location = { source: store, ...file };
			const { path, identity } = file;
			const key = JSON.stringify([options.scopeKey, cwd, store, path, identity]);
			try {
				const sessions = await readStorePage(options, store, file);
				if (snapshots) {
					snapshots.delete(key);
					if (sessions.length) snapshots.set(key, { sessions, observedAt: sessions[0]!.observedAt });
					if (snapshots.size > 64) snapshots.delete(snapshots.keys().next().value!);
				}
				return { location, sessions };
			} catch (error) {
				const cached = snapshots?.get(key);
				if (cached && error instanceof Error && isBusy(error.cause) && Date.now() - cached.observedAt < 600_000) {
					return { location, sessions: cached.sessions };
				}
				throw error;
			}
		}),
	);
	const available = pages.flatMap((page) => (page.status === "fulfilled" && page.value ? [page.value] : []));
	const sessions = available.flatMap((page) => page.sessions);
	const failure = pages.find((page) => page.status === "rejected");
	if (failure && (after || !sessions.length)) throw failure.reason;
	// Only paginate sources readable on the first page. A recovered store
	// joins on refresh, starting at its newest row, never mid-list.
	sessions.sort(compareSessions);
	const last = sessions[limit - 1];
	const next = sessions.length > limit && last ? { last, stores: available.map((page) => page.location) } : undefined;
	return { sessions: sessions.slice(0, limit), next };
}

async function withSelection<T>(
	files: SessionFiles,
	cwd: string,
	session: DatabaseCatalogSession,
	read: (database: Sqlite.DatabaseSync, source: SessionSource) => T,
): Promise<T> {
	const file = await locateDatabase(files, session.source);
	if (!file || !files.samePath(file.path, session.database) || session.databaseIdentity !== file.identity) {
		throw new Error(mainT("agentBridge.sessionMoved"));
	}
	const results = await withSource(files, cwd, file.path, session.source, (database, query, source) => {
		if (
			!database
				.prepare(`SELECT 1 FROM (${query}) WHERE id = ? AND updated_at IS NOT NULL`)
				.get(session.externalSessionId)
		)
			return undefined;
		return { value: read(database, source) };
	});
	const result = results.find((entry) => entry !== undefined);
	if (!result) throw new Error(mainT("agentBridge.sessionMoved"));
	return result.value;
}

export async function checkDatabaseSession(
	files: SessionFiles,
	cwd: string,
	session: DatabaseCatalogSession,
): Promise<void> {
	await withSelection(files, cwd, session, () => undefined);
}

function openCodePart(part: Row, role: HistoryRole): AgentHistoryMessage[] {
	if (part.synthetic || part.ignored) return [];
	const value = text(part.text);
	if (part.type === "text" && value) return [{ role, text: value }];
	if (part.type === "reasoning" && value) return [{ role: "thinking", text: value }];
	if (part.type === "tool") {
		const name = text(part.name) ?? text(part.tool);
		const state = record(part.state);
		const output = text(state.output) ?? text(state.error) ?? text(part.output) ?? text(record(part.output).text);
		const details = [toolInputText(state.input ?? part.input), output].filter(Boolean).join("\n");
		return name
			? [
					{
						role: "tool",
						toolName: name.slice(0, 256),
						toolStatus: toolStatus(state.status ?? part.status),
						callId: (text(part.callID) ?? text(part.callId))?.slice(0, 256),
						text: details || name,
					},
				]
			: [];
	}
	return [];
}

function openCodeMessageParts(source: SessionSource, data: Row, role: "user" | "assistant") {
	if (source === "session") return openCodePart(data, role);
	if (role === "user") return openCodePart({ type: "text", text: data.text }, role);
	if (!Array.isArray(data.content)) return [];
	return data.content.flatMap((part) => openCodePart(record(part), role));
}

function historyResult(
	session: DatabaseCatalogSession,
	entries: AgentHistoryMessage[],
	truncated: boolean,
	latestModel = model(undefined),
): AgentSessionHistory {
	let remaining = TEXT_LIMIT;
	const messages = [...entries]
		.reverse()
		.flatMap((message) => {
			const value = remaining > 0 ? message.text.slice(-remaining) : "";
			remaining -= value.length;
			if (value.length < message.text.length) truncated = true;
			return value ? [{ ...message, text: value }] : [];
		})
		.reverse();
	const usageSummary = historyUsageSummary(messages, truncated);
	return {
		externalSessionId: session.externalSessionId,
		cwd: session.cwd,
		messages,
		truncated,
		...(usageSummary && { usageSummary: { own: usageSummary } }),
		model: latestModel.model ?? session.model,
		modelProvider: latestModel.model ? latestModel.modelProvider : session.modelProvider,
	};
}

function openCodeHistory(
	database: Sqlite.DatabaseSync,
	source: SessionSource,
	session: DatabaseCatalogSession,
): AgentSessionHistory {
	const sql =
		source === "session_v2"
			? `SELECT type AS role, CASE WHEN octet_length(data) <= ? THEN data END AS data
			FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant') ORDER BY seq DESC LIMIT ?`
			: `SELECT json_extract(m.data, '$.role') AS role,
			m.id AS message_id, m.time_created AS created_at,
			substr(json_extract(m.data, '$.modelID'), 1, 2048) AS model_id,
			substr(json_extract(m.data, '$.providerID'), 1, 2048) AS provider,
			CASE WHEN octet_length(m.data) <= ${ROW_BYTES} THEN m.data END AS metadata,
			CASE WHEN octet_length(p.data) <= ? THEN p.data END AS data
			FROM message m JOIN part p ON p.message_id = m.id AND p.session_id = m.session_id
			WHERE m.session_id = ? AND json_extract(m.data, '$.role') IN ('user', 'assistant')
			ORDER BY m.time_created DESC, m.id DESC, p.id DESC LIMIT ?`;
	const rows = database.prepare(sql).all(ROW_BYTES, session.externalSessionId, HISTORY_ROWS + 1);
	let truncated = rows.length > HISTORY_ROWS;
	let latestModel = model(undefined);
	const annotated = new Set<string>();
	const messages = rows
		.slice(0, HISTORY_ROWS)
		.reverse()
		.flatMap((row): AgentHistoryMessage[] => {
			if (row.role !== "user" && row.role !== "assistant") return [];
			const data = record(json(row.data));
			if (typeof row.data !== "string" || Object.keys(data).length === 0) truncated = true;
			const entryModel =
				source === "session_v2" ? model(data.model) : model({ modelID: row.model_id, providerID: row.provider });
			if (row.role === "assistant" && entryModel.model) latestModel = entryModel;
			const parts = openCodeMessageParts(source, data, row.role);
			if (row.role === "assistant" && entryModel.model) {
				for (const [index, part] of parts.entries()) {
					if (part.role === "assistant") parts[index] = { ...part, ...entryModel };
				}
			}
			const first = parts[0];
			if (!first) return parts;
			const id = text(row.message_id);
			if (id && annotated.has(id)) return parts;
			if (id) annotated.add(id);
			const metadata = source === "session_v2" ? data : record(json(row.metadata));
			const createdAt = row.created_at ?? record(metadata.time).created;
			const at =
				typeof createdAt === "number" && Number.isFinite(new Date(createdAt).getTime()) ? createdAt : undefined;
			if (row.role === "user") return [{ ...first, at }, ...parts.slice(1)];
			const tokens = record(metadata.tokens);
			const cache = record(tokens.cache);
			const usage = parseAgentTurnUsage({
				inputTokens: tokens.input,
				outputTokens: tokens.output,
				cachedReadTokens: cache.read,
				cachedWriteTokens: cache.write,
				thoughtTokens: tokens.reasoning,
				totalTokens: tokens.total,
			});
			const cost = metadata.cost;
			// OpenCode also stores zero when it lacks pricing. The message has no source flag to tell those apart.
			const estimatedCostUsd = typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : undefined;
			return [{ ...first, at, ...entryModel, usage, estimatedCostUsd }, ...parts.slice(1)];
		});
	return historyResult(session, messages, truncated, latestModel);
}

// Only unwrap the client's envelope. User-authored tags inside the request are part of the message.
function antigravityInput(content: string) {
	const envelope =
		/^\s*<USER_REQUEST>([\s\S]*)<\/USER_REQUEST>\s*((?:<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*))$/u.exec(
			content,
		);
	if (!envelope) return { prompt: content };
	const settings = /<USER_SETTINGS_CHANGE>([\s\S]*?)<\/USER_SETTINGS_CHANGE>/u.exec(envelope[2])?.[1];
	const selected = settings?.match(
		/The user changed setting [`'"]Model Selection[`'"] from [^\n]*? to ([^\n]{1,200}?)\.(?:\s|$)/u,
	)?.[1];
	return { prompt: envelope[1].trim() || content, selected };
}

function antigravityModel(row: Row) {
	const info = record(row.model);
	return (
		text(row.model_name) ??
		text(info.displayName) ??
		text(info.name) ??
		text(row.model) ??
		text(row.model_id)
	)?.slice(0, 256);
}

export async function readDatabaseHistory(
	files: SessionFiles,
	cwd: string,
	session: DatabaseCatalogSession,
): Promise<AgentSessionHistory | undefined> {
	if (session.source === "session" || session.source === "session_v2") {
		return withSelection(files, cwd, session, (database, source) => openCodeHistory(database, source, session));
	}
	await checkDatabaseSession(files, cwd, session);
	const path = files.join(
		dirname(session.database),
		"brain",
		session.externalSessionId,
		".system_generated",
		"logs",
		"transcript_full.jsonl",
	);
	try {
		if (!files.samePath(path, await files.realPath(path))) throw new Error(mainT("agentBridge.sessionMoved"));
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
	const bytes = await files.tail?.(path, LOG_BYTES + 1);
	if (!bytes) return undefined;
	let truncated = bytes.length > LOG_BYTES;
	const start = truncated ? bytes.indexOf(0x0a) + 1 : 0;
	if (truncated && !start) return historyResult(session, [], true);
	const lines = bytes.subarray(start).toString("utf8").split("\n");
	let currentModel: string | undefined;
	const messages = lines.flatMap((line): AgentHistoryMessage[] => {
		if (!line.trim()) return [];
		const parsed = json(line);
		if (parsed === undefined) truncated = true;
		const row = record(parsed);
		const content = text(row.content);
		const thinking = text(row.thinking);
		const date = Date.parse(text(row.created_at) ?? "");
		const at = Number.isFinite(date) ? date : undefined;
		if (row.type === "USER_INPUT" && content) {
			const { prompt, selected } = antigravityInput(content);
			currentModel = selected ?? antigravityModel(row) ?? currentModel;
			return [{ role: "user", text: prompt, at }];
		}
		if (row.type === "PLANNER_RESPONSE") {
			currentModel = antigravityModel(row) ?? currentModel;
			const usage = parseAgentTurnUsage({
				inputTokens: row.input_tokens,
				outputTokens: row.output_tokens,
				cachedReadTokens: row.cache_read_tokens,
			});
			return [
				...(thinking
					? [{ role: "thinking" as const, text: thinking, at, usage: content ? undefined : usage }]
					: []),
				...(content ? [{ role: "assistant" as const, text: content, at, usage, model: currentModel }] : []),
			];
		}
		if (row.source === "MODEL" && content) {
			const name = text(row.tool_name) ?? text(row.type)?.toLowerCase();
			return [{ role: "tool", toolName: name?.slice(0, 256), text: content, at }];
		}
		return [];
	});
	return historyResult(session, messages.slice(-HISTORY_ROWS), truncated || messages.length > HISTORY_ROWS, {
		model: currentModel,
	});
}
