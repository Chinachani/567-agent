import * as zlib from "node:zlib";
import type { AgentCatalogSession, AgentHistoryMessage, AgentSessionHistory } from "@567agent/agent-bridge";
import { dshTurnOutcome, readClaudeHistory } from "@567agent/agent-bridge";
import { isMissing, type SessionFileEntry, type SessionFileIdentity, type SessionFiles } from "./session-files.js";

const HEADER_BYTES = 16 * 1024;
const COMPRESSED_PREFIX_BYTES = 256 * 1024;
const MAX_DSH_HISTORY_BYTES = 8 * 1024 * 1024;
const MAX_DSH_HISTORY_TEXT = 128 * 1024;
const MAX_PI_HISTORY_BYTES = 8 * 1024 * 1024;
const MAX_PI_HISTORY_TEXT = 128 * 1024;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const PI_FILE = /^.+_([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/iu;
const DSH_LOG = /^session(?:\.v(\d{1,8}))?\.jsonl(\.zstd)?$/u;
const CLAUDE_FILE = /^([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/iu;

export interface FileCatalogSession extends AgentCatalogSession {
	readonly file: string;
}

function metadata(line: string): Record<string, unknown> | undefined {
	try {
		const value: unknown = JSON.parse(line);
		if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

function valueText(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function object(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function contentText(value: unknown): string | undefined {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return undefined;
	const text = value
		.map((part) => {
			if (typeof part === "string") return part;
			const block = object(part);
			return ["text", "input_text", "output_text", "content"].includes(String(block.type))
				? (valueText(block.text) ?? valueText(block.content) ?? "")
				: "";
		})
		.join("");
	return text || undefined;
}

type HistoryPart = AgentHistoryMessage["role"];

function piMessageParts(message: Record<string, unknown>): Array<{ role: HistoryPart; text: string }> {
	const role = valueText(message.role);
	const content = message.content;
	if (role === "user") {
		const text = contentText(content) ?? valueText(content);
		return text ? [{ role: "user", text }] : [];
	}
	if (role === "toolResult" || role === "tool_result") {
		const text = contentText(content) ?? valueText(content);
		return text ? [{ role: "tool", text }] : [];
	}
	if (role !== "assistant") return [];
	if (typeof content === "string") return content ? [{ role: "assistant", text: content }] : [];
	if (!Array.isArray(content)) return [];
	return content.flatMap((part): Array<{ role: HistoryPart; text: string }> => {
		const block = object(part);
		const type = valueText(block.type);
		if (type === "text") {
			const text = valueText(block.text);
			return text ? [{ role: "assistant" as const, text }] : [];
		}
		if (type === "thinking" || type === "reasoning") {
			const text = valueText(block.thinking) ?? valueText(block.text);
			return text ? [{ role: "thinking" as const, text }] : [];
		}
		if (type === "toolCall" || type === "tool_use") {
			const name = valueText(block.name) ?? "tool";
			const args = block.arguments ?? block.input;
			const serialized = args === undefined ? "" : typeof args === "string" ? args : JSON.stringify(args);
			const text = [name, serialized].filter(Boolean).join("\n");
			return text ? [{ role: "tool" as const, text }] : [];
		}
		return [];
	});
}

function piEventTime(row: Record<string, unknown>): number | undefined {
	const raw = row.timestamp ?? object(row.message).timestamp;
	if (typeof raw === "number" && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
	if (typeof raw === "string") {
		const parsed = Date.parse(raw);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
}

function piModel(row: Record<string, unknown>): { model?: string; modelProvider?: string } {
	const message = object(row.message);
	return {
		model: valueText(row.modelId) ?? valueText(row.model) ?? valueText(message.modelId) ?? valueText(message.model),
		modelProvider:
			valueText(row.provider) ??
			valueText(row.modelProvider) ??
			valueText(message.provider) ??
			valueText(message.modelProvider),
	};
}

function eventModel(row: Record<string, unknown>): { model?: string; modelProvider?: string } {
	const data = object(row.data);
	const header = object(data.header);
	const config = object(header.config);
	const nestedConfig = object(data.config);
	return {
		modelProvider:
			valueText(data.provider) ??
			valueText(data.modelProvider) ??
			valueText(config.provider) ??
			valueText(nestedConfig.provider),
		model:
			valueText(data.model) ?? valueText(data.modelId) ?? valueText(config.model) ?? valueText(nestedConfig.model),
	};
}

function safeName(name: string): boolean {
	return name !== "." && name !== ".." && !/[/\\\0]/u.test(name);
}

function dshSegment(value: string): string {
	if (value === "." || value === "..") return "~002E".repeat(value.length);
	return value.replace(
		/[^A-Za-z0-9._-]/g,
		(unit) => `~${unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`,
	);
}

function decodeOneZstdFrame(compressed: Buffer): string {
	if (typeof zlib.zstdDecompressSync === "function") {
		return zlib.zstdDecompressSync(compressed).toString("utf8");
	}
	return "";
}

function decodeZstdFramesSync(compressed: Buffer, maxOutput: number): string {
	if (typeof zlib.zstdDecompressSync !== "function") return "";
	const starts: number[] = [];
	for (let offset = 0; offset <= compressed.length - ZSTD_MAGIC.length; offset += 1) {
		if (compressed.subarray(offset, offset + ZSTD_MAGIC.length).equals(ZSTD_MAGIC)) starts.push(offset);
	}
	if (starts[0] !== 0) starts.unshift(0);
	let output = "";
	for (let index = 0; index < starts.length; index += 1) {
		const frame = compressed.subarray(starts[index]!, starts[index + 1] ?? compressed.length);
		try {
			output += decodeOneZstdFrame(frame);
		} catch {
			// A bounded prefix may end in the middle of the last frame. Earlier
			// frames remain useful for catalog metadata and title discovery.
			if (index < starts.length - 1) continue;
		}
		if (output.length >= maxOutput) return output.slice(0, maxOutput);
	}
	return output;
}

function decodePrefix(compressed: Buffer): Promise<string> {
	const decoded = decodeZstdFramesSync(compressed, HEADER_BYTES);
	if (decoded) return Promise.resolve(decoded);
	if (typeof zlib.createZstdDecompress !== "function") return Promise.resolve("");
	return new Promise((resolve) => {
		const stream = zlib.createZstdDecompress();
		let output = Buffer.alloc(0);
		const finish = () => {
			resolve(output.toString("utf8"));
			stream.destroy();
		};
		stream.on("data", (chunk: Buffer) => {
			output = Buffer.concat([output, chunk.subarray(0, HEADER_BYTES - output.length)]);
			if (output.length >= HEADER_BYTES) finish();
		});
		stream.once("end", finish);
		stream.once("error", finish);
		stream.end(compressed);
	});
}

function dshEventTime(row: Record<string, unknown>): number | undefined {
	const raw = row.time ?? row.timestamp;
	if (typeof raw === "number" && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
	if (typeof raw === "string") {
		const parsed = Date.parse(raw);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
}

function dshMessages(
	row: Record<string, unknown>,
): Array<{ role: "user" | "assistant" | "tool" | "thinking"; text: string }> {
	const data = object(row.data);
	const message = object(data.message);
	const blocks = Array.isArray(message.content) ? message.content : data.content;
	const text = contentText(blocks);
	if (text) {
		const hasThinking =
			Array.isArray(blocks) &&
			blocks.some((part) => {
				const type = valueText(object(part).type);
				return type === "thinking" || type === "reasoning";
			});
		return [
			{
				role: hasThinking
					? "thinking"
					: row.type === "user/message"
						? "user"
						: row.type === "tool/result"
							? "tool"
							: "assistant",
				text,
			},
		];
	}
	if (row.type === "tool/call") {
		const name = valueText(data.name);
		const args = data.arguments;
		const serialized = args === undefined ? undefined : typeof args === "string" ? args : JSON.stringify(args);
		const output = [name, serialized].filter(Boolean).join("\n");
		return output ? [{ role: "tool", text: output }] : [];
	}
	return [];
}

async function safeRoot(files: SessionFiles, path: string): Promise<string | undefined> {
	try {
		return await files.realPath(path);
	} catch (error) {
		if (!isMissing(error)) throw error;
	}
}

async function rootPath(files: SessionFiles, path: string | undefined, home: string) {
	if (!path) return undefined;
	if (path === "~") return safeRoot(files, home);
	if (/^~[/\\]/u.test(path)) return safeRoot(files, files.join(home, path.slice(2)));
	return files.isAbsolute(path) ? safeRoot(files, path) : undefined;
}

async function children(files: SessionFiles, dir: string, kind: "directory" | "file") {
	return (await files.list(dir)).filter((entry) => entry.kind === kind && safeName(entry.name));
}

interface DshLocation {
	readonly file: string;
	readonly entry: SessionFileEntry;
	readonly id: string;
	readonly identity?: SessionFileIdentity;
}

interface DshCache {
	readonly directories: Map<string, { stamp: string; entries: SessionFileEntry[] }>;
	readonly sessions: Map<string, { stamp: string; session: FileCatalogSession }>;
}

// Scope by adapter (and therefore host). SSH lacks reliable change times and
// continues to use the server's current listing on every request.
const dshCaches = new WeakMap<SessionFiles, DshCache>();
const DSH_CACHE_LIMIT = 4096;
const LIST_BATCH = 12;

function remember<T>(cache: Map<string, T>, key: string, value: T) {
	cache.delete(key);
	cache.set(key, value);
	if (cache.size > DSH_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

function stable(identity: SessionFileIdentity) {
	// A second write may have the same timestamps on a coarse filesystem.
	return Date.now() - Math.max(identity.modifiedAt, identity.changedAt) > 2000;
}

async function dshChildren(files: SessionFiles, cache: DshCache, path: string, kind: "directory" | "file") {
	if (!files.identity) return children(files, path, kind);
	const before = await files.identity(path);
	if (before?.kind !== "directory") return [];
	const reusable = stable(before);
	const cached = cache.directories.get(path);
	if (reusable && cached?.stamp === before.stamp) return cached.entries;
	cache.directories.delete(path);
	const entries = await children(files, path, kind);
	if (reusable && entries.length <= DSH_CACHE_LIMIT && (await files.identity(path))?.stamp === before.stamp) {
		remember(cache.directories, path, { stamp: before.stamp, entries });
	}
	return entries;
}

async function latestDshLog(
	files: SessionFiles,
	cache: DshCache,
	projectDir: string,
	id: string,
): Promise<DshLocation | undefined> {
	const dir = files.join(projectDir, id);
	let latest: DshLocation | undefined;
	let generation = -1;
	for (const entry of await dshChildren(files, cache, dir, "file")) {
		const match = DSH_LOG.exec(entry.name);
		if (!match) continue;
		const version = Number(match[1] ?? 0);
		if (version < generation) continue;
		// Directory metadata tracks membership only. An append can change which
		// of the plain and compressed logs wins without touching the directory.
		const file = files.join(dir, entry.name);
		const identity = await files.identity?.(file);
		if (files.identity && identity?.kind !== "file") continue;
		const modifiedAt = identity?.modifiedAt ?? entry.modifiedAt;
		if (version === generation && (modifiedAt ?? 0) <= (latest?.entry.modifiedAt ?? 0)) continue;
		latest = { file, id, entry: { ...entry, modifiedAt }, identity };
		generation = version;
	}
	return latest;
}

async function listedDshSession(files: SessionFiles, cache: DshCache, cwd: string, location: DshLocation) {
	const { file, id, entry, identity } = location;
	const reusable = identity !== undefined && stable(identity);
	const previous = cache.sessions.get(file);
	if (reusable && previous?.stamp === identity.stamp && previous.session.cwd === cwd) {
		const resolved = await safeRoot(files, file);
		return resolved && files.samePath(resolved, file) ? { ...previous.session } : undefined;
	}
	cache.sessions.delete(file);
	const session = await readSession(files, "dsh", cwd, file, id, entry);
	if (!session || !reusable) return session;
	const after = await files.identity?.(file);
	if (after?.stamp !== identity.stamp) return;
	if ((session.model?.length ?? 0) + (session.modelProvider?.length ?? 0) <= 1024) {
		remember(cache.sessions, file, { stamp: identity.stamp, session: { ...session } });
	}
	return session;
}

async function listDshSessions(files: SessionFiles, projectDir: string, cwd: string, ids?: ReadonlySet<string>) {
	const current = dshCaches.get(files) ?? { directories: new Map(), sessions: new Map() };
	dshCaches.set(files, current);
	const folders = (await dshChildren(files, current, projectDir, "directory")).filter(
		(entry) => !ids || ids.has(entry.name),
	);
	const sessions: FileCatalogSession[] = [];
	for (let index = 0; index < folders.length; index += LIST_BATCH) {
		const batch = await Promise.all(
			folders.slice(index, index + LIST_BATCH).map(async ({ name }) => {
				const location = await latestDshLog(files, current, projectDir, name);
				if (location) return listedDshSession(files, current, cwd, location);
			}),
		);
		for (const session of batch) if (session) sessions.push(session);
	}
	return sessions;
}

async function readSession(
	files: SessionFiles,
	client: "pi" | "dsh" | "claude",
	cwd: string,
	file: string,
	expectedId: string,
	entry: SessionFileEntry,
): Promise<FileCatalogSession | undefined> {
	// A configured root may be a symlink. Descendants must resolve to the actual catalog path.
	const resolved = await safeRoot(files, file);
	if (!resolved || !files.samePath(resolved, file)) return undefined;
	const compressed = entry.name.endsWith(".zstd");
	const bytes = await files.head(file, compressed ? COMPRESSED_PREFIX_BYTES : HEADER_BYTES);
	if (!bytes) return undefined;
	const prefix = compressed ? await decodePrefix(bytes) : bytes.toString("utf8");
	const lines = prefix.split("\n").slice(0, -1);
	const header = metadata(lines[0] ?? "");
	if (client === "claude") {
		let cwdMatches = false;
		let hasSession = false;
		let title: string | undefined;
		let model: string | undefined;
		let modelProvider: string | undefined;
		for (const line of lines) {
			const row = metadata(line);
			if (!row) continue;
			if (row.isSidechain === true || row.isMeta === true) continue;
			const rowSessionId = valueText(row.sessionId) ?? valueText(row.session_id);
			if (rowSessionId && rowSessionId !== expectedId) continue;
			if (rowSessionId === expectedId) hasSession = true;
			const rowCwd = valueText(row.cwd);
			if (rowCwd && files.isAbsolute(rowCwd) && files.samePath(rowCwd, cwd)) cwdMatches = true;
			const message = object(row.message);
			const messageModel = valueText(message.model) ?? valueText(row.model);
			if (messageModel) {
				model = messageModel;
				if (messageModel.toLowerCase().includes("claude")) modelProvider = "anthropic";
			}
			if (row.type === "custom-title") title = valueText(row.customTitle) ?? title;
			if (row.type === "ai-title") title = valueText(row.aiTitle) ?? title;
			if (!title && row.type === "user") title = contentText(message.content)?.slice(0, 160);
		}
		if (!hasSession || !cwdMatches) return undefined;
		return {
			file,
			cwd,
			externalSessionId: expectedId,
			title: title?.trim() || undefined,
			updatedAt: entry.modifiedAt,
			model,
			modelProvider,
		};
	}
	if (
		header?.type !== "session" ||
		typeof header.id !== "string" ||
		typeof header.cwd !== "string" ||
		!files.isAbsolute(header.cwd) ||
		!files.samePath(header.cwd, cwd)
	)
		return undefined;
	let id = expectedId;
	if (client === "dsh") {
		if (isDshChild(header)) return undefined;
		id = header.id;
		const segment = dshSegment(id);
		if (segment !== expectedId || !id || id.length > 256) return undefined;
	} else if (header.id !== id) return undefined;
	const timestamp =
		typeof header.createdAt === "number" ? header.createdAt : Date.parse(String(header.timestamp ?? ""));
	const titleEvent = client === "pi" ? "session_info" : "session/title";
	const titleRow = lines
		.slice(1)
		.reverse()
		.filter((line) => line.includes(`"${titleEvent}"`))
		.map(metadata)
		.find((row) => row?.type === titleEvent);
	const data = titleRow?.data;
	const name =
		client === "pi" ? titleRow?.name : data && typeof data === "object" && "title" in data ? data.title : undefined;
	let model: string | undefined;
	let modelProvider: string | undefined;
	if (client === "pi") {
		for (const line of lines) {
			const row = metadata(line);
			if (!row) continue;
			const found = piModel(row);
			if (found.model) model = found.model;
			if (found.modelProvider) modelProvider = found.modelProvider;
		}
	} else if (client === "dsh") {
		for (const line of lines) {
			const row = metadata(line);
			if (!row) continue;
			const found = eventModel(row);
			if (found.model) model = found.model;
			if (found.modelProvider) modelProvider = found.modelProvider;
		}
		if ((!model || !modelProvider) && bytes.length >= (compressed ? COMPRESSED_PREFIX_BYTES : HEADER_BYTES)) {
			const fullBytes = await files.head(file, MAX_DSH_HISTORY_BYTES);
			if (fullBytes && fullBytes.length > bytes.length) {
				const fullSource = compressed
					? decodeZstdFramesSync(fullBytes, MAX_DSH_HISTORY_TEXT * 8)
					: fullBytes.toString("utf8");
				for (const line of fullSource.split("\n")) {
					const row = metadata(line);
					if (!row) continue;
					const found = eventModel(row);
					if (found.model) model = found.model;
					if (found.modelProvider) modelProvider = found.modelProvider;
				}
			}
		}
	}
	return {
		file,
		cwd,
		externalSessionId: id,
		title: typeof name === "string" ? name.trim().slice(0, 160) || undefined : undefined,
		updatedAt: entry.modifiedAt ?? (Number.isFinite(timestamp) ? timestamp : undefined),
		model,
		modelProvider,
	};
}

function isDshChild(header: Record<string, unknown>) {
	return header.origin === "subagent" || Boolean(header.parentSession) || Number(header.delegationDepth ?? 0) > 0;
}

async function readDshLog(
	files: SessionFiles,
	session: FileCatalogSession,
): Promise<{ source: string; truncated: boolean } | undefined> {
	const bytes = await files.head(session.file, MAX_DSH_HISTORY_BYTES + 1);
	if (!bytes) return;
	const compressed = session.file.endsWith(".zstd");
	const limit = MAX_DSH_HISTORY_TEXT * 8;
	const input = bytes.subarray(0, MAX_DSH_HISTORY_BYTES);
	const source = compressed ? decodeZstdFramesSync(input, limit) : input.toString("utf8");
	// Recheck the bytes used for history and delivery evidence, even on a catalog hit.
	const header = metadata(source.split("\n", 1)[0] ?? "");
	if (
		header?.type !== "session" ||
		header.id !== session.externalSessionId ||
		isDshChild(header) ||
		typeof header.cwd !== "string" ||
		!files.samePath(header.cwd, session.cwd)
	)
		return;
	return {
		source,
		truncated:
			bytes.length > MAX_DSH_HISTORY_BYTES || (compressed && (source.length === 0 || source.length >= limit)),
	};
}

export async function readDshTurn(files: SessionFiles, cwd: string, externalSessionId: string, messageId: string) {
	const [session] = await listFileSessions(files, "dsh", cwd, new Set([externalSessionId]));
	if (!session) return;
	const log = await readDshLog(files, session);
	if (!log) return;
	const lines = log.source.split("\n").slice(0, -1);
	let turn: number | undefined;
	let matched = false;
	let reply: string | undefined;
	for (const line of lines.slice(1)) {
		const row = metadata(line);
		if (!row) {
			if (line.trim() && turn !== undefined) return;
			continue;
		}
		const data = object(row.data);
		if (row.type === "turn/start") {
			turn = typeof data.turn === "number" && Number.isSafeInteger(data.turn) ? data.turn : undefined;
			matched = false;
			reply = undefined;
		}
		if (turn === undefined) continue;
		if (row.type === "user/message" && data.id === messageId) matched = true;
		if (row.type === "assistant/message" && data.turn === turn && matched) {
			reply = contentText(object(data.message).content)?.slice(0, 64 * 1024) ?? reply;
		}
		if (row.type === "turn/end") {
			if (matched && data.turn === turn) return dshTurnOutcome(data.reason, reply);
			turn = undefined;
		}
	}
}

export async function readDshHistory(
	files: SessionFiles,
	cwd: string,
	session: FileCatalogSession,
): Promise<AgentSessionHistory> {
	const basename = session.file.split(/[/\\]/u).at(-1) ?? "";
	const id = session.file.split(/[/\\]/u).at(-2) ?? "";
	const current = await readSession(files, "dsh", cwd, session.file, id, { name: basename, kind: "file" });
	if (!current || current.externalSessionId !== session.externalSessionId) {
		throw new Error("DSH session is no longer available in this project");
	}
	const log = await readDshLog(files, current);
	if (!log) throw new Error("DSH session is no longer available in this project");
	const { source, truncated } = log;
	const messages: AgentHistoryMessage[] = [];
	let model = current.model;
	let modelProvider = current.modelProvider;
	let total = 0;
	for (const line of source.split("\n")) {
		const row = metadata(line);
		if (!row || row.type === "session") continue;
		const found = eventModel(row);
		if (found.model) model = found.model;
		if (found.modelProvider) modelProvider = found.modelProvider;
		if (row.surfaceOp && typeof row.surfaceOp === "object") continue;
		const at = dshEventTime(row);
		for (const message of dshMessages(row)) {
			const text = message.text.slice(0, MAX_DSH_HISTORY_TEXT);
			messages.push({ role: message.role, text, at });
			total += text.length;
		}
	}
	let remaining = MAX_DSH_HISTORY_TEXT;
	const bounded = messages.flatMap((message) => {
		if (remaining <= 0) return [];
		const text = message.text.slice(0, remaining);
		remaining -= text.length;
		return [{ ...message, text }];
	});
	return {
		externalSessionId: session.externalSessionId,
		cwd,
		model,
		modelProvider,
		messages: bounded,
		truncated: truncated || total > MAX_DSH_HISTORY_TEXT || bounded.length < messages.length,
	};
}

export async function readPiHistoryFromFile(
	files: SessionFiles,
	cwd: string,
	session: FileCatalogSession,
): Promise<AgentSessionHistory> {
	const basename = session.file.split(/[/\\]/u).at(-1) ?? "";
	const id = basename.match(PI_FILE)?.[1] ?? session.externalSessionId;
	const current = await readSession(files, "pi", cwd, session.file, id, {
		name: basename,
		kind: "file",
	});
	if (!current || current.externalSessionId !== session.externalSessionId) {
		throw new Error("Pi session is no longer available in this project");
	}
	const bytes = await files.head(session.file, MAX_PI_HISTORY_BYTES);
	const messages: AgentHistoryMessage[] = [];
	let model = current.model;
	let modelProvider = current.modelProvider;
	let total = 0;
	for (const line of bytes?.toString("utf8").split("\n") ?? []) {
		const row = metadata(line);
		if (!row) continue;
		const found = piModel(row);
		if (found.model) model = found.model;
		if (found.modelProvider) modelProvider = found.modelProvider;
		if (row.type !== "message") continue;
		for (const part of piMessageParts(object(row.message))) {
			const text = part.text.slice(0, MAX_PI_HISTORY_TEXT);
			messages.push({ role: part.role, text, at: piEventTime(row) });
			total += text.length;
		}
	}
	let remaining = MAX_PI_HISTORY_TEXT;
	const bounded = messages.flatMap((message) => {
		if (remaining <= 0) return [];
		const text = message.text.slice(0, remaining);
		remaining -= text.length;
		return [{ ...message, text }];
	});
	return {
		externalSessionId: session.externalSessionId,
		cwd,
		model,
		modelProvider,
		messages: bounded,
		truncated:
			(bytes?.length ?? 0) >= MAX_PI_HISTORY_BYTES ||
			total > MAX_PI_HISTORY_TEXT ||
			bounded.length < messages.length,
	};
}

export async function readClaudeHistoryFromFile(
	files: SessionFiles,
	cwd: string,
	session: FileCatalogSession,
): Promise<AgentSessionHistory> {
	const basename = session.file.split(/[/\\]/u).at(-1) ?? "";
	const id = basename.replace(/\.jsonl$/iu, "");
	const current = await readSession(files, "claude", cwd, session.file, id, { name: basename, kind: "file" });
	if (!current || current.externalSessionId !== session.externalSessionId) {
		throw new Error("Claude Code session is no longer available in this project");
	}
	const bytes = await files.head(session.file, 8 * 1024 * 1024);
	const history = readClaudeHistory(bytes?.toString("utf8").split("\n") ?? [], id, cwd);
	return {
		...history,
		model: history.model ?? current.model,
		modelProvider: history.model ? history.modelProvider : current.modelProvider,
		truncated: history.truncated || (bytes?.length ?? 0) >= 8 * 1024 * 1024,
	};
}

export async function inspectFileSession(
	files: SessionFiles,
	client: "pi" | "dsh" | "claude",
	cwd: string,
	session: FileCatalogSession,
) {
	const file = session.file;
	const basename = file.split(/[/\\]/u).at(-1) ?? "";
	const id = client === "pi" || client === "claude" ? session.externalSessionId : (file.split(/[/\\]/u).at(-2) ?? "");
	const current = await readSession(files, client, cwd, file, id, { name: basename, kind: "file" });
	return current?.externalSessionId === session.externalSessionId;
}

export async function listFileSessions(
	files: SessionFiles,
	client: "pi" | "dsh" | "claude",
	cwd: string,
	requestedIds?: ReadonlySet<string>,
): Promise<FileCatalogSession[]> {
	const ids = client === "dsh" && requestedIds ? new Set([...requestedIds].map(dshSegment)) : requestedIds;
	const home = await files.home();
	const agentDir =
		(await files.configuredRoot(client)) ||
		(client === "pi" ? "~/.pi/agent" : client === "dsh" ? "~/.dsh" : "~/.claude");
	const root = await rootPath(files, agentDir, home);
	const sessionRoot = root && (await safeRoot(files, files.join(root, "sessions")));
	const locations: { file: string; entry: SessionFileEntry; id: string }[] = [];
	let sessions: FileCatalogSession[] = [];
	if (client === "pi") {
		const settingsBytes = root ? await files.head(files.join(root, "settings.json"), 64 * 1024) : undefined;
		const setting = settingsBytes ? metadata(settingsBytes.toString("utf8"))?.sessionDir : undefined;
		const extraDir = (await files.piSessionDir()) || (typeof setting === "string" ? setting : undefined);
		const extraRoot = await rootPath(files, extraDir, home);
		const slug = cwd.replace(/^[/\\]/u, "").replace(/[/\\:]/gu, "-");
		const dirs = sessionRoot ? [files.join(sessionRoot, `--${slug}--`)] : [];
		if (extraRoot) dirs.unshift(extraRoot);
		for (const dir of new Set(dirs)) {
			for (const entry of await children(files, dir, "file")) {
				const id = PI_FILE.exec(entry.name)?.[1];
				if (id && (!ids || ids.has(id))) locations.push({ file: files.join(dir, entry.name), entry, id });
			}
		}
	} else if (client === "dsh" && sessionRoot) {
		const slug = dshSegment(cwd.replace(/[/\\:]+/gu, "-")).replace(/^-+/u, "") || "root";
		const projectDir = files.join(sessionRoot, `--${slug.slice(0, 251)}--`);
		sessions = await listDshSessions(files, projectDir, cwd, ids);
	} else if (client === "claude") {
		const projectRoot = root && (await safeRoot(files, files.join(root, "projects")));
		const withoutLeadingSlash = cwd.replace(/^[/\\]+/u, "");
		const pathSlug = withoutLeadingSlash.replace(/[/\\]/gu, "-");
		const windowsSlug = pathSlug.replaceAll(":", "-");
		const slugs = new Set([pathSlug, `-${pathSlug}`, windowsSlug, `-${windowsSlug}`]);
		const dirs = projectRoot ? [...slugs].map((slug) => files.join(projectRoot, slug)) : [];
		for (const dir of new Set(dirs)) {
			for (const entry of await children(files, dir, "file")) {
				const id = CLAUDE_FILE.exec(entry.name)?.[1];
				if (id && (!ids || ids.has(id))) locations.push({ file: files.join(dir, entry.name), entry, id });
			}
		}
	}

	const visited = new Set<string>();
	for (let index = 0; index < locations.length; index += LIST_BATCH) {
		const batch = await Promise.all(
			locations.slice(index, index + LIST_BATCH).map(async ({ file, entry, id }) => {
				if (visited.has(file)) return undefined;
				visited.add(file);
				return readSession(files, client, cwd, file, id, entry);
			}),
		);
		for (const session of batch) if (session) sessions.push(session);
	}
	const discovered = new Map<string, FileCatalogSession | undefined>();
	for (const session of sessions) {
		if (!requestedIds || requestedIds.has(session.externalSessionId))
			discovered.set(session.externalSessionId, discovered.has(session.externalSessionId) ? undefined : session);
	}
	return [...discovered.values()]
		.flatMap((session) => (session ? [session] : []))
		.sort(
			(a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.externalSessionId.localeCompare(b.externalSessionId),
		);
}
