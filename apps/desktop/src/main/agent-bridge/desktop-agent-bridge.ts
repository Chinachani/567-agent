import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
	type AcpDeliveryCheck,
	AcpSessionListUnsupported,
	type AgentApprovalMode,
	type AgentCatalogSession,
	type AgentProcessSpec,
	type AgentSessionHistory,
	type AgentStateFreshness,
	buildAgentProcess,
	createAcpSession,
	forkCodex,
	type LineProcess,
	listExternalAgentProfiles,
	lookupAcpSessions,
	lookupCodexSessions,
	readAcpCatalog,
	readAcpHistory,
	readAcpModels,
	readCodexCatalog,
	readCodexHistory,
	readCodexModels,
	readCodexTurn,
} from "@567agent/agent-bridge";
import {
	type AgentAttempt,
	AgentTaskStore,
	agentAckStage,
	agentReplayState,
	agentStateFreshness,
	agentTaskStatus,
	executeAgentTask,
} from "@567agent/agent-bridge/node";
import { parseProjectLocation, type SshHost } from "@567agent/ssh-transport";
import type {
	DesktopAcpDeliveryCheckResult,
	DesktopAgentCatalog,
	DesktopAgentChatStatus,
	DesktopAgentDelivery,
	DesktopAgentScope,
	DesktopAgentSend,
	DesktopAgentSession,
	DesktopAgentSources,
} from "../../shared/agent-bridge-ipc.js";
import { samePath } from "../conversations/session-paths.js";
import { mainT } from "../i18n/messages.js";
import { ChatTurnBuffer } from "./chat-turn-buffer.js";
import { createCodexRolloutReader } from "./codex-rollout-file.js";
import {
	checkDatabaseSession,
	type DatabaseCatalogSession,
	type DatabaseCursor,
	type DatabaseSnapshots,
	listDatabaseSessions,
	readDatabaseHistory,
} from "./database-session-catalog.js";
import type { DesktopAgentApprovalBroker } from "./desktop-agent-approval-broker.js";
import {
	type FileCatalogSession,
	inspectFileSession,
	listFileSessions,
	readClaudeHistoryFromFile,
	readDshHistory,
	readDshTurn,
	readPiHistoryFromFile,
} from "./file-session-catalog.js";
import { type SavedAgentSession, SavedAgentSessions } from "./saved-agent-sessions.js";
import { isMissing, type SessionFiles } from "./session-files.js";

interface HostExecution {
	readonly files: SessionFiles;
	open(spec: AgentProcessSpec): Promise<LineProcess>;
}

interface BridgeDependencies {
	readonly root: string;
	readonly hosts: () => Promise<readonly SshHost[]>;
	readonly projects: () => Promise<readonly { readonly path: string; readonly name?: string }[]>;
	readonly clients?: () => DesktopAgentSources["clients"];
	readonly canSend: () => boolean;
	readonly approvalMode?: () => AgentApprovalMode;
	readonly approvals?: DesktopAgentApprovalBroker;
	readonly executablePath?: (client: DesktopAgentScope["client"], host: SshHost | undefined) => string | undefined;
	readonly execution: (host: SshHost | undefined, cwd: string) => HostExecution;
}

interface ScopeContext extends HostExecution {
	readonly cwd: string;
	readonly local: boolean;
	readonly executable?: string;
	readonly registration: string;
	readonly key: string;
}

interface Selection {
	readonly registration: string;
	readonly scopeKey: string;
	readonly session: AgentCatalogSession;
	readonly fileSession?: FileCatalogSession;
	readonly databaseSession?: DatabaseCatalogSession;
	readonly historyOnly?: boolean;
}

interface CatalogCursor {
	readonly scopeKey: string;
	readonly state:
		| { readonly native: string }
		| { readonly database: DatabaseCursor }
		| { readonly files: readonly FileCatalogSession[]; readonly offset: number };
}

function selectionTargetId(scopeKey: string, selection: Selection): string {
	const source = selection.databaseSession?.source;
	return hash(
		source
			? [scopeKey, selection.session.externalSessionId, source]
			: [scopeKey, selection.session.externalSessionId],
	);
}

const SELECTION_TTL = 2 * 60 * 60 * 1000;
const CATALOG_SNAPSHOT_TTL = 10 * 60 * 1000;
const PAGE_SIZE = 50;
const MAX_ACTIVE = 3;
class CatalogHandles<T> {
	private readonly entries = new Map<string, { readonly value: T; readonly expires: number }>();

	issue(value: T, limit: number): string {
		const id = randomUUID();
		this.entries.set(id, { value, expires: Date.now() + SELECTION_TTL });
		if (this.entries.size > limit) {
			const oldest = this.entries.keys().next().value;
			if (oldest) this.entries.delete(oldest);
		}
		return id;
	}

	get(id: string): T | undefined {
		const entry = this.entries.get(id);
		if (entry && entry.expires >= Date.now()) return entry.value;
		this.entries.delete(id);
	}
}

function hash(parts: readonly unknown[]): string {
	return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// Bind only transient list state to the local profile. Saved thread IDs and
// delivery receipts must remain addressable after a credential refresh.
async function catalogScope(context: ScopeContext, client: DesktopAgentScope["client"]) {
	const { files, key } = context;
	if (client !== "codex" || !context.local) return { key, cacheable: true };
	const root = (await files.codexRoot?.()) ?? files.join(await files.home(), ".codex");
	const scope = [key, context.executable, root];
	const liveOnly = { key: hash([...scope, "live-only"]), cacheable: false };
	if (!files.identity) return liveOnly;
	try {
		const path = await files.realPath(files.join(root, "auth.json"));
		const identity = await files.identity(path);
		if (identity?.kind !== "file") return liveOnly;
		return { key: hash([...scope, path, identity.stamp]), cacheable: true };
	} catch (error) {
		// Without a readable stamp, allow only the native current-account query.
		return isMissing(error) ? { key: hash([...scope, "missing"]), cacheable: true } : liveOnly;
	}
}

function savedSource(client: DesktopAgentScope["client"], selection: Selection): SavedAgentSession["source"] {
	if (client !== "opencode" && client !== "antigravity") return undefined;
	const source = selection.databaseSession?.source;
	return source === "session" || source === "session_v2" ? "opencode" : (source ?? "acp");
}

function snapshot(attempt: AgentAttempt, active = false, toolName?: string): DesktopAgentDelivery {
	const stateFreshness = agentStateFreshness(attempt.task, active);
	return {
		requestId: attempt.task.requestId,
		targetId: attempt.task.targetId,
		sessionId: attempt.task.externalSessionId,
		codexTurnId: attempt.task.codexTurnId,
		externalMessageId: attempt.task.externalMessageId,
		externalTurnId: attempt.task.externalTurnId,
		ackStage: agentAckStage(attempt.task),
		stateFreshness,
		replayState: agentReplayState(attempt.task),
		lastBridgeSequence: attempt.task.lastBridgeSequence ?? 0,
		writerLockState: active
			? "busy_local"
			: attempt.task.errorCode === "session_writer_conflict"
				? "busy_remote"
				: attempt.task.endedAt === undefined
					? "unknown"
					: "free",
		stateRevision: hash([
			attempt.task.targetId,
			attempt.task.updatedAt,
			attempt.task.status,
			attempt.task.lastBridgeSequence ?? 0,
		]),
		observedAt: attempt.task.updatedAt,
		status: active ? attempt.task.status : agentTaskStatus(attempt.task),
		prompt: attempt.task.prompt,
		updatedAt: attempt.task.updatedAt,
		model: attempt.reportedModel,
		text: attempt.finalText,
		usage: attempt.usage,
		toolName,
		errorMessage:
			attempt.task.errorCode === "session_writer_conflict"
				? mainT("agentBridge.writerConflict")
				: attempt.task.errorMessage,
		errorCode: attempt.task.errorCode,
		acpDeliveryChecks: attempt.acpDeliveryChecks,
	};
}

function historySnapshot(history: AgentSessionHistory, selection: Selection): AgentSessionHistory {
	return {
		...history,
		stateFreshness: selection.historyOnly
			? "deactivated_readonly"
			: selection.databaseSession
				? "cached_snapshot"
				: "replayed",
		replayState: "complete",
		observedAt: Date.now(),
	};
}

export class DesktopAgentBridge {
	private readonly sessions = new CatalogHandles<Selection>();
	private readonly cursors = new CatalogHandles<CatalogCursor>();
	private readonly databaseSnapshots: DatabaseSnapshots = new Map();
	private readonly catalogSnapshots = new Map<
		string,
		{ readonly sessions: readonly AgentCatalogSession[]; readonly expiresAt: number }
	>();
	private readonly savedSessions: SavedAgentSessions;
	private readonly reconciling = new Map<string, Promise<DesktopAgentDelivery>>();
	private readonly checkingAcp = new Map<string, Promise<DesktopAcpDeliveryCheckResult>>();
	// Keep the last few turns available for a renderer that missed the final poll.
	private readonly finishedTurns = new Map<string, ChatTurnBuffer>();
	private readonly active = new Map<
		string,
		{
			readonly controller: AbortController;
			readonly registration: string;
			readonly turn: ChatTurnBuffer;
			settled: Promise<unknown>;
			delivery: DesktopAgentDelivery;
		}
	>();

	constructor(private readonly dependencies: BridgeDependencies) {
		this.savedSessions = new SavedAgentSessions(dependencies.root);
	}

	private clients() {
		return this.dependencies.clients?.() ?? [];
	}

	private clientAvailable(client: DesktopAgentScope["client"]): boolean {
		return this.clients().some(({ id }) => id === client);
	}

	async sources(): Promise<DesktopAgentSources> {
		const [hosts, projects] = await Promise.all([this.dependencies.hosts(), this.dependencies.projects()]);
		const clients = this.clients();
		const active = new Set(clients.map(({ id }) => id));
		return {
			clients,
			historyClients: listExternalAgentProfiles()
				.filter(({ id }) => id !== "codex" && !active.has(id))
				.map(({ id, label }) => ({ id, label })),
			hosts: hosts.map(({ id, label }) => ({ id, label })),
			projects: projects.flatMap(({ path, name }) => {
				try {
					const location = parseProjectLocation(path);
					return [{ path, name, hostId: location.kind === "ssh" ? location.hostId : null }];
				} catch {
					return [];
				}
			}),
		};
	}

	async catalog(scope: DesktopAgentScope, cursor?: string): Promise<DesktopAgentCatalog> {
		const context = await this.resolve(scope);
		const { key: catalogKey, cacheable } = await catalogScope(context, scope.client);
		const page = cursor ? this.cursors.get(cursor) : undefined;
		if (cursor && page?.scopeKey !== catalogKey) throw new Error(mainT("agentBridge.catalogExpired"));
		const { client } = scope;
		const { cwd, key, registration } = context;
		if (client === "codex" || client === "opencode" || client === "antigravity") {
			if (client !== "codex" && context.local && (!page || "database" in page.state)) {
				const after = page && "database" in page.state ? page.state.database : undefined;
				try {
					const { sessions, next } = await listDatabaseSessions(client, {
						files: context.files,
						cwd,
						limit: PAGE_SIZE,
						after,
						snapshots: this.databaseSnapshots,
						scopeKey: key,
					});
					if (after || sessions.length > 0) {
						return {
							sessions: sessions.map((session) =>
								this.select({
									session,
									registration,
									scopeKey: key,
									databaseSession: session,
								}),
							),
							nextCursor: next
								? this.cursors.issue({ scopeKey: key, state: { database: next } }, 128)
								: undefined,
						};
					}
				} catch (error) {
					if (after) throw error;
					// A first-page database failure can still be recovered from the live ACP catalog.
				}
			}
			const native = page && "native" in page.state ? page.state.native : undefined;
			try {
				const result =
					client === "codex"
						? await this.codexPage(context, native)
						: await readAcpCatalog(
								await context.open(buildAgentProcess({ client, cwd, executable: context.executable })),
								client,
								cwd,
								native,
							).catch((error: unknown) => {
								if (error instanceof AcpSessionListUnsupported) {
									throw new Error(
										mainT(
											context.local
												? "agentBridge.acpListUnavailable"
												: "agentBridge.acpRemoteListUnavailable",
										),
									);
								}
								throw error;
							});
				const sessions =
					native || !cacheable ? result.sessions : this.rememberCatalog(catalogKey, client, result.sessions);
				return {
					sessions: sessions.map((session) => this.select({ session, registration, scopeKey: key })),
					nextCursor: result.nextCursor
						? this.cursors.issue({ scopeKey: catalogKey, state: { native: result.nextCursor } }, 128)
						: undefined,
				};
			} catch (error) {
				if (!native && cacheable) {
					const fallback = this.catalogFallback(context, client, catalogKey);
					if (fallback) return fallback;
				}
				throw error;
			}
		}
		const found =
			page && "files" in page.state
				? page.state
				: { files: await listFileSessions(context.files, client, cwd), offset: 0 };
		const offset = found.offset + PAGE_SIZE;
		return {
			sessions: found.files
				.slice(found.offset, offset)
				.map((session) => this.select({ session, registration, scopeKey: key, fileSession: session })),
			nextCursor:
				offset < found.files.length
					? this.cursors.issue({ scopeKey: key, state: { files: found.files, offset } }, 128)
					: undefined,
		};
	}

	async create(scope: DesktopAgentScope): Promise<DesktopAgentSession> {
		if (scope.client !== "opencode" && scope.client !== "antigravity") {
			throw new Error(mainT("agentBridge.createUnsupported"));
		}
		const context = await this.resolve(scope);
		const process = await context.open(
			buildAgentProcess({ client: scope.client, cwd: context.cwd, executable: context.executable }),
		);
		const session = await createAcpSession(process, scope.client, { cwd: context.cwd });
		try {
			const selection = {
				session: {
					externalSessionId: session.externalSessionId,
					cwd: context.cwd,
					model: session.model,
					stateFreshness: "live_rpc" as const,
					observedAt: Date.now(),
				},
				registration: context.registration,
				scopeKey: context.key,
			};
			this.rememberCatalog(context.key, scope.client, [
				...(this.catalogSnapshots.get(`${context.key}:${scope.client}`)?.sessions ?? []),
				selection.session,
			]);
			return this.select(selection);
		} finally {
			await session.close();
		}
	}

	private rememberCatalog(
		key: string,
		client: DesktopAgentScope["client"],
		sessions: readonly AgentCatalogSession[],
	): readonly AgentCatalogSession[] {
		const now = Date.now();
		const snapshot = sessions.map((session) => ({ ...session, observedAt: session.observedAt ?? now }));
		this.catalogSnapshots.set(`${key}:${client}`, { sessions: snapshot, expiresAt: now + CATALOG_SNAPSHOT_TTL });
		if (this.catalogSnapshots.size > 64)
			this.catalogSnapshots.delete(this.catalogSnapshots.keys().next().value ?? "");
		return snapshot;
	}

	private catalogFallback(
		context: ScopeContext,
		client: DesktopAgentScope["client"],
		catalogKey: string,
	): DesktopAgentCatalog | undefined {
		const cached = this.catalogSnapshots.get(`${catalogKey}:${client}`);
		if (!cached || cached.expiresAt < Date.now()) return undefined;
		return {
			sessions: cached.sessions.map((session) =>
				this.select({
					session: { ...session, stateFreshness: "cached_snapshot" },
					registration: context.registration,
					scopeKey: context.key,
				}),
			),
		};
	}

	async fork(scope: DesktopAgentScope, selectionId: string): Promise<DesktopAgentSession> {
		if (scope.client !== "codex") throw new Error(mainT("agentBridge.forkUnsupported"));
		const { selection } = await this.selectionForScope(scope, selectionId);
		const context = await this.resolve(scope);
		if (context.key !== selection.scopeKey) throw new Error(mainT("agentBridge.projectMoved"));
		const forked = await forkCodex(
			await context.open(buildAgentProcess({ client: "codex", cwd: context.cwd, executable: context.executable })),
			context.cwd,
			selection.session.externalSessionId,
			context.local,
		);
		const forkedFrom = context.local ? selection.session.externalSessionId : undefined;
		if (forkedFrom) {
			await this.savedSessions.set("codex", context.key, { threadId: forked.externalSessionId, forkedFrom }, true);
		}
		return {
			...this.select({ session: forked, registration: selection.registration, scopeKey: context.key }),
			forkedFrom,
		};
	}

	async saved(scope: DesktopAgentScope): Promise<readonly DesktopAgentSession[]> {
		const { client } = scope;
		const historyOnly = client !== "codex" && !this.clientAvailable(client);
		const context = await this.localSavedContext(scope, historyOnly);
		const saved = await this.savedSessions.list(client, context.key);
		if (saved.length === 0) return [];
		const found = await this.lookupSaved(client, context, saved, historyOnly);
		const byId = new Map(
			found.map((selection) => [
				JSON.stringify([selection.session.externalSessionId, savedSource(client, selection)]),
				selection,
			]),
		);
		return saved.flatMap(({ threadId, source, forkedFrom }) => {
			const selection = byId.get(JSON.stringify([threadId, source]));
			return selection ? [{ ...this.select({ ...selection, historyOnly }), forkedFrom }] : [];
		});
	}

	private async lookupSaved(
		client: DesktopAgentScope["client"],
		context: ScopeContext,
		saved: readonly SavedAgentSession[],
		historyOnly = false,
	): Promise<readonly Selection[]> {
		const { cwd, files, registration, key: scopeKey } = context;
		const ids = saved.map((item) => item.threadId);
		if (client === "codex") {
			const sessions = await lookupCodexSessions(await this.openCodexProcess(context), cwd, ids);
			return sessions.map((session) => ({ session, registration, scopeKey }));
		}
		if (client === "opencode" || client === "antigravity") {
			const nativeIds = saved.filter((item) => item.source === "acp").map((item) => item.threadId);
			const databaseIds = saved.filter((item) => item.source !== "acp").map((item) => item.threadId);
			const [native, database] = await Promise.all([
				!historyOnly && nativeIds.length ? this.lookupNative(context, client, nativeIds) : [],
				databaseIds.length
					? listDatabaseSessions(client, { files, cwd, limit: databaseIds.length * 3, ids: databaseIds }).then(
							(page) => page.sessions,
						)
					: [],
			]);
			return [
				...native.map((session) => ({ session, registration, scopeKey })),
				...database.map((session) => ({ session, registration, scopeKey, databaseSession: session })),
			];
		}
		const sessions = await listFileSessions(files, client, cwd, new Set(ids));
		return sessions.map((session) => ({ session, registration, scopeKey, fileSession: session }));
	}

	private async lookupNative(context: ScopeContext, client: "opencode" | "antigravity", ids: readonly string[]) {
		return lookupAcpSessions(
			await context.open(buildAgentProcess({ client, cwd: context.cwd, executable: context.executable })),
			client,
			context.cwd,
			ids,
		);
	}

	async setSaved(scope: DesktopAgentScope, selectionId: string, save: boolean): Promise<void> {
		const context = await this.localSavedContext(scope, !save && scope.client !== "codex");
		const { selection } = this.getSelection(selectionId, context.registration);
		if (selection.scopeKey !== context.key) throw new Error(mainT("agentBridge.projectMoved"));
		if (save && selection.historyOnly) throw new Error(mainT("agentBridge.archiveReadOnly"));
		const { client } = scope;
		const item = { threadId: selection.session.externalSessionId, source: savedSource(client, selection) };
		if (save) {
			const sessions = await this.lookupSaved(client, context, [item]);
			if (!sessions.some((candidate) => savedSource(client, candidate) === item.source)) {
				throw new Error(
					mainT(client === "codex" ? "agentBridge.codexSessionUnavailable" : "agentBridge.sessionMoved"),
				);
			}
		}
		await this.savedSessions.set(client, context.key, item, save);
	}

	private localSavedContext(scope: DesktopAgentScope, historyOnly = false) {
		if (scope.hostId !== null) throw new Error(mainT("agentBridge.savedLocalOnly"));
		return this.resolve(scope, historyOnly);
	}

	private openCodexProcess(context: ScopeContext) {
		return context.open(buildAgentProcess({ client: "codex", cwd: context.cwd, executable: context.executable }));
	}

	async models(scope: DesktopAgentScope, selectionId: string) {
		const context = await this.resolve(scope);
		const { selection, targetId } = this.getSelection(selectionId, context.registration);
		if (context.key !== selection.scopeKey) throw new Error(mainT("agentBridge.projectMoved"));
		if (selection.historyOnly) throw new Error(mainT("agentBridge.archiveReadOnly"));
		if (selection.databaseSession?.readOnly) throw new Error(mainT("agentBridge.desktopSessionReadOnly"));
		if (this.active.has(targetId)) throw new Error(mainT("agentBridge.sessionBusy"));
		const { client } = scope;
		const { cwd, executable } = context;
		const { externalSessionId } = selection.session;
		if (client === "codex") return readCodexModels(await this.openCodexProcess(context), cwd, externalSessionId);
		if (client !== "opencode" && client !== "antigravity") throw new Error(mainT("agentBridge.modelUnsupported"));
		if (selection.databaseSession) await checkDatabaseSession(context.files, cwd, selection.databaseSession);
		if (client === "opencode" && selection.databaseSession && !selection.session.model) {
			try {
				const history = await readDatabaseHistory(context.files, cwd, selection.databaseSession);
				if (history?.model) {
					return { current: history.model, options: [{ id: history.model, label: history.model }] };
				}
			} catch {
				// Continue to ACP so a live model directory can still recover this session.
			}
		}
		try {
			const child = await context.open(buildAgentProcess({ client, cwd, executable }));
			return await readAcpModels(child, client, cwd, externalSessionId);
		} catch (error) {
			if (client !== "opencode") throw error;
			const knownModel = selection.session.model;
			if (knownModel) return { current: knownModel, options: [{ id: knownModel, label: knownModel }] };
			if (selection.databaseSession) {
				try {
					const history = await readDatabaseHistory(context.files, cwd, selection.databaseSession);
					if (history?.model) {
						return { current: history.model, options: [{ id: history.model, label: history.model }] };
					}
				} catch {
					// Preserve the original ACP failure when the historical store cannot be read.
				}
			}
			throw error;
		}
	}

	async history(scope: DesktopAgentScope, selectionId: string): Promise<AgentSessionHistory> {
		const context = await this.resolve(scope, scope.hostId === null && scope.client !== "codex");
		const { selection } = this.getSelection(selectionId, context.registration);
		if (context.key !== selection.scopeKey) throw new Error(mainT("agentBridge.projectMoved"));
		const historyOnly = selection.historyOnly || !this.clientAvailable(scope.client);
		if (historyOnly) {
			// A stale selection cannot outlive archival access or an explicit removal from saved sessions.
			const isSaved =
				selection.historyOnly &&
				(await this.savedSessions.list(scope.client, context.key)).some(
					(item) =>
						item.threadId === selection.session.externalSessionId &&
						item.source === savedSource(scope.client, selection),
				);
			if (!isSaved) throw new Error(mainT("agentBridge.archiveReadOnly"));
		}
		if (scope.client === "dsh") {
			if (
				!selection.fileSession ||
				!(await inspectFileSession(context.files, "dsh", context.cwd, selection.fileSession))
			) {
				throw new Error(mainT("agentBridge.sessionMoved"));
			}
			return historySnapshot(await readDshHistory(context.files, context.cwd, selection.fileSession), selection);
		}
		if (scope.client === "claude") {
			if (
				!selection.fileSession ||
				!(await inspectFileSession(context.files, "claude", context.cwd, selection.fileSession))
			) {
				throw new Error(mainT("agentBridge.sessionMoved"));
			}
			return historySnapshot(
				await readClaudeHistoryFromFile(context.files, context.cwd, selection.fileSession),
				selection,
			);
		}
		if (scope.client === "pi") {
			if (
				!selection.fileSession ||
				!(await inspectFileSession(context.files, "pi", context.cwd, selection.fileSession))
			) {
				throw new Error(mainT("agentBridge.sessionMoved"));
			}
			return historySnapshot(
				await readPiHistoryFromFile(context.files, context.cwd, selection.fileSession),
				selection,
			);
		}
		if (scope.client === "opencode" || scope.client === "antigravity") {
			if (selection.databaseSession) {
				const history = await readDatabaseHistory(context.files, context.cwd, selection.databaseSession);
				if (history) return historySnapshot(history, selection);
				if (selection.databaseSession.readOnly) throw new Error(mainT("agentBridge.desktopHistoryUnavailable"));
			}
			if (historyOnly) throw new Error(mainT("agentBridge.archiveReadOnly"));
			return historySnapshot(
				await readAcpHistory(
					await context.open(
						buildAgentProcess({ client: scope.client, cwd: context.cwd, executable: context.executable }),
					),
					scope.client,
					context.cwd,
					selection.session.externalSessionId,
				),
				selection,
			);
		}
		if (scope.client !== "codex") throw new Error(mainT("agentBridge.historyUnsupported"));
		return historySnapshot(
			await readCodexHistory(
				await this.openCodexProcess(context),
				context.cwd,
				selection.session.externalSessionId,
				context.local,
				createCodexRolloutReader(context.files),
			),
			selection,
		);
	}

	private select(selection: Selection) {
		const { externalSessionId, title, updatedAt, section, model, modelProvider } = selection.session;
		const targetId = selectionTargetId(selection.scopeKey, selection);
		const stateFreshness: AgentStateFreshness = selection.historyOnly
			? "deactivated_readonly"
			: selection.databaseSession
				? "cached_snapshot"
				: (selection.session.stateFreshness ?? "live_rpc");
		return {
			selectionId: this.sessions.issue(selection, 6_000),
			targetId,
			displayId: externalSessionId,
			title,
			updatedAt,
			section,
			model,
			modelProvider,
			sendable: !selection.historyOnly && !selection.databaseSession?.readOnly,
			readOnly: selection.historyOnly || selection.databaseSession?.readOnly || undefined,
			historyOnly: selection.historyOnly || undefined,
			stateFreshness,
			writerLockState: "unknown" as const,
			observedAt: selection.session.observedAt ?? Date.now(),
		};
	}

	private async registration(scope: DesktopAgentScope, allowDisabled = false) {
		if (!allowDisabled && !this.clientAvailable(scope.client)) {
			throw new Error(mainT("agentBridge.clientUnavailable", { client: scope.client }));
		}
		const [hosts, projects] = await Promise.all([this.dependencies.hosts(), this.dependencies.projects()]);
		const project = projects.find((entry) => samePath(entry.path, scope.project));
		if (!project) throw new Error(mainT("agentBridge.projectRequired"));
		const location = parseProjectLocation(project.path);
		const hostId = location.kind === "ssh" ? location.hostId : null;
		if (scope.hostId !== hostId) throw new Error(mainT("agentBridge.projectHostMismatch"));
		const host = hostId ? hosts.find((item) => item.id === hostId) : undefined;
		if (hostId && !host) throw new Error(mainT("agentBridge.hostRemoved"));
		const rawCwd = location.kind === "ssh" ? location.remotePath : location.path;
		const registration = hash([
			scope.client,
			host?.id,
			host?.target,
			host?.port,
			host?.identityFile,
			host?.authMethod,
			rawCwd,
		]);
		return { rawCwd, host, registration };
	}

	private async resolve(scope: DesktopAgentScope, allowDisabled = false): Promise<ScopeContext> {
		const { rawCwd, host, registration } = await this.registration(scope, allowDisabled);
		const execution = this.dependencies.execution(host, rawCwd);
		if (!execution.files.isAbsolute(rawCwd)) throw new Error(mainT("agentBridge.invalidProjectPath"));
		const cwd = await execution.files.realPath(rawCwd);
		return {
			...execution,
			cwd,
			local: !host,
			executable: host ? undefined : this.dependencies.executablePath?.(scope.client, host),
			registration,
			key: hash([registration, cwd]),
		};
	}

	private async codexPage(context: ScopeContext, cursor?: string) {
		return readCodexCatalog(
			await context.open(buildAgentProcess({ client: "codex", cwd: context.cwd, executable: context.executable })),
			context.cwd,
			cursor,
		);
	}

	private getSelection(id: string, registration: string) {
		const selection = this.sessions.get(id);
		if (!selection) throw new Error(mainT("agentBridge.selectionExpired"));
		if (selection.registration !== registration) throw new Error(mainT("agentBridge.sessionScopeMismatch"));
		const targetId = selectionTargetId(selection.scopeKey, selection);
		return { selection, targetId, store: new AgentTaskStore(join(this.dependencies.root, registration, targetId)) };
	}

	async assertSendReady(scope: DesktopAgentScope, selectionId: string): Promise<void> {
		const { registration } = await this.registration(scope);
		const { selection } = this.getSelection(selectionId, registration);
		if (selection.historyOnly) throw new Error(mainT("agentBridge.archiveReadOnly"));
		if (selection.databaseSession?.readOnly) throw new Error(mainT("agentBridge.desktopSessionReadOnly"));
		if (!this.dependencies.canSend()) throw new Error(mainT("agentBridge.sendDisabled"));
	}

	private async selectionForScope(scope: DesktopAgentScope, selectionId: string) {
		const { registration } = await this.registration(scope);
		const { selection } = this.getSelection(selectionId, registration);
		return { registration, selection };
	}

	async recent(scope: DesktopAgentScope): Promise<readonly DesktopAgentDelivery[]> {
		const historyOnly = scope.client !== "codex" && !this.clientAvailable(scope.client);
		const { registration, rawCwd } = await this.registration(scope, historyOnly);
		// Recent receipts must remain available while an SSH host is offline.
		const localCwd =
			historyOnly && scope.hostId === null
				? await this.dependencies.execution(undefined, rawCwd).files.realPath(rawCwd)
				: undefined;
		const path = join(this.dependencies.root, registration);
		const entries = await readdir(path, { withFileTypes: true }).catch((error: unknown) => {
			if (isMissing(error)) return [];
			throw error;
		});
		const deliveries = new Map<string, DesktopAgentDelivery>();
		for (const entry of entries) {
			if (!entry.isDirectory() || !/^[a-f0-9]{64}$/u.test(entry.name)) continue;
			const store = new AgentTaskStore(join(path, entry.name));
			const attempts = historyOnly ? store.list() : [this.latestAttempt(store)];
			for (const attempt of attempts) {
				if (
					attempt?.client !== scope.client ||
					(localCwd && attempt.cwd !== localCwd) ||
					!attempt.task.externalSessionId ||
					attempt.task.targetId !== entry.name
				)
					continue;
				deliveries.set(historyOnly ? `${entry.name}:${attempt.task.requestId}` : entry.name, snapshot(attempt));
			}
		}
		for (const [id, execution] of historyOnly ? [] : this.active) {
			if (execution.registration === registration) deliveries.set(id, execution.delivery);
		}
		return [...deliveries.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20);
	}

	private latest(store: AgentTaskStore): DesktopAgentDelivery | null {
		const attempt = this.latestAttempt(store);
		return attempt ? snapshot(attempt) : null;
	}

	async chatStatus(
		scope: DesktopAgentScope,
		selectionId: string,
		requestId?: string,
	): Promise<DesktopAgentChatStatus | null> {
		const delivery = await this.status(scope, selectionId, requestId);
		if (!delivery?.targetId) return null;
		const active = this.active.get(delivery.targetId);
		const turn =
			active?.delivery.requestId === delivery.requestId ? active.turn : this.finishedTurns.get(delivery.targetId);
		if (turn?.requestId !== delivery.requestId) return { delivery, messages: [], truncated: false };
		return { delivery, messages: turn.messages, truncated: turn.truncated };
	}

	async status(
		scope: DesktopAgentScope,
		selectionId: string,
		requestId?: string,
	): Promise<DesktopAgentDelivery | null> {
		const { registration } = await this.registration(scope);
		const { targetId, store, selection } = this.getSelection(selectionId, registration);
		const active = this.active.get(targetId)?.delivery;
		if (active && (!requestId || active.requestId === requestId)) return active;
		const attempt = requestId ? store.read(requestId, requestId) : this.latestAttempt(store);
		if (!attempt) return null;
		const receipt = scope.client === "codex" ? attempt.task.codexTurnId : attempt.task.dshMessageId;
		if (scope.hostId !== null || agentTaskStatus(attempt.task) !== "unconfirmed" || !receipt) {
			return snapshot(attempt);
		}
		const key = `${targetId}:${attempt.task.requestId}`;
		const pending = this.reconciling.get(key);
		if (pending) return pending;
		const check = this.reconcile(scope, selection, store, attempt, receipt).finally(() =>
			this.reconciling.delete(key),
		);
		this.reconciling.set(key, check);
		return check;
	}

	async checkAcpDelivery(
		scope: DesktopAgentScope,
		selectionId: string,
		requestId: string,
	): Promise<DesktopAcpDeliveryCheckResult> {
		const { registration } = await this.registration(scope);
		const { targetId, store, selection } = this.getSelection(selectionId, registration);
		if (
			(scope.client !== "opencode" && scope.client !== "antigravity") ||
			selection.historyOnly ||
			selection.databaseSession?.readOnly
		) {
			throw new Error(mainT("agentBridge.acpCheckUnavailable"));
		}
		const active = this.active.get(targetId)?.delivery;
		if (active?.requestId === requestId) return { delivery: active };
		const attempt = store.read(requestId, requestId);
		if (
			!attempt ||
			attempt.task.targetId !== targetId ||
			attempt.client !== scope.client ||
			attempt.cwd !== selection.session.cwd ||
			attempt.task.externalSessionId !== selection.session.externalSessionId
		) {
			throw new Error(mainT("agentBridge.acpDeliveryMissing"));
		}
		if (agentTaskStatus(attempt.task) !== "unconfirmed") return { delivery: snapshot(attempt) };
		const key = `${targetId}:${requestId}`;
		const pending = this.checkingAcp.get(key);
		if (pending) return pending;
		const check = this.readAcpDeliveryHistory(scope, selection)
			.then(({ check, history }) => ({ delivery: snapshot(store.recordAcpDeliveryCheck(attempt, check)), history }))
			.finally(() => this.checkingAcp.delete(key));
		this.checkingAcp.set(key, check);
		return check;
	}

	private async readAcpDeliveryHistory(
		scope: DesktopAgentScope,
		selection: Selection,
	): Promise<{ check: AcpDeliveryCheck; history?: AgentSessionHistory }> {
		// ACP v1 replay has no per-delivery identity. Only inspect a scoped local history source.
		try {
			if (scope.hostId === null && selection.databaseSession) {
				const context = await this.resolve(scope);
				if (context.key !== selection.scopeKey) throw new Error(mainT("agentBridge.projectMoved"));
				const history = await readDatabaseHistory(context.files, context.cwd, selection.databaseSession);
				if (history) {
					return {
						check: {
							checkedAt: Date.now(),
							outcome: "read",
							messageCount: history.messages.length,
							truncated: history.truncated,
						},
						history,
					};
				}
			}
			return { check: { checkedAt: Date.now(), outcome: "unavailable" } };
		} catch {
			return { check: { checkedAt: Date.now(), outcome: "failed" } };
		}
	}

	private latestAttempt(store: AgentTaskStore) {
		return store.list().sort((first, second) => second.task.createdAt - first.task.createdAt)[0];
	}

	private async reconcile(
		scope: DesktopAgentScope,
		selection: Selection,
		store: AgentTaskStore,
		attempt: AgentAttempt,
		turnId: string,
	): Promise<DesktopAgentDelivery> {
		const threadId = selection.session.externalSessionId;
		const turn = await (async () => {
			const context = await this.resolve(scope);
			if (
				context.key !== selection.scopeKey ||
				attempt.task.externalSessionId !== threadId ||
				attempt.client !== scope.client
			)
				return;
			if (scope.client === "codex") {
				return readCodexTurn(await this.openCodexProcess(context), context.cwd, threadId, turnId);
			}
			if (scope.client === "dsh") return readDshTurn(context.files, context.cwd, threadId, turnId);
		})().catch(() => undefined);
		if (!turn || turn.status === "unconfirmed") return snapshot(attempt);
		if (turn.status === "inProgress") return { ...snapshot(attempt), codexTurnInProgress: true };
		attempt.task.status = turn.status;
		attempt.task.endedAt = Date.now();
		attempt.task.updatedAt = attempt.task.endedAt;
		attempt.task.errorMessage = turn.errorMessage;
		attempt.finalText = turn.text ?? attempt.finalText;
		store.save(attempt);
		return snapshot(attempt);
	}

	async send(request: DesktopAgentSend, readOnly = false): Promise<DesktopAgentDelivery> {
		const { scope, selectionId, prompt, requestId, checkedUnconfirmedRequestId, expectedStateRevision } = request;
		if (readOnly && scope.client !== "codex") throw new Error(mainT("projectCollaborationExternalReadOnly"));
		const { registration, host } = await this.registration(scope);
		const { selection, targetId, store } = this.getSelection(selectionId, registration);
		if (request.targetId && request.targetId !== targetId) throw new Error(mainT("agentBridge.staleState"));
		if (selection.historyOnly) throw new Error(mainT("agentBridge.archiveReadOnly"));
		if (selection.databaseSession?.readOnly) throw new Error(mainT("agentBridge.desktopSessionReadOnly"));
		if (
			(request.model || request.reasoningEffort) &&
			scope.client !== "codex" &&
			scope.client !== "opencode" &&
			scope.client !== "antigravity"
		) {
			throw new Error(mainT("agentBridge.modelUnsupported"));
		}
		const running = this.active.get(targetId)?.delivery;
		const earlier = running?.requestId === requestId ? running : this.readDelivery(store, requestId);
		if (earlier) {
			if (earlier.prompt !== prompt) throw new Error(mainT("agentBridge.requestInputMismatch"));
			return earlier;
		}
		if (!this.dependencies.canSend()) throw new Error(mainT("agentBridge.sendDisabled"));
		if (running) throw new Error(mainT("agentBridge.sessionBusy"));
		if (this.active.size >= MAX_ACTIVE) throw new Error(mainT("agentBridge.capacity"));
		const latest = this.latest(store);
		const currentStateRevision = latest?.stateRevision ?? hash([targetId, 0, "idle", 0]);
		if (expectedStateRevision && expectedStateRevision !== currentStateRevision) {
			throw new Error(mainT("agentBridge.staleState"));
		}
		if (latest?.status === "unconfirmed" && checkedUnconfirmedRequestId !== latest.requestId) {
			throw new Error(mainT("agentBridge.checkOriginal"));
		}
		const { client } = scope;
		const cwd = selection.session.cwd;
		let resolved: Promise<ScopeContext> | undefined;
		const contextForSend = () => {
			resolved ??= this.resolve(scope).then((context) => {
				if (context.key !== selection.scopeKey) throw new Error(mainT("agentBridge.projectMoved"));
				return context;
			});
			return resolved;
		};
		const externalSessionId = selection.session.externalSessionId;
		const approvalMode = this.dependencies.approvalMode?.() ?? "review";
		const presentApproval = readOnly
			? undefined
			: approvalMode === "deny"
				? undefined
				: this.dependencies.approvals?.forDelivery(
						{
							scope,
							requestId,
							hostLabel: host?.label,
							sessionTitle: selection.session.title || externalSessionId,
						},
						() => this.clientAvailable(client),
					);
		const execution = {
			settled: Promise.resolve() as Promise<unknown>,
			turn: new ChatTurnBuffer(requestId),
			controller: new AbortController(),
			registration,
			delivery: {
				requestId,
				targetId,
				sessionId: externalSessionId,
				prompt,
				status: "starting",
				ackStage: "persisted_local",
				stateFreshness: "live_rpc",
				replayState: "idle",
				writerLockState: host ? "busy_remote" : "busy_local",
				stateRevision: currentStateRevision,
				observedAt: Date.now(),
				updatedAt: Date.now(),
			} as DesktopAgentDelivery,
		};
		const runningTask = executeAgentTask(store, {
			client,
			cwd,
			acpModel: client === "opencode" || client === "antigravity" ? request.model : undefined,
			codexModel: client === "codex" ? request.model : undefined,
			reasoningEffort: request.reasoningEffort,
			dshProvider: client === "dsh" ? selection.session.modelProvider : undefined,
			dshModel: client === "dsh" ? selection.session.model : undefined,
			requestId,
			taskId: requestId,
			prompt,
			timeoutMs: 600_000,
			signal: execution.controller.signal,
			requestApproval:
				presentApproval &&
				(async (details, signal) => {
					if (approvalMode === "review" && details.reviewable === true) return true;
					const checkRegistration = () =>
						this.registration(scope).then(
							(current) => current.registration === registration,
							() => false,
						);
					if (!(await checkRegistration())) return false;
					return (await presentApproval(details, signal)) && !signal.aborted && (await checkRegistration());
				}),
			existing: {
				targetId,
				externalSessionId,
				localManagedCodex: client === "codex" && scope.hostId === null,
				captureDshReceipt: client === "dsh" && scope.hostId === null,
				checkCwd: async (reported) => {
					const context = await contextForSend();
					if (
						!context.files.isAbsolute(reported) ||
						!context.files.samePath(await context.files.realPath(reported), cwd)
					) {
						throw new Error(mainT("agentBridge.clientCwdMismatch"));
					}
				},
				checkPiSessionFile:
					client === "pi"
						? async (reported) => {
								const context = await contextForSend();
								if (
									!selection.fileSession ||
									!context.files.isAbsolute(reported) ||
									!context.files.samePath(
										await context.files.realPath(reported),
										selection.fileSession.file,
									) ||
									!(await inspectFileSession(context.files, "pi", cwd, selection.fileSession))
								) {
									throw new Error(mainT("agentBridge.piFileMismatch"));
								}
							}
						: undefined,
				openProcess: async () => {
					const context = await contextForSend();
					if (selection.databaseSession) await checkDatabaseSession(context.files, cwd, selection.databaseSession);
					if (
						(client === "pi" || client === "dsh" || client === "claude") &&
						(!selection.fileSession ||
							!(await inspectFileSession(context.files, client, cwd, selection.fileSession)))
					) {
						throw new Error(mainT("agentBridge.sessionMoved"));
					}
					return context.open(
						buildAgentProcess({
							client,
							cwd,
							executable: context.executable,
							resumeExternalSessionId: externalSessionId,
							piExistingSessionPath: selection.fileSession?.file,
						}),
					);
				},
			},
			emit: (frame, attempt) => {
				execution.turn.append(frame);
				const { event } = frame;
				const tool = event.type === "tool_started" ? event.toolName : execution.delivery.toolName;
				execution.delivery = snapshot(attempt, true, tool);
			},
		});
		this.active.set(targetId, execution);
		execution.settled = runningTask
			.catch(() => {
				// A claimed record without a terminal write is recovered as unconfirmed by status().
			})
			.finally(() => {
				this.active.delete(targetId);
				this.finishedTurns.delete(targetId);
				this.finishedTurns.set(targetId, execution.turn);
				if (this.finishedTurns.size > 12) {
					const oldest = this.finishedTurns.keys().next().value;
					if (oldest) this.finishedTurns.delete(oldest);
				}
			});
		return execution.delivery;
	}

	/** Host-only collaboration execution, sharing the normal send gate and durable receipts. */
	async runCollaboration(
		request: DesktopAgentSend,
		access: "read" | "write",
		signal: AbortSignal,
	): Promise<DesktopAgentDelivery> {
		signal.throwIfAborted();
		const initial = await this.send(request, access === "read");
		const execution = initial.targetId ? this.active.get(initial.targetId) : undefined;
		if (!execution || execution.delivery.requestId !== request.requestId) return initial;
		const abort = () => execution.controller.abort(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		try {
			if (signal.aborted) abort();
			await execution.settled;
			return (await this.status(request.scope, request.selectionId, request.requestId)) ?? execution.delivery;
		} finally {
			signal.removeEventListener("abort", abort);
		}
	}

	private readDelivery(store: AgentTaskStore, requestId: string): DesktopAgentDelivery | undefined {
		const attempt = store.read(requestId, requestId);
		return attempt ? snapshot(attempt) : undefined;
	}

	stop(): void {
		this.dependencies.approvals?.cancelAll();
		for (const execution of this.active.values()) execution.controller.abort();
	}
}
