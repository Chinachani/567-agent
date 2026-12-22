import { stat } from "node:fs/promises";
import { extname, isAbsolute, resolve } from "node:path";
import type { AgentTeamDocument } from "@567agent/agent-team";
import { collectTextSources, type TextSource } from "@567agent/ai/protocol";
import { getModelReasoningPreset } from "@567agent/ai/reasoning-presets";
import type { CodingAgentPinnedModelContextBinder } from "@567agent/coding-agent/runtime";
import {
	CODING_AGENT_NEXT_PROMPT_SUGGESTIONS,
	CODING_AGENT_SESSION_TITLE_GENERATE,
} from "@567agent/coding-agent/session-extensions";
import type { RemoteSessionContext } from "@567agent/remote-control";
import {
	isSessionError,
	type PromptRequest,
	RUNTIME_ERROR_CODES,
	type RuntimeContextCompactionResult,
	type RuntimeFailure,
	type RuntimeHost,
	type RuntimeTurnPromptOutcome,
	runtimeFailureFromAIErrorDetails,
	type SessionEvent,
} from "@567agent/runtime-core";
import {
	isUnavailableModel,
	resolveProjectExecutionMode,
	sanitizeRuntimeErrorMessage,
} from "@567agent/runtime-desktop";
import { isSshProjectUri, normalizeProjectCwd } from "@567agent/ssh-transport";
import { resolveModelContext } from "../../shared/model-context.js";
import { type Api567RouteId, getBuiltinApi567Route } from "../../shared/service-routes.js";
import { type DesktopSessionHistoryInfo, UNAVAILABLE_RUNTIME_SESSION_ACCESS } from "../../shared/session-access.js";
import { getApi567RouteStore } from "../567api/service-route-store.js";
import { agentTeamStore } from "../agent-teams/agent-team-store.js";
import { ensureLegacyAgentTeamOwnershipCatalog } from "../agent-teams/team-ownership-backfill.js";
import { monitorRuntimeSession } from "../app-monitor/app-monitor-service.js";
import { readScreenControlConfigSync } from "../config/desktop-config-store.js";
import { allowProjectRoot, readDesktopConfig } from "../ipc/fs.js";
import { getAppLogger } from "../logger.js";
import { type ModelsConfig, readModelsConfigSync } from "../models/model-settings-service.js";
import { getProjectCollaborationService, type ProjectCollaborationService } from "../project-collaboration/service.js";
import { createProjectCollaborationTools } from "../project-collaboration/tools.js";
import { ensureMobileImportProject } from "../projects/mobile-import-project.js";
import { getSharedRuntime } from "../runtime.js";
import { assertSandboxAvailableForMode } from "../sandbox/capability.js";
import { notifyAutomationSessionsDeleted } from "../scheduler/session-deletion.js";
import { disposeScreenSession, runLocalScreenTurn } from "../screen-control/screen-turn.js";
import { emitConversationListChanged } from "./conversation-list-events.js";
import {
	assertConversationModelAllowed,
	conversationModelGroup,
	unavailableConversationModel,
} from "./conversation-model.js";
import {
	type ConversationOwnershipCatalogPort,
	conversationOwnershipCatalog,
} from "./conversation-ownership-catalog.js";
import { importMobileSessionArchive, type MobileArchiveImportResult } from "./import-mobile-session-archive.js";
import {
	assertManagedWorktreeAvailable,
	resolveManagedWorktreePlacement,
	runManagedWorktreeOperation,
} from "./managed-worktree-placement.js";
import {
	type DesktopCodingAgentSessionConfig,
	type DesktopConversationSource,
	type DesktopSessionKind,
	resolveDesktopSessionConfig,
} from "./resolve-session-config.js";
import { readSessionAgentBinding, recordSessionAgentBinding } from "./session-agent-binding-store.js";
import { recordSessionAgentMode } from "./session-agent-mode-store.js";
import { type ResolvedSessionAgentProfile, resolveSessionAgentProfile } from "./session-agent-profile.js";
import { SessionContextWorkspace } from "./session-context-workspace.js";
import { DesktopSessionCreationTrace } from "./session-creation-trace.js";
import { getDesktopSessionDraftStore } from "./session-draft-store.js";
import type { SessionMigrationArchive } from "./session-migration-backup.js";
import {
	isConversationCwd,
	readDesktopSessionHeader,
	readSessionCwdFromHeader,
	resolveSessionListCwd,
	samePath,
} from "./session-paths.js";
import { SessionWorkbench } from "./session-workbench.js";
import {
	bindTurnFileCheckpoints,
	TurnFileCheckpoints,
	turnFileCheckpointPath,
	unbindTurnFileCheckpoints,
} from "./turn-file-checkpoints.js";

const log = getAppLogger("conversation-service");

export type DesktopConversationErrorCode =
	| "INVALID_SESSION_PATH"
	| "SESSION_NOT_FOUND"
	| "SESSION_BUSY"
	| "SESSION_LOCKED"
	| "SESSION_READ_ONLY"
	| "TURN_TIMEOUT"
	| "TURN_ABORTED"
	| "TURN_FAILED"
	/** 新建会话时指定的 Agent 已不存在（列表过期或并发删除）；恢复既有会话不会报这个，见 createSession。 */
	| "AGENT_PROFILE_UNAVAILABLE";

export class DesktopConversationError extends Error {
	constructor(
		readonly code: DesktopConversationErrorCode,
		message: string,
		readonly details?: Record<string, unknown>,
	) {
		super(message);
		this.name = "DesktopConversationError";
	}
}

export interface DesktopConversationSession {
	sessionId: string;
	sessionPath: string;
	cwd: string;
	listCwd: string;
	source: DesktopConversationSource;
	/** 生效的 Agent 绑定；渲染层据此展示回合头像与昵称。降级或未绑定时缺省。 */
	agentProfileId?: string;
}

export interface DesktopConversationRemoteModel {
	readonly id: string;
	readonly modelId: string;
	readonly name: string;
	readonly providerName: string;
	readonly groupName: string;
	readonly reasoning: boolean;
	readonly tools?: boolean;
	readonly input: readonly string[];
	readonly contextWindow: number | null;
	readonly contextWindowSource: ReturnType<typeof resolveModelContext>["source"];
	readonly maxTokens?: number;
	readonly reasoningLevels?: readonly string[];
	readonly defaultReasoningLevel?: string;
}

export interface DesktopConversationRemoteModelCatalog {
	readonly serviceRoute?: Api567RouteId;
	readonly currentModelId: string | null;
	readonly currentModelUnavailable: boolean;
	readonly currentReasoningLevel: string | null;
	readonly supportsReasoningSelection: true;
	readonly lastUserMessageId: string | null;
	readonly models: readonly DesktopConversationRemoteModel[];
}

export interface DesktopConversationRemoteHistoryMessage {
	readonly sources?: readonly TextSource[];
	readonly id: string;
	readonly role: "user" | "assistant";
	readonly text: string;
	readonly timestamp: number;
	readonly failed?: boolean;
	readonly truncated?: boolean;
	readonly thinking?: string;
	readonly tools?: readonly { phase: string; toolCallId: string; toolName: string; args?: string; result?: string }[];
}

export interface DesktopConversationTurnResult {
	sessionId: string;
	sessionPath: string;
	cwd: string;
	status: "completed";
	stopReason: string;
	assistantText: string;
	messageCount: number;
}

export interface RunDesktopConversationTurnOptions {
	session: DesktopConversationSession;
	prompt: PromptRequest;
	/** null disables the wall-clock timeout for explicitly user-controlled remote turns. */
	timeoutMs: number | null;
	signal?: AbortSignal;
	/** Host-owned admission, never supplied by a remote client. */
	collaborationTaskId?: string;
}

export interface DesktopConversationCreateTraceContext {
	readonly interactionId?: string;
}

function hasRuntimeErrorCode(error: unknown, code: string): boolean {
	return isSessionError(error) && error.code === code;
}

function findLastAssistantMessage(
	runtime: RuntimeHost,
	sessionId: string,
	fromIndex: number,
): {
	text: string;
	stopReason: string;
	errorMessage?: string;
	failure?: RuntimeFailure;
} | null {
	const messages = runtime.getMessages(sessionId);
	for (let index = messages.length - 1; index >= fromIndex; index -= 1) {
		const message = messages[index];
		if (message?.role !== "assistant") continue;
		const text = message.content
			.filter((item) => item.type === "text")
			.map((item) => item.text)
			.join("\n");
		return {
			text,
			stopReason: message.stopReason,
			errorMessage: message.errorMessage,
			...(message.failure ? { failure: runtimeFailureFromAIErrorDetails(message.failure) } : {}),
		};
	}
	return null;
}

export class DesktopConversationService {
	private readonly workbenches = new Map<string, SessionWorkbench>();
	private readonly turnFiles = new Map<string, TurnFileCheckpoints>();
	private readonly managedSessionPlacements = new Map<string, { cwd: string; root: string; projectCwd: string }>();
	private readonly contextWorkspaces = new Map<string, SessionContextWorkspace>();
	private readonly remoteModelSelections = new Map<string, Promise<void>>();
	private readonly autoTitleScheduledSessions = new Set<string>();
	private readonly sessionOpened = new Set<(session: DesktopConversationSession) => void>();
	onSessionOpened(listener: (session: DesktopConversationSession) => void): () => void {
		this.sessionOpened.add(listener);
		return () => this.sessionOpened.delete(listener);
	}

	constructor(
		private readonly runtime: RuntimeHost,
		private readonly ownershipCatalog?: Pick<ConversationOwnershipCatalogPort, "filterUserSessions"> &
			Partial<Pick<ConversationOwnershipCatalogPort, "getOwner">>,
		private readonly ensureOwnershipReady?: () => Promise<void>,
		/** Agent 目录读取口，仅为单测可注入而外露；缺省走主进程共享的 agentTeamStore。 */
		private readonly readAgentTeamDocument: () => Promise<AgentTeamDocument> = () => agentTeamStore.read(),
		private readonly readContextLimits?: (
			config: ModelsConfig,
		) => ReadonlyMap<string, ReturnType<typeof resolveModelContext>>,
		private readonly collaboration?: ProjectCollaborationService,
	) {}

	async importSessionMigrationArchive(
		archive: SessionMigrationArchive,
		cwd: string,
	): Promise<MobileArchiveImportResult> {
		const importableSessions = archive.sessions.some((session) => session.origin !== "Desktop");
		const targetCwd = importableSessions ? (await ensureMobileImportProject()).path : cwd;
		const imported = await importMobileSessionArchive(archive, {
			runtime: this.runtime,
			conversationService: this,
			cwd: targetCwd,
		});
		if (importableSessions) {
			for (const sessionPath of imported.sessionPaths) {
				emitConversationListChanged({ cwd: targetCwd, sessionPath });
			}
		}
		return imported;
	}

	/**
	 * 解析本次会话生效的 Agent 绑定。
	 * - 新建：取渲染层传入的 agentProfileId；Agent 已被删则报错要求重选。
	 * - 恢复：取会话目录旁挂的记录；Agent 已被删则**降级为普通对话**而不是报错，
	 *   否则绑定过已删 Agent 的历史会话将永远打不开，用户连记录都读不到。
	 */
	private async resolveBoundAgentProfile(
		config: DesktopCodingAgentSessionConfig | undefined,
	): Promise<ResolvedSessionAgentProfile | undefined> {
		const isResume = Boolean(config?.sessionPath);
		const agentProfileId =
			config?.agentProfileId ??
			(config?.sessionPath ? await readSessionAgentBinding(config.sessionPath) : undefined);
		if (!agentProfileId) return undefined;
		const resolved = await resolveSessionAgentProfile({
			agentProfileId,
			readDocument: this.readAgentTeamDocument,
		});
		if (resolved) return resolved;
		if (!isResume) {
			throw new DesktopConversationError("AGENT_PROFILE_UNAVAILABLE", "The selected Agent is no longer available.", {
				agentProfileId,
			});
		}
		log.warn("bound agent profile is gone; falling back to a plain conversation", {
			agentProfileId,
			sessionPath: config?.sessionPath,
		});
		return undefined;
	}

	subscribe(sessionId: string, handler: (event: SessionEvent) => void): () => void {
		return this.runtime.subscribe(sessionId, handler);
	}

	async createSession(
		config: DesktopCodingAgentSessionConfig | undefined,
		kind: DesktopSessionKind,
		source: DesktopConversationSource,
		traceContext?: DesktopConversationCreateTraceContext,
	): Promise<DesktopConversationSession> {
		return this.createConversation(config, kind, source, traceContext);
	}
	createManagedWorktreeSession(cwd: string, projectCwd: string): Promise<DesktopConversationSession> {
		return this.createConversation({ cwd }, "other", "interactive", undefined, projectCwd);
	}
	private async createConversation(
		config: DesktopCodingAgentSessionConfig | undefined,
		kind: DesktopSessionKind,
		source: DesktopConversationSource,
		traceContext?: DesktopConversationCreateTraceContext,
		projectHint?: string,
	): Promise<DesktopConversationSession> {
		const existingCwd = config?.sessionPath ? await readSessionCwdFromHeader(config.sessionPath) : undefined;
		const cwd = existingCwd ?? config?.cwd;
		const placement = await resolveManagedWorktreePlacement(cwd, config?.sessionPath, projectHint);
		const trace = new DesktopSessionCreationTrace(log, traceContext?.interactionId);
		if (placement && cwd) {
			return runManagedWorktreeOperation(placement.root, async () => {
				await assertManagedWorktreeAvailable(cwd, placement.root, placement.projectCwd);
				return this.createResolvedSession(
					{ ...config, cwd, sessionDir: placement.sessionDir },
					kind,
					source,
					trace,
					existingCwd,
					placement,
				);
			});
		}
		return this.createResolvedSession(config, kind, source, trace, existingCwd);
	}
	private async createResolvedSession(
		config: DesktopCodingAgentSessionConfig | undefined,
		kind: DesktopSessionKind,
		source: DesktopConversationSource,
		trace: DesktopSessionCreationTrace,
		existingCwd: string | undefined,
		placement?: { root: string; projectCwd: string },
	): Promise<DesktopConversationSession> {
		try {
			if (config?.sessionPath && isAbsolute(config.sessionPath)) {
				const absolutePath = resolve(config.sessionPath);
				await this.ensureOwnershipReady?.();
				const owner = await this.ownershipCatalog?.getOwner?.(absolutePath);
				if (owner) {
					throw new DesktopConversationError("INVALID_SESSION_PATH", "Session is managed by Agent Team.", {
						sessionPath: absolutePath,
						teamId: owner.teamId,
						teamSessionId: owner.teamSessionId,
					});
				}
			}
			// 远程项目没有沙箱可言，先把模式定下来：否则默认开着沙箱的用户会在这里被
			// 「本机沙箱不可用」挡住，或者带着一套不存在的沙箱工具集进入会话。
			const executionMode = resolveProjectExecutionMode(config?.cwd, config?.executionMode);
			if (config && executionMode !== config.executionMode) config = { ...config, executionMode };
			await trace.measure("sandbox-check", () =>
				assertSandboxAvailableForMode(config?.executionMode, async () => {
					const desktopConfig = await readDesktopConfig();
					return desktopConfig.defaultExecutionMode;
				}),
			);
			// 绑定的 Agent：新建取渲染层传入的身份，恢复取会话目录旁挂的记录。
			// 能力白名单在这里由主进程查表折算，渲染层始终只经手身份。
			const agentProfile = await trace.measure("resolve-agent-profile", () => this.resolveBoundAgentProfile(config));
			let workspace: SessionContextWorkspace | undefined;
			if (config?.sessionPath) {
				workspace = new SessionContextWorkspace(config.sessionPath);
				await workspace.load();
			}
			let runtimeReady = false;
			const collaborationCwd = placement?.projectCwd ?? config?.cwd;
			const collaboration = (await this.collaboration?.isProject(collaborationCwd)) ? this.collaboration : undefined;
			const baseContext: CodingAgentPinnedModelContextBinder =
				config?.bindPinnedModelContext ??
				((context) => {
					context.signal.throwIfAborted();
					// Initialization previews build the system prompt before the Host registers
					// the Session. They make no model call; context projections bind after create.
					if (!runtimeReady && context.reason === "preview") return undefined;
					return workspace?.bind(this.runtime.readSessionDocument(context.sessionId));
				});
			const bindPinnedModelContext: CodingAgentPinnedModelContextBinder = async (context) => {
				const base = await baseContext(context);
				if (!collaboration || !runtimeReady || !collaborationCwd) return base;
				return collaboration.bindContext(collaborationCwd, context.sessionId, base);
			};
			if (collaboration && collaborationCwd) await collaboration.prepareProject(collaborationCwd);
			const sessionRuntimeTools = [
				...(config?.sessionRuntimeTools ?? []),
				...(collaboration ? createProjectCollaborationTools(collaboration) : []),
			];
			const resolvedConfig = await trace.measure("resolve-config", () =>
				resolveDesktopSessionConfig(
					agentProfile
						? {
								...config,
								bindPinnedModelContext,
								sessionRuntimeTools,
								agentConfiguration: agentProfile.agentConfiguration,
								systemPromptVolatileAddon: agentProfile.systemPromptVolatileAddon,
							}
						: { ...config, bindPinnedModelContext, sessionRuntimeTools },
					kind,
					source,
					{ cwd: existingCwd, allowScreenTools: true },
				),
			);
			const result = await trace.measure("runtime-create", () => this.runtime.createSession(resolvedConfig.config));
			runtimeReady = true;
			const sessionPath = this.runtime.getSessionPath(result.sessionId);
			if (!sessionPath) {
				throw new DesktopConversationError("TURN_FAILED", "Runtime did not expose the created session path.");
			}
			workspace =
				this.contextWorkspaces.get(result.sessionId) ?? workspace ?? new SessionContextWorkspace(sessionPath);
			if (!this.workbenches.has(result.sessionId)) {
				const busy = () =>
					this.runtime.getState(result.sessionId).isStreaming ||
					this.runtime.readSessionContextCompactionState(result.sessionId).isCompacting;
				this.workbenches.set(
					result.sessionId,
					new SessionWorkbench(
						sessionPath,
						resolvedConfig.cwd,
						() => this.runtime.getFullHistory(result.sessionId),
						busy,
					),
				);
				const files = new TurnFileCheckpoints(turnFileCheckpointPath(result.sessionId), resolvedConfig.cwd, busy);
				this.turnFiles.set(result.sessionId, files);
				bindTurnFileCheckpoints(result.sessionId, files);
			}
			if (!config?.bindPinnedModelContext) this.contextWorkspaces.set(result.sessionId, workspace);
			// 工作模式在这里固化：新会话写入当前默认值，历史会话补写回落值。
			// 已有记录不覆盖，所以之后改默认值不会改写任何已存在会话。
			await trace.measure("record-agent-mode", () => recordSessionAgentMode(sessionPath, resolvedConfig.agentMode));
			// Agent 归属同样只固化一次：会话属于哪个 Agent 是会话身份，中途不可改。
			if (agentProfile) {
				await trace.measure("record-agent-binding", () =>
					recordSessionAgentBinding(sessionPath, agentProfile.agentProfileId),
				);
			}
			monitorRuntimeSession(this.runtime, result.sessionId, source === "automation" ? "automation" : "interactive");
			log.info("session created", {
				sessionId: result.sessionId,
				sessionPath,
				cwd: resolvedConfig.cwd,
				kind,
				source,
				scenario: resolvedConfig.scenario,
				includeAgentSkills: resolvedConfig.includeAgentSkills,
			});
			const session = {
				sessionId: result.sessionId,
				sessionPath,
				cwd: resolvedConfig.cwd,
				listCwd: placement?.projectCwd ?? resolveSessionListCwd(config?.cwd ?? resolvedConfig.cwd),
				source,
				...(agentProfile ? { agentProfileId: agentProfile.agentProfileId } : {}),
			};
			if (placement) this.managedSessionPlacements.set(session.sessionId, { cwd: session.cwd, ...placement });
			await collaboration?.registerSession(session);
			if (source === "interactive")
				for (const listener of this.sessionOpened) {
					try {
						listener(session);
					} catch (error) {
						log.warn("session open observer failed", error);
					}
				}
			trace.complete({ sessionId: result.sessionId, kind, source });
			return session;
		} catch (error) {
			trace.fail({ kind, source });
			if (error instanceof DesktopConversationError) throw error;
			if (hasRuntimeErrorCode(error, RUNTIME_ERROR_CODES.SESSION_LOCKED)) {
				throw new DesktopConversationError("SESSION_LOCKED", "Session is locked by another process.");
			}
			if (hasRuntimeErrorCode(error, RUNTIME_ERROR_CODES.SESSION_BUSY)) {
				throw new DesktopConversationError("SESSION_BUSY", "Session is already processing another turn.");
			}
			throw error;
		}
	}

	/**
	 * 打开（或复用）一个已有会话。`executionMode` 传 `undefined` 表示"不要改动"：
	 * 会话已在运行时活着就沿用它现在的模式，否则按默认模式打开——手机端镜像
	 * 桌面会话时必须走这条路，否则会把电脑上正跑着的完全访问会话悄悄切成沙箱。
	 */
	async openSession(
		sessionPath: string,
		executionMode: "sandbox" | "full-access" | undefined,
		source: DesktopConversationSource,
	): Promise<DesktopConversationSession> {
		if (!isAbsolute(sessionPath) || extname(sessionPath).toLowerCase() !== ".jsonl") {
			throw new DesktopConversationError("INVALID_SESSION_PATH", "sessionPath must be an absolute .jsonl path.");
		}
		const absolutePath = resolve(sessionPath);
		await this.ensureOwnershipReady?.();
		const owner = await this.ownershipCatalog?.getOwner?.(absolutePath);
		if (owner) {
			throw new DesktopConversationError("INVALID_SESSION_PATH", "Session is managed by Agent Team.", {
				sessionPath: absolutePath,
				teamId: owner.teamId,
				teamSessionId: owner.teamSessionId,
			});
		}
		try {
			const file = await stat(absolutePath);
			if (!file.isFile()) {
				throw new DesktopConversationError("SESSION_NOT_FOUND", "Session path is not a file.", {
					sessionPath: absolutePath,
				});
			}
		} catch (error) {
			if (error instanceof DesktopConversationError) throw error;
			throw new DesktopConversationError("SESSION_NOT_FOUND", "Session file does not exist.", {
				sessionPath: absolutePath,
			});
		}
		const access = await this.resolveSessionAccess(absolutePath);
		if (!access) {
			throw new DesktopConversationError("INVALID_SESSION_PATH", "Session path is not owned by this runtime.", {
				sessionPath: absolutePath,
			});
		}
		if (!access.resume) {
			throw new DesktopConversationError("SESSION_READ_ONLY", "Session only supports read-only history access.", {
				sessionPath: absolutePath,
			});
		}
		const header = await readDesktopSessionHeader(absolutePath);
		if (!header) {
			throw new DesktopConversationError(
				"INVALID_SESSION_PATH",
				"Session file has no valid 567 Agent session header.",
				{
					sessionPath: absolutePath,
				},
			);
		}
		return this.createSession(
			{
				cwd: header.cwd,
				sessionPath: absolutePath,
				executionMode,
			},
			isConversationCwd(header.cwd) ? "conversation" : "other",
			source,
		);
	}

	private workbench(sessionId: string): SessionWorkbench {
		this.runtime.getState(sessionId);
		const workbench = this.workbenches.get(sessionId);
		if (!workbench) throw new Error("Workbench is unavailable for this session");
		return workbench;
	}
	readSessionWorkbench(sessionId: string) {
		return this.workbench(sessionId).read();
	}
	readSessionWorkbenchDetail(sessionId: string, kind: string, id: string) {
		return this.workbench(sessionId).detail(kind, id);
	}
	readSessionAttachmentChunk(sessionId: string, id: string, offset: number, length: number) {
		return this.workbench(sessionId).chunk(id, offset, length);
	}
	reviewSessionChange(sessionId: string, id: string, action: string, revision: string) {
		return this.withManagedSessionOperation(sessionId, () => this.workbench(sessionId).review(id, action, revision));
	}
	private sessionTurnFiles(sessionId: string): TurnFileCheckpoints {
		this.runtime.getState(sessionId);
		const files = this.turnFiles.get(sessionId);
		if (!files) throw new Error("Turn file checkpoints are unavailable for this session");
		return files;
	}
	listSessionTurnFiles(sessionId: string) {
		return this.sessionTurnFiles(sessionId).list();
	}
	previewSessionTurnFiles(sessionId: string, turnId: string) {
		return this.sessionTurnFiles(sessionId).preview(turnId);
	}
	restoreSessionTurnFiles(sessionId: string, previewId: string) {
		return this.withManagedSessionOperation(sessionId, () => this.sessionTurnFiles(sessionId).restore(previewId));
	}
	isRestoringSessionTurnFiles(sessionId: string): boolean {
		return this.turnFiles.get(sessionId)?.isRestoring ?? false;
	}
	releaseSessionWorkbench(sessionId: string): void {
		disposeScreenSession(sessionId);
		unbindTurnFileCheckpoints(sessionId);
		this.turnFiles.delete(sessionId);
		this.workbenches.delete(sessionId);
		this.managedSessionPlacements.delete(sessionId);
	}
	withManagedSessionOperation<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
		const placement = this.managedSessionPlacements.get(sessionId);
		if (!placement) return run();
		return runManagedWorktreeOperation(placement.root, async () => {
			await assertManagedWorktreeAvailable(placement.cwd, placement.root, placement.projectCwd);
			return run();
		});
	}

	async restoreImportedContext(
		sessionId: string,
		context: {
			pinnedText?: string;
			summary?: string;
			previousSummary?: string;
			excludedTurnIds?: readonly string[];
			autoCompactionEnabled?: boolean;
		},
		summarizedTurnIds: readonly string[],
	) {
		const workspace = this.contextWorkspaces.get(sessionId);
		if (!workspace || this.readContextWorkspace(sessionId).busy) throw new Error("Imported context is unavailable");
		await workspace.restoreImported(context, summarizedTurnIds);
		if (context.autoCompactionEnabled !== undefined)
			this.runtime.setSessionAutoCompactionEnabled(sessionId, context.autoCompactionEnabled);
	}

	readContextWorkspace(sessionId: string) {
		const workspace = this.contextWorkspaces.get(sessionId);
		if (!workspace) throw new Error("Context selection is unavailable for this session");
		const state = this.runtime.getState(sessionId);
		return workspace.read(
			this.runtime.readSessionDocument(sessionId),
			state.isStreaming || this.runtime.readSessionContextCompactionState(sessionId).isCompacting,
		);
	}

	async updateContextSelection(sessionId: string, input: unknown) {
		const workspace = this.contextWorkspaces.get(sessionId);
		if (!workspace || this.readContextWorkspace(sessionId).busy)
			throw new Error("Wait for the current reply or compression before changing context");
		await workspace.update(this.runtime.readSessionDocument(sessionId), input);
		return this.readContextWorkspace(sessionId);
	}

	readRemoteContext(sessionId: string): RemoteSessionContext {
		const state = this.runtime.getState(sessionId);
		const limits = this.readContextLimits?.(readModelsConfigSync());
		const model = limits ? this.runtime.readSessionCurrentModel(sessionId) : undefined;
		const capacity = model ? limits?.get(`${model.provider}/${model.id}`) : undefined;
		const compaction = this.runtime.readSessionContextCompactionState(sessionId);
		const usage = this.runtime.readSessionContextUsage(sessionId);
		return {
			...(this.contextWorkspaces.has(sessionId) ? { workspace: this.readContextWorkspace(sessionId) } : {}),
			tokens: state.contextTokens ?? usage?.tokens ?? null,
			contextWindow: limits ? (capacity?.capacity ?? null) : state.contextWindow > 0 ? state.contextWindow : null,
			...(limits ? { contextWindowSource: capacity?.source ?? "unknown" } : {}),
			estimated: state.contextTokens == null,
			messageCount: state.messageCount,
			autoCompactionEnabled: compaction.autoCompactionEnabled,
			busy: state.isStreaming || compaction.isCompacting,
		};
	}

	setRemoteAutoCompaction(sessionId: string, enabled: boolean): void {
		if (this.readRemoteContext(sessionId).busy) {
			throw new DesktopConversationError("SESSION_BUSY", "请等待当前回复或压缩完成后再修改上下文设置");
		}
		this.runtime.setSessionAutoCompactionEnabled(sessionId, enabled);
	}

	readRemoteModelCatalog(sessionId: string): DesktopConversationRemoteModelCatalog {
		const config = readModelsConfigSync();
		const limits = this.readContextLimits?.(config);
		const current = this.runtime.readSessionCurrentModel(sessionId);
		const lastUserMessageId = [...this.runtime.getFullHistory(sessionId)]
			.reverse()
			.find((entry) => entry.type === "message" && entry.message.role === "user");
		let currentKey =
			current && !isUnavailableModel(current) && conversationModelGroup(current, config.providers[current.provider])
				? `${current.provider}/${current.id}`
				: null;
		const models: DesktopConversationRemoteModel[] = [];
		for (const model of this.runtime.readSessionAvailableModels(sessionId)) {
			const groupName = conversationModelGroup(model, config.providers[model.provider]);
			const id = `${model.provider}/${model.id}`;
			if (!groupName) {
				if (id === currentKey) currentKey = null;
				continue;
			}
			const limit = limits?.get(id);
			const preset = getModelReasoningPreset(model);
			models.push({
				id,
				modelId: model.id,
				name: model.name,
				providerName: model.provider,
				groupName,
				reasoning: model.reasoning,
				input: model.input,
				...(typeof model.capabilities?.tools === "boolean" ? { tools: model.capabilities.tools } : {}),
				contextWindow: limits ? (limit?.capacity ?? null) : model.contextWindow,
				contextWindowSource: limit?.source ?? "unknown",
				...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
				...(preset ? { reasoningLevels: preset.levels, defaultReasoningLevel: preset.default } : {}),
			});
		}
		return {
			...((current?.provider === "567api" || current?.provider.startsWith("567api_")) &&
			getBuiltinApi567Route(current?.baseUrl, getApi567RouteStore().trustedOrigins)
				? { serviceRoute: getApi567RouteStore().route }
				: {}),
			currentModelId: currentKey,
			currentModelUnavailable: Boolean(current && currentKey === null),
			currentReasoningLevel:
				currentKey && current?.reasoning ? (this.runtime.getState(sessionId).thinkingLevel ?? null) : null,
			supportsReasoningSelection: true,
			lastUserMessageId: lastUserMessageId?.type === "message" ? (lastUserMessageId.entryId ?? null) : null,
			models,
		};
	}

	readRemoteSessionHistory(
		sessionId: string,
		offset: number,
		limit: number,
	): readonly DesktopConversationRemoteHistoryMessage[] {
		if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
			throw new DesktopConversationError("INVALID_SESSION_PATH", "Invalid remote history page.");
		}
		const messages = this.runtime.getMessages(sessionId);
		return this.runtime.getDialogueMessagePage(sessionId, offset, limit).map(({ index, message }) => {
			let truncated = false;
			const bounded = (value: string, max: number) => {
				if (value.length > max) truncated = true;
				return value.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
			};
			const thinking =
				message.role === "assistant"
					? bounded(
							message.content
								.filter((part) => part.type === "thinking")
								.map((part) => part.thinking)
								.join("\n"),
							32_000,
						)
					: "";
			const calls = message.role === "assistant" ? message.content.filter((part) => part.type === "toolCall") : [];
			if (calls.length > 64) truncated = true;
			const retainedCalls = calls.slice(0, 64);
			const pendingIds = new Set(retainedCalls.map((call) => call.id));
			const results = new Map<string, Extract<(typeof messages)[number], { role: "toolResult" }>>();
			// Dialogue indices refer to the original message array. Stop at the next
			// user turn so reused call IDs cannot adopt a later turn's result.
			for (let cursor = index + 1; cursor < messages.length && pendingIds.size > 0; cursor++) {
				const candidate = messages[cursor];
				if (candidate.role === "user") break;
				if (candidate.role === "toolResult" && pendingIds.delete(candidate.toolCallId)) {
					results.set(candidate.toolCallId, candidate);
				}
			}
			const tools = retainedCalls.map((call) => {
				const result = results.get(call.id);
				return {
					toolCallId: call.id,
					toolName: call.name,
					args: bounded(JSON.stringify(call.arguments), 1200),
					phase: result ? (result.isError ? "failed" : "completed") : "arguments",
					...(result
						? {
								result: bounded(
									result.content
										.filter((part) => part.type === "text")
										.map((part) => part.text)
										.join("\n"),
									1200,
								),
							}
						: {}),
				};
			});
			const sources = message.role === "assistant" ? collectTextSources(message.content) : [];
			const text =
				typeof message.content === "string"
					? message.content
					: message.content
							.filter((part) => part.type === "text")
							.map((part) => part.text)
							.join("\n");
			const hasImage = typeof message.content !== "string" && message.content.some((part) => part.type === "image");
			return {
				...(sources.length ? { sources } : {}),
				id: `${message.timestamp}-${index}`,
				...(thinking ? { thinking } : {}),
				...(truncated ? { truncated: true } : {}),
				...(tools.length ? { tools } : {}),
				role: message.role,
				text: hasImage ? `${text}${text ? "\n" : ""}[图片附件]` : text,
				timestamp: message.timestamp,
				...(message.role === "assistant" && message.errorMessage ? { failed: true } : {}),
			};
		});
	}

	/** Returns whether any persisted history entry exists, including image-only or non-text turns. */
	hasRemoteSessionContent(sessionId: string): boolean {
		return this.runtime.getFullHistory(sessionId).length > 0;
	}

	async generateRemotePromptSuggestions(sessionId: string, signal?: AbortSignal): Promise<readonly string[]> {
		const config = await readDesktopConfig();
		if (config.experimental?.promptPrediction !== true) return [];
		const conversation = this.runtime
			.getMessages(sessionId)
			.filter((message) => message.role === "user" || message.role === "assistant")
			.slice(-8)
			.map((message) => {
				const text =
					typeof message.content === "string"
						? message.content
						: message.content
								.filter((part) => part.type === "text")
								.map((part) => part.text)
								.join("\n");
				const speaker = message.role === "user" ? "用户" : "助手";
				return `${speaker}：${text.slice(-1200)}`;
			})
			.join("\n")
			.slice(-4000);
		if (!conversation.trim()) return [];
		return this.runtime.invokeSessionExtension(
			sessionId,
			CODING_AGENT_NEXT_PROMPT_SUGGESTIONS,
			{ conversation },
			signal,
		);
	}

	assertPromptModel(sessionId: string, modelKey?: string): void {
		assertConversationModelAllowed(this.runtime, sessionId, modelKey);
	}

	async selectRemoteSessionModel(sessionId: string, modelKey: string, reasoningLevel?: string | null): Promise<void> {
		const model = this.runtime
			.readSessionAvailableModels(sessionId)
			.find((model) => `${model.provider}/${model.id}` === modelKey);
		if (!model || !conversationModelGroup(model, readModelsConfigSync().providers[model.provider])) {
			throw unavailableConversationModel();
		}
		const preset = getModelReasoningPreset(model);
		if (reasoningLevel != null && (!preset?.levels.includes(reasoningLevel) || !reasoningLevel.trim())) {
			throw unavailableConversationModel();
		}
		// Runtime may discard a superseded selection during credential resolution. A later
		// request can target the same model with a different effort, so also track its identity.
		const selection = this.runtime.updateSettings(sessionId, { modelKey });
		this.remoteModelSelections.set(sessionId, selection);
		try {
			await selection;
			if (this.remoteModelSelections.get(sessionId) !== selection) {
				throw new DesktopConversationError("SESSION_BUSY", "Model selection was superseded.");
			}
			if (reasoningLevel === undefined) return;
			const selected = this.runtime.readSessionCurrentModel(sessionId);
			if (selected?.provider !== model.provider || selected.id !== model.id) throw unavailableConversationModel();
			this.runtime.setSessionThinkingLevel(sessionId, reasoningLevel ?? preset?.default ?? "off");
		} finally {
			if (this.remoteModelSelections.get(sessionId) === selection) this.remoteModelSelections.delete(sessionId);
		}
	}

	async replaceRemoteLastUserTurn(sessionId: string, expectedEntryId: string): Promise<void> {
		const lastUser = [...this.runtime.getFullHistory(sessionId)]
			.reverse()
			.find((entry) => entry.type === "message" && entry.message.role === "user");
		if (lastUser?.type !== "message" || !lastUser.entryId) {
			throw new Error("The desktop session has no retryable user turn.");
		}
		if (lastUser.entryId !== expectedEntryId) {
			throw Object.assign(new Error("The desktop conversation changed; refresh it before retrying."), {
				code: "STALE_RETRY_TARGET",
			});
		}
		this.assertPromptModel(sessionId);
		await this.runtime.replaceLastUserMessage(sessionId, lastUser.entryId);
	}

	compactSessionContext(
		session: DesktopConversationSession,
		customInstructions?: string,
		signal?: AbortSignal,
	): Promise<RuntimeContextCompactionResult> {
		return this.withManagedSessionOperation(session.sessionId, () =>
			this.compactContext(session, customInstructions, signal),
		);
	}
	private async compactContext(
		session: DesktopConversationSession,
		customInstructions?: string,
		signal?: AbortSignal,
	): Promise<RuntimeContextCompactionResult> {
		if (signal?.aborted) {
			throw new DesktopConversationError("TURN_ABORTED", "Context compaction was aborted before it started.");
		}
		const before = this.runtime.getState(session.sessionId);
		const onAbort = (): void => this.runtime.abortSessionContextCompaction(session.sessionId);
		signal?.addEventListener("abort", onAbort, { once: true });
		log.info("manual context compaction started", {
			sessionId: session.sessionId,
			sessionPath: session.sessionPath,
			contextTokens: before.contextTokens,
			contextWindow: before.contextWindow,
			hasCustomInstructions: customInstructions !== undefined,
		});
		try {
			const result = await this.runtime.compactSessionContext(
				session.sessionId,
				customInstructions === undefined ? undefined : { customInstructions },
			);
			log.info("manual context compaction completed", {
				sessionId: session.sessionId,
				tokensBefore: result.tokensBefore,
				summaryChars: result.summary.length,
				firstKeptEntryId: result.firstKeptEntryId,
			});
			emitConversationListChanged({ cwd: session.listCwd, sessionPath: session.sessionPath });
			return result;
		} catch (error) {
			const message = sanitizeRuntimeErrorMessage(error instanceof Error ? error.message : String(error));
			log.warn("manual context compaction failed", {
				sessionId: session.sessionId,
				message,
			});
			if (signal?.aborted) {
				throw new DesktopConversationError("TURN_ABORTED", "Context compaction was aborted.");
			}
			if (hasRuntimeErrorCode(error, RUNTIME_ERROR_CODES.SESSION_BUSY)) {
				throw new DesktopConversationError("SESSION_BUSY", "Session context compaction is already running.");
			}
			throw new DesktopConversationError("TURN_FAILED", message);
		} finally {
			signal?.removeEventListener("abort", onAbort);
		}
	}

	async listSessions(cwd: string, sessionDir?: string): Promise<DesktopSessionHistoryInfo[]> {
		// 远程项目的 cwd 是 `ssh://<hostId>/<绝对路径>`，本身就是一个完整标识，不能拿
		// isAbsolute 判、也不能 resolve——两者都会把它当成本地相对路径处理。
		// 会话记录始终落在本机（按 cwd 编码的分片目录），所以这里只放行标识，不碰远端。
		if (!isSshProjectUri(cwd) && !isAbsolute(cwd)) {
			throw new DesktopConversationError("INVALID_SESSION_PATH", "cwd must be an absolute path.");
		}
		const absoluteCwd = normalizeProjectCwd(cwd, resolve);
		allowProjectRoot(absoluteCwd);
		await this.ensureOwnershipReady?.();
		const catalogSessions = await this.runtime.listSessions(absoluteCwd, sessionDir);
		const sessions = this.ownershipCatalog
			? await this.ownershipCatalog.filterUserSessions(catalogSessions)
			: catalogSessions;
		return Promise.all(
			sessions.map(async (session) => ({
				...session,
				access: (await this.resolveSessionAccess(session.path, session.cwd)) ?? UNAVAILABLE_RUNTIME_SESSION_ACCESS,
			})),
		);
	}

	async resolveSessionAccess(path: string, sessionCwd?: string) {
		const access = await this.runtime.resolveSessionAccess(path);
		if (!access?.resume) return access;
		const cwd = sessionCwd ?? (await readSessionCwdFromHeader(path));
		if (!cwd) return access;
		try {
			const placement = await resolveManagedWorktreePlacement(cwd, path);
			if (placement) await assertManagedWorktreeAvailable(cwd, placement.root, placement.projectCwd);
			return access;
		} catch {
			return { ...access, resume: false };
		}
	}

	async deleteRemoteSession(sessionId: string, cwd: string, sessionDir?: string): Promise<void> {
		const session = (await this.listSessions(cwd, sessionDir)).find((item) => item.id === sessionId);
		if (!session) {
			throw new DesktopConversationError("SESSION_NOT_FOUND", "The desktop session was not found.");
		}
		await this.runtime.deleteSession(session.path);
		try {
			getDesktopSessionDraftStore().deleteDraft(session.path);
		} catch {
			// Session deletion succeeded; draft cleanup failure is logged by the store.
		}
		notifyAutomationSessionsDeleted((path) => samePath(path, session.path));
		emitConversationListChanged({ cwd: resolveSessionListCwd(cwd), sessionPath: session.path });
	}

	async generateRemoteSessionTitle(
		session: DesktopConversationSession,
		userText: string,
		assistantText: string,
	): Promise<string | undefined> {
		const messages = this.runtime.getMessages(session.sessionId);
		if (messages.filter((message) => message.role === "user").length !== 1) return undefined;
		let existing: string | undefined;
		try {
			existing = session.listCwd
				? (await this.listSessions(session.listCwd)).find((item) => item.id === session.sessionId)?.name?.trim()
				: undefined;
		} catch (error) {
			log.warn("failed to inspect remote conversation title", error);
		}
		if (existing) return existing;
		try {
			const generated = await this.runtime.invokeSessionExtension(
				session.sessionId,
				CODING_AGENT_SESSION_TITLE_GENERATE,
				{ userText, assistantText },
			);
			const title = generated
				?.trim()
				.replace(/[\r\n]+/g, " ")
				.slice(0, 80);
			if (!title || !session.sessionPath || !session.listCwd) return undefined;
			await this.runtime.renameSessionById(session.sessionId, title);
			emitConversationListChanged({ cwd: session.listCwd, sessionPath: session.sessionPath });
			return title;
		} catch (error) {
			log.warn("remote conversation auto-title failed", error);
			return undefined;
		}
	}

	async promptInteractiveSession(
		sessionId: string,
		prompt: PromptRequest,
		cwd?: string,
	): Promise<RuntimeTurnPromptOutcome> {
		const run = () =>
			this.promptWithAutoTitle(
				{
					sessionId,
					sessionPath: this.runtime.getSessionPath(sessionId),
					listCwd:
						this.managedSessionPlacements.get(sessionId)?.projectCwd ??
						(cwd ? resolveSessionListCwd(cwd) : undefined),
				},
				prompt,
			);
		return this.runInteractiveOperation(sessionId, () => this.runLocalPrompt(sessionId, run), prompt.modelKey);
	}

	private runLocalPrompt<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
		return runLocalScreenTurn(
			sessionId,
			readScreenControlConfigSync(),
			() => this.runtime.getState(sessionId).executionMode === "full-access",
			run,
		);
	}

	private async promptWithAutoTitle(
		session: { sessionId: string; sessionPath?: string; listCwd?: string },
		prompt: PromptRequest,
	): Promise<RuntimeTurnPromptOutcome> {
		const shouldSchedule =
			prompt.text.trim().length > 0 &&
			this.runtime.getMessages(session.sessionId).length === 0 &&
			!this.autoTitleScheduledSessions.has(session.sessionId);
		let autoTitleStarted = false;
		let unsubscribe: (() => void) | undefined;

		if (shouldSchedule) {
			this.autoTitleScheduledSessions.add(session.sessionId);
			unsubscribe = this.runtime.subscribe(session.sessionId, (event) => {
				if (event.type !== "session.lifecycle" || event.phase !== "agent_start") return;
				autoTitleStarted = true;
				unsubscribe?.();
				unsubscribe = undefined;
				void this.runtime
					.invokeSessionExtension(session.sessionId, CODING_AGENT_SESSION_TITLE_GENERATE, {
						userText: prompt.text,
						assistantText: "",
					})
					.then(async (name) => {
						if (!name || !session.sessionPath || !session.listCwd) return;
						await this.runtime.renameSessionById(session.sessionId, name);
						emitConversationListChanged({
							cwd: session.listCwd,
							sessionPath: session.sessionPath,
						});
					})
					.catch((error) => log.warn("conversation auto-title failed", error));
			});
		}

		try {
			return await this.runtime.prompt(session.sessionId, prompt);
		} finally {
			unsubscribe?.();
			if (shouldSchedule && !autoTitleStarted) {
				this.autoTitleScheduledSessions.delete(session.sessionId);
			}
		}
	}

	async runTurn(options: RunDesktopConversationTurnOptions): Promise<DesktopConversationTurnResult> {
		const run = () => this.executeTurn(options);
		return this.withManagedSessionOperation(options.session.sessionId, () =>
			this.collaboration && !this.collaboration.isExecuting(options.session.sessionId, options.collaborationTaskId)
				? this.collaboration.withManual(options.session.sessionId, run)
				: run(),
		);
	}
	async runInteractiveOperation<T>(sessionId: string, run: () => Promise<T>, modelKey?: string): Promise<T> {
		const checked = () => {
			this.assertPromptModel(sessionId, modelKey);
			return run();
		};
		return this.withManagedSessionOperation(sessionId, () =>
			this.collaboration ? this.collaboration.withManual(sessionId, checked) : checked(),
		);
	}
	async continueInteractiveSession(sessionId: string): Promise<void> {
		return this.runInteractiveOperation(sessionId, () =>
			this.runLocalPrompt(sessionId, () => this.runtime.continue(sessionId)),
		);
	}
	private async executeTurn(options: RunDesktopConversationTurnOptions): Promise<DesktopConversationTurnResult> {
		if (this.runtime.getState(options.session.sessionId).isStreaming) {
			throw new DesktopConversationError("SESSION_BUSY", "Session is already processing another turn.", {
				sessionPath: options.session.sessionPath,
			});
		}
		if (options.signal?.aborted) {
			throw new DesktopConversationError("TURN_ABORTED", "Conversation turn was aborted before it started.");
		}
		this.assertPromptModel(options.session.sessionId, options.prompt.modelKey);
		const initialMessageCount = this.runtime.getMessages(options.session.sessionId).length;
		emitConversationListChanged({
			cwd: options.session.listCwd,
			sessionPath: options.session.sessionPath,
			...(initialMessageCount === 0
				? {
						session: {
							id: options.session.sessionId,
							cwd: options.session.cwd,
							firstMessage: options.prompt.text,
							modifiedAt: Date.now(),
						},
					}
				: {}),
		});

		let cancellationStarted = false;
		let rejectCancellation: ((error: DesktopConversationError) => void) | undefined;
		const cancellation = new Promise<never>((_resolve, reject) => {
			rejectCancellation = reject;
		});
		const cancel = (code: "TURN_TIMEOUT" | "TURN_ABORTED", message: string): void => {
			if (cancellationStarted) return;
			cancellationStarted = true;
			void this.runtime
				.abort(options.session.sessionId)
				.catch((error) => log.warn("failed to abort conversation turn", error))
				.finally(() => rejectCancellation?.(new DesktopConversationError(code, message)));
		};
		const onAbort = (): void => cancel("TURN_ABORTED", "Conversation turn was aborted by the caller.");
		options.signal?.addEventListener("abort", onAbort, { once: true });
		const timeout =
			options.timeoutMs === null
				? undefined
				: setTimeout(
						() => cancel("TURN_TIMEOUT", `Conversation turn exceeded ${options.timeoutMs}ms.`),
						options.timeoutMs,
					);

		try {
			const promptOutcome = await Promise.race([
				options.session.source === "debug"
					? this.promptWithAutoTitle(options.session, options.prompt)
					: this.runtime.prompt(options.session.sessionId, options.prompt),
				cancellation,
			]);
			// RuntimeHost can return a structured failed receipt when the turn was
			// executed but its durable failure could not be thrown across the control
			// boundary. Preserve that diagnostic before looking for an assistant
			// message; otherwise remote callers only see the misleading
			// "completed without an assistant message" error.
			if (promptOutcome.status === "failed") {
				const failure = promptOutcome.error;
				throw new DesktopConversationError(
					"TURN_FAILED",
					failure?.message ?? "Conversation turn failed.",
					failure
						? {
								code: failure.code,
								retryable: failure.retryable,
								origin: failure.origin,
								...(failure.details ? { details: failure.details } : {}),
							}
						: undefined,
				);
			}
			if (promptOutcome.status === "cancelled") {
				throw new DesktopConversationError("TURN_ABORTED", "Conversation turn was aborted.");
			}
		} catch (error) {
			emitConversationListChanged({
				cwd: options.session.listCwd,
				sessionPath: options.session.sessionPath,
			});
			if (error instanceof DesktopConversationError) throw error;
			if (hasRuntimeErrorCode(error, RUNTIME_ERROR_CODES.SESSION_BUSY)) {
				throw new DesktopConversationError("SESSION_BUSY", "Session is already processing another turn.");
			}
			if (isSessionError(error)) {
				throw new DesktopConversationError("TURN_FAILED", error.message, {
					code: error.code,
					retryable: error.retryable,
					origin: error.origin,
					details: error.details,
				});
			}
			throw new DesktopConversationError("TURN_FAILED", error instanceof Error ? error.message : String(error));
		} finally {
			if (timeout !== undefined) clearTimeout(timeout);
			options.signal?.removeEventListener("abort", onAbort);
		}

		const assistant = findLastAssistantMessage(this.runtime, options.session.sessionId, initialMessageCount);
		if (!assistant) {
			throw new DesktopConversationError("TURN_FAILED", "Conversation turn completed without an assistant message.");
		}
		if (assistant.stopReason === "aborted") {
			throw new DesktopConversationError("TURN_ABORTED", "Conversation turn was aborted.");
		}
		if (assistant.stopReason === "error") {
			throw new DesktopConversationError(
				"TURN_FAILED",
				assistant.errorMessage ?? assistant.failure?.message ?? "Conversation turn failed.",
				assistant.failure
					? {
							code: assistant.failure.code,
							retryable: assistant.failure.retryable,
							origin: assistant.failure.origin,
							details: assistant.failure.details,
						}
					: undefined,
			);
		}
		emitConversationListChanged({ cwd: options.session.listCwd, sessionPath: options.session.sessionPath });
		return {
			sessionId: options.session.sessionId,
			sessionPath: options.session.sessionPath,
			cwd: options.session.cwd,
			status: "completed",
			stopReason: assistant.stopReason,
			assistantText: assistant.text,
			messageCount: this.runtime.getState(options.session.sessionId).messageCount,
		};
	}
}

let sharedService: DesktopConversationService | undefined;

export function getDesktopConversationService(): DesktopConversationService {
	if (!sharedService) {
		sharedService = new DesktopConversationService(
			getSharedRuntime(),
			conversationOwnershipCatalog,
			() => ensureLegacyAgentTeamOwnershipCatalog(),
			undefined,
			(config) =>
				new Map(
					Object.entries(config.providers).flatMap(([providerId, provider]) =>
						(provider.models ?? []).map(
							(model) =>
								[
									`${providerId}/${model.id}`,
									resolveModelContext(model, provider.modelOverrides?.[model.id]),
								] as const,
						),
					),
				),
			getProjectCollaborationService(),
		);
	}
	return sharedService;
}
