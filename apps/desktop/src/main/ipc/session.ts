import { randomUUID } from "node:crypto";
import { type Dirent, watch } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { codingAgentSessionShardPath } from "@567agent/coding-agent/bootstrap";
import type {
	CodingAgentQuestionFunctionRequest,
	CodingAgentQuestionResult,
	CodingAgentSandboxAuthorizationDecision,
	CodingAgentSandboxAuthorizationFunctionRequest,
} from "@567agent/coding-agent/function-extensions";
import type {
	AgentPluginContinuationInvocation,
	AgentPluginContinuationResult,
	AgentPluginHandlerResult,
	AgentPluginSystemPromptInvocation,
	AgentPluginToolInvocation,
} from "@567agent/coding-agent/plugin-runtime";
import { DEFAULT_PERSONA_ID, PERSONAS } from "@567agent/coding-agent/profile";
import {
	CODING_AGENT_BACKGROUND_TASK_KILL,
	CODING_AGENT_BACKGROUND_TASKS_CLEAR_FINISHED,
	CODING_AGENT_BACKGROUND_TASKS_OBSERVATION,
	CODING_AGENT_BACKGROUND_TASKS_READ,
	CODING_AGENT_NEXT_PROMPT_SUGGESTIONS,
	CODING_AGENT_PERMISSION_MODE_SET,
	CODING_AGENT_PLAN_MODE_STATE_READ,
	CODING_AGENT_SESSION_PROFILE_STATE_READ,
	CODING_AGENT_SESSION_TITLE_GENERATE,
	CODING_AGENT_SUBAGENT_INTERRUPT,
	CODING_AGENT_SUBAGENTS_OBSERVATION,
	CODING_AGENT_SUBAGENTS_READ,
	CODING_AGENT_TODO_CLEAR,
	isCodingAgentPermissionMode,
} from "@567agent/coding-agent/session-extensions";
import {
	isSessionError,
	type SessionEvent,
	type SessionExecutionMode,
	type SettingsPatch,
} from "@567agent/runtime-core";
import { sessionExtensionObservation } from "@567agent/runtime-core/session-extensions";
import { isSessionPathInDirectory, isUnavailableModel } from "@567agent/runtime-desktop";
import { isMcpJsonValue, type McpJsonObject } from "@567agent/runtime-mcp";
import { BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type WebContents } from "electron";
import type { DesktopMcpAppResourceRead, DesktopMcpAppToolCall } from "../../shared/mcp-app.js";
import type { DesktopMcpElicitationResponse, DesktopMcpElicitationValue } from "../../shared/mcp-interaction.js";
import { PLUGIN_CONTRIBUTION_CHANNELS } from "../../shared/plugin-ipc.js";
import { SESSION_SEARCH_CHANNELS } from "../../shared/session-search.js";
import { SESSION_VIEWER_CHANNELS } from "../../shared/session-window.js";
import { DEFAULT_AGENT_MODE, isAgentMode, MODE_PROMPTS } from "../agent-modes/index.js";
import { stopSessionBackgroundWork } from "../agent-runtime/stop-session-work.js";
import { agentTeamSessionService } from "../agent-teams/team-session-service.js";
import { stopMonitoringRuntimeSession } from "../app-monitor/app-monitor-service.js";
import { updateDesktopConfig } from "../config/desktop-config-store.js";
import { BackgroundSessionEventBatch } from "../conversations/background-session-event-batch.js";
import { onConversationListChanged } from "../conversations/conversation-list-events.js";
import { assertOrdinaryConversationPath } from "../conversations/conversation-ownership-guard.js";
import { getDesktopConversationService } from "../conversations/desktop-conversation-service.js";
import { DesktopGoalController } from "../conversations/desktop-goal-controller.js";
import { buildDesktopSessionMigrationArchive } from "../conversations/desktop-session-migration.js";
import { desktopSessionSearch } from "../conversations/desktop-session-search.js";
import {
	collectRunningInteractiveSessionIds,
	InteractiveSessionResidencyTracker,
	reconcileIdleInteractiveSessions,
} from "../conversations/idle-session-residency.js";
import { resolveManagedWorktreePlacement } from "../conversations/managed-worktree-placement.js";
import { getDesktopMcpElicitationBroker } from "../conversations/mcp-elicitation-broker.js";
import { runWithOfficeSelection } from "../conversations/office-attachments.js";
import { getDesktopPlanReviewBroker } from "../conversations/plan-review-broker.js";
import { purgeProjectSessions } from "../conversations/project-session-purge.js";
import { parseInteractivePrompt } from "../conversations/prompt-request-schema.js";
import type { DesktopCodingAgentSessionConfig } from "../conversations/resolve-session-config.js";
import { getDesktopSandboxAuthorizationBroker } from "../conversations/sandbox-authorization-broker.js";
import { getDesktopSessionDraftStore } from "../conversations/session-draft-store.js";
import { selectSessionHistoryPreview } from "../conversations/session-history-preview.js";
import {
	decryptSessionMigrationArchive,
	encryptSessionMigrationArchive,
	parseSessionMigrationArchive,
	SESSION_MIGRATION_MAX_BYTES,
} from "../conversations/session-migration-backup.js";
import { isConversationSubCwd, readSessionCwdFromHeader, samePath } from "../conversations/session-paths.js";
import { listRuntimeSessionProjects, listSessionHistory } from "../conversations/session-query-service.js";
import { slimSessionEventForIpc } from "../conversations/slim-session-event-for-ipc.js";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import { visibleConversation } from "../conversations/visible-conversation.js";
import { WindowSubscriptions } from "../conversations/window-subscriptions.js";
import { type DebugRequestData, writeDebugRequest } from "../debug-writer.js";
import { getAppLogger } from "../logger.js";
import { getDesktopMcpAppRegistry } from "../mcp/mcp-app-runtime.js";
import { getDesktopMcpTaskCoordinator, getDesktopMcpTaskRegistry } from "../mcp/mcp-task-runtime.js";
import { notify } from "../notifications/index.js";
import { setDesktopPluginHookInvoker } from "../plugins/coding-agent-hook-invocation.js";
import { listPlugins, pluginAgentContributionService } from "../plugins/plugin-catalog.js";
import { summarizeAgentPluginRuntimeConfig } from "../plugins/plugin-runtime-config-builder.js";
import { getDesktopCodingAgentPluginRuntimeSource } from "../plugins/plugin-runtime-service.js";
import { PluginToolRendererHostLifecycle } from "../plugins/plugin-tool-renderer-host-lifecycle.js";
import {
	filterSystemPromptInvocationForPlugin,
	tryNormalizeDynamicSystemPromptOperations,
} from "../plugins/system-prompt-operations.js";
import { getProjectCollaborationService } from "../project-collaboration/service.js";
import { getSharedRuntime } from "../runtime.js";
import { assertSandboxAvailableForMode } from "../sandbox/capability.js";
import { notifyAutomationSessionsDeleted } from "../scheduler/session-deletion.js";
import {
	assertWindowRuntime,
	isRevokedSessionWindow,
	sessionWindowTarget,
	sessionWindowTargets,
} from "../session-window-target.js";
import {
	DEFAULT_CONVERSATION_CWD,
	DEFAULT_CONVERSATION_SESSION_DIR,
	DEFAULT_IM_CONVERSATION_CWD,
	DEFAULT_IM_CONVERSATION_SESSION_DIR,
	readConfigSync,
	readDesktopConfig,
} from "./fs.js";
import { parseSessionTraceContext } from "./session-trace-context.js";
import { registerSessionWorkbenchIpc } from "./session-workbench.js";
import { readSettings, updateSettings } from "./settings.js";
import { assertTrustedMainRenderer } from "./trusted-renderer.js";

export { ensureConversationSubCwd, resolveSessionDirForCwd } from "../conversations/session-paths.js";

/** ADR-0007 per-session dir name under conversation roots (UUID). */
function isSessionArtifactDirName(name: string): boolean {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name);
}

/** Wipe files/dirs inside dir but keep dir itself (for session cwd recovery). */
async function clearDirectoryContents(dir: string): Promise<void> {
	let entries: Dirent[];
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	await Promise.all(entries.map((entry) => rm(join(dir, entry.name), { recursive: true, force: true })));
}

/**
 * 递归删除 dir 下内容，但保留 preserve 集合中的文件以及通往它们的祖先目录。
 * 返回 true 表示本目录尚有保留内容（调用方据此判断是否还能整体删除）。
 */
async function rmExceptPreserved(dir: string, preserve: Set<string>): Promise<boolean> {
	let entries: Dirent[];
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return false;
	}
	let kept = false;
	await Promise.all(
		entries.map(async (entry) => {
			const full = join(dir, entry.name);
			const abs = resolve(full);
			if (preserve.has(abs)) {
				kept = true;
				return;
			}
			if (entry.isDirectory()) {
				const childKept = await rmExceptPreserved(full, preserve);
				if (childKept) {
					kept = true;
				} else {
					await rm(full, { recursive: true, force: true });
				}
			} else {
				await rm(full, { force: true });
			}
		}),
	);
	return kept;
}

const sessionLog = getAppLogger("session");
const pluginLog = getAppLogger("plugin");

const CHANNELS = {
	CREATE: "vetta:session:create",
	LIST_PROJECTS: "vetta:session:list-projects",
	LIST_SESSIONS: "vetta:session:list-sessions",
	MIGRATION_EXPORT: "vetta:session:migration-export",
	MIGRATION_IMPORT: "vetta:session:migration-import",
	SESSIONS_CHANGED: "vetta:session:sessions-changed",
	PROMPT: "vetta:session:prompt",
	CONTINUE: "vetta:session:continue",
	ABORT: "vetta:session:abort",
	QUEUE_STATE: "vetta:session:queue-state",
	QUEUE_CONTEXT_COMPACTION: "vetta:session:queue-context-compaction",
	QUEUE_REMOVE: "vetta:session:queue-remove",
	QUEUE_REORDER: "vetta:session:queue-reorder",
	QUEUE_SEND_NOW: "vetta:session:queue-send-now",
	QUEUE_RESUME: "vetta:session:queue-resume",
	QUEUE_CLEAR: "vetta:session:queue-clear",
	CLEAR_TODOS: "vetta:session:clear-todos",
	SUBSCRIBE: "vetta:session:subscribe",
	UNSUBSCRIBE: "vetta:session:unsubscribe",
	UPDATE_SETTINGS: "vetta:session:update-settings",
	SET_EXECUTION_MODE: "vetta:session:set-execution-mode",
	SET_GLOBAL_EXECUTION_MODE: "vetta:session:set-global-execution-mode",
	/** 设置「新会话默认工作模式」。不影响任何已存在会话：mode 在会话创建时固化。 */
	SET_GLOBAL_AGENT_MODE: "vetta:session:set-global-agent-mode",
	/** 默认工作模式已变更；仅用于各窗口新会话页 toggle 的显示同步，不改变任何活跃会话的行为。 */
	AGENT_MODE_CHANGED: "vetta:session:agent-mode-changed",
	GET_STATE: "vetta:session:get-state",
	GET_MESSAGES: "vetta:session:get-messages",
	DELETE: "vetta:session:delete",
	/** 项目硬删除时清空该 cwd 名下的会话存储；会话不在项目目录内，见 project-session-purge。 */
	DELETE_ALL_FOR_CWD: "vetta:session:delete-all-for-cwd",
	RENAME: "vetta:session:rename",
	AUTO_TITLE: "vetta:session:auto-title",
	NEXT_PROMPT_SUGGESTIONS: "vetta:session:next-prompt-suggestions",
	DISPOSE: "vetta:session:dispose",
	GET_FULL_HISTORY: "vetta:session:get-full-history",
	NAVIGATE_FOR_EDIT: "vetta:session:navigate-for-edit",
	SWITCH_BRANCH: "vetta:session:switch-branch",
	DELETE_MESSAGE: "vetta:session:delete-message",
	REPLACE_LAST_USER_MESSAGE: "vetta:session:replace-last-user-message",
	FORK_SESSION: "vetta:session:fork-session",
	GET_SESSION_PATH: "vetta:session:get-session-path",
	SET_GLOBAL_THINKING: "vetta:session:set-global-thinking-level",
	GET_GLOBAL_THINKING: "vetta:session:get-global-thinking-level",
	GET_PERSONAS: "vetta:session:get-personas",
	GET_AGENT_MODES: "vetta:session:get-agent-modes",
	GET_PERSONALIZATION: "vetta:session:get-personalization",
	SET_PERSONALIZATION: "vetta:session:set-personalization",
	EVENT: "vetta:session:event",
	QUESTION_REQUEST: "vetta:session:question-request",
	QUESTION_LIST_PENDING: "vetta:session:question-list-pending",
	QUESTION_RESOLVED: "vetta:session:question-resolved",
	QUESTION_RESPONSE: "vetta:session:question-response",
	PLAN_MODE_GET_STATE: "vetta:session:plan-mode-get-state",
	PLAN_MODE_SET_PERMISSION_MODE: "vetta:session:plan-mode-set-permission-mode",
	GOAL_GET_STATE: "vetta:session:goal-get-state",
	GOAL_START: "vetta:session:goal-start",
	GOAL_PAUSE: "vetta:session:goal-pause",
	GOAL_RESUME: "vetta:session:goal-resume",
	GOAL_CLEAR: "vetta:session:goal-clear",
	PLAN_REVIEW_REQUEST: "vetta:session:plan-review-request",
	PLAN_REVIEW_LIST_PENDING: "vetta:session:plan-review-list-pending",
	PLAN_REVIEW_RESOLVED: "vetta:session:plan-review-resolved",
	PLAN_REVIEW_RESPONSE: "vetta:session:plan-review-response",
	MCP_ELICITATION_REQUEST: "vetta:session:mcp-elicitation-request",
	MCP_ELICITATION_LIST_PENDING: "vetta:session:mcp-elicitation-list-pending",
	MCP_ELICITATION_RESOLVED: "vetta:session:mcp-elicitation-resolved",
	MCP_ELICITATION_RESPONSE: "vetta:session:mcp-elicitation-response",
	MCP_TASKS_CHANGED: "vetta:session:mcp-tasks-changed",
	MCP_TASKS_LIST: "vetta:session:mcp-tasks-list",
	MCP_TASKS_CANCEL: "vetta:session:mcp-tasks-cancel",
	MCP_TASKS_CLEAR_FINISHED: "vetta:session:mcp-tasks-clear-finished",
	MCP_APP_SURFACE_GET: "vetta:session:mcp-app-surface-get",
	MCP_APP_CALL_TOOL: "vetta:session:mcp-app-call-tool",
	MCP_APP_READ_RESOURCE: "vetta:session:mcp-app-read-resource",
	MCP_APP_RELEASE: "vetta:session:mcp-app-release",
	SANDBOX_GRANT_REQUEST: "vetta:session:sandbox-grant-request",
	SANDBOX_GRANT_RESOLVED: "vetta:session:sandbox-grant-resolved",
	SANDBOX_GRANT_RESPONSE: "vetta:session:sandbox-grant-response",
	SANDBOX_GRANTS_LIST: "vetta:session:sandbox-grants-list",
	SANDBOX_GRANTS_REVOKE: "vetta:session:sandbox-grants-revoke",
	SANDBOX_GRANTS_REVOKE_ALL: "vetta:session:sandbox-grants-revoke-all",
	BACKGROUND_TASKS_CLEAR_FINISHED: "vetta:session:background-tasks-clear-finished",
	BACKGROUND_TASKS_KILL: "vetta:session:background-tasks-kill",
	SUBAGENT_INTERRUPT: "vetta:session:subagent-interrupt",
	LIST_RUNNING: "vetta:session:list-running",
	/** 有会话在跑的项目 cwd 列表；会话路径无法反推项目，见处理器上的说明。 */
	LIST_RUNNING_CWDS: "vetta:session:list-running-cwds",
	RUNNING_CHANGED: "vetta:session:running-changed",
	// 某 session 是否有待回答的 ask_user_question；广播给所有窗口（侧栏 + 快捷面板）。
	PENDING_QUESTION_CHANGED: "vetta:session:pending-question-changed",
	CLEAR_DEFAULT_CONVERSATION: "vetta:session:clear-default-conversation",
	CLEAR_DEFAULT_ARTIFACTS: "vetta:session:clear-default-artifacts",
	// Read-only viewer for sessions we don't want to (or can't) take the
	// write lock on — currently IM sessions, see ADR-0004. The viewer
	// reads the .jsonl directly and tails fs.watch for new entries.
	...SESSION_VIEWER_CHANNELS,
	PLUGIN_TOOL_REQUEST: PLUGIN_CONTRIBUTION_CHANNELS.TOOL_REQUEST,
	PLUGIN_TOOL_RESPONSE: PLUGIN_CONTRIBUTION_CHANNELS.TOOL_RESPONSE,
	PLUGIN_HOST_READY: PLUGIN_CONTRIBUTION_CHANNELS.HOST_READY,
	PLUGIN_HOOK_REQUEST: PLUGIN_CONTRIBUTION_CHANNELS.HOOK_REQUEST,
	PLUGIN_HOOK_RESPONSE: PLUGIN_CONTRIBUTION_CHANNELS.HOOK_RESPONSE,
	PLUGIN_CONTINUATION_REQUEST: PLUGIN_CONTRIBUTION_CHANNELS.CONTINUATION_REQUEST,
	PLUGIN_CONTINUATION_RESPONSE: PLUGIN_CONTRIBUTION_CHANNELS.CONTINUATION_RESPONSE,
	PLUGIN_SYSTEM_PROMPT_REQUEST: PLUGIN_CONTRIBUTION_CHANNELS.SYSTEM_PROMPT_REQUEST,
	PLUGIN_SYSTEM_PROMPT_RESPONSE: PLUGIN_CONTRIBUTION_CHANNELS.SYSTEM_PROMPT_RESPONSE,
} as const;

// Only these operations accept a runtime id as the first argument and act on that one session.
// New channels, approvals, global settings and destructive lifecycle operations default to the main window.
const runtimeWindowChannels = new Set<string>([
	CHANNELS.PROMPT,
	CHANNELS.CONTINUE,
	CHANNELS.ABORT,
	CHANNELS.SUBSCRIBE,
	CHANNELS.QUEUE_STATE,
	CHANNELS.QUEUE_CONTEXT_COMPACTION,
	CHANNELS.QUEUE_REMOVE,
	CHANNELS.QUEUE_REORDER,
	CHANNELS.QUEUE_SEND_NOW,
	CHANNELS.QUEUE_RESUME,
	CHANNELS.QUEUE_CLEAR,
	CHANNELS.CLEAR_TODOS,
	CHANNELS.UPDATE_SETTINGS,
	CHANNELS.SET_EXECUTION_MODE,
	CHANNELS.GET_STATE,
	CHANNELS.GET_MESSAGES,
	CHANNELS.GET_FULL_HISTORY,
	CHANNELS.GET_SESSION_PATH,
	CHANNELS.NAVIGATE_FOR_EDIT,
	CHANNELS.SWITCH_BRANCH,
	CHANNELS.DELETE_MESSAGE,
	CHANNELS.REPLACE_LAST_USER_MESSAGE,
	CHANNELS.AUTO_TITLE,
	CHANNELS.NEXT_PROMPT_SUGGESTIONS,
	CHANNELS.PLAN_MODE_GET_STATE,
	CHANNELS.PLAN_MODE_SET_PERMISSION_MODE,
	CHANNELS.GOAL_GET_STATE,
	CHANNELS.GOAL_START,
	CHANNELS.GOAL_PAUSE,
	CHANNELS.GOAL_RESUME,
	CHANNELS.GOAL_CLEAR,
	CHANNELS.MCP_TASKS_LIST,
	CHANNELS.MCP_TASKS_CLEAR_FINISHED,
	CHANNELS.SANDBOX_GRANTS_LIST,
	CHANNELS.SANDBOX_GRANTS_REVOKE,
	CHANNELS.SANDBOX_GRANTS_REVOKE_ALL,
	CHANNELS.BACKGROUND_TASKS_CLEAR_FINISHED,
	CHANNELS.BACKGROUND_TASKS_KILL,
	CHANNELS.SUBAGENT_INTERRUPT,
]);

/** 向所有存活窗口（含独立的快捷面板窗口）广播一个事件。 */
function broadcastToAllWindows(channel: string, payload: unknown): void {
	for (const win of BrowserWindow.getAllWindows()) {
		if (win.isDestroyed()) continue;
		const wc = win.webContents;
		if (wc.isDestroyed() || isRevokedSessionWindow(wc) || sessionWindowTargets.has(wc)) continue;
		wc.send(channel, payload);
	}
}

/**
 * 各 session 当前是否有待回答的 ask_user_question。模块级（跨 registerSessionIpc 调用共享），
 * 状态变化时广播给所有窗口——侧栏与快捷面板据此显示「待答」。
 */
const pendingQuestionPaths = new Set<string>();

function setPendingQuestion(sessionPath: string, hasPendingQuestion: boolean): void {
	const had = pendingQuestionPaths.has(sessionPath);
	if (hasPendingQuestion) {
		if (had) return;
		pendingQuestionPaths.add(sessionPath);
	} else {
		if (!had) return;
		pendingQuestionPaths.delete(sessionPath);
	}
	broadcastToAllWindows(CHANNELS.PENDING_QUESTION_CHANGED, { sessionPath, hasPendingQuestion });
}

function assertNonEmptyString(value: unknown, fieldName: string): asserts value is string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`Invalid ${fieldName}`);
	}
}

function assertExecutionMode(value: unknown): void {
	if (value === undefined) return;
	if (value !== "sandbox" && value !== "full-access") {
		throw new Error("Invalid executionMode");
	}
}

function assertSessionKind(value: unknown): asserts value is "conversation" | "other" {
	if (value !== "conversation" && value !== "other") {
		throw new Error("Invalid session kind");
	}
}

/** Sanitize the renderer's ask_user_question reply into the Coding Agent product result. */
function normalizeQuestionResult(value: unknown): CodingAgentQuestionResult {
	if (typeof value !== "object" || value === null) return { cancelled: true, answers: [] };
	const v = value as Record<string, unknown>;
	if (v.cancelled === true || !Array.isArray(v.answers)) return { cancelled: true, answers: [] };
	const answers = (v.answers as Array<Record<string, unknown>>)
		.filter((a) => a && typeof a.question === "string" && Array.isArray(a.answers))
		.map((a) => ({
			question: a.question as string,
			answers: (a.answers as unknown[]).filter((x): x is string => typeof x === "string"),
		}));
	return { cancelled: false, answers };
}

function normalizeMcpElicitationResponse(value: unknown): DesktopMcpElicitationResponse {
	if (!value || typeof value !== "object") return { action: "cancel" };
	const record = value as Record<string, unknown>;
	if (record.action !== "accept" && record.action !== "decline" && record.action !== "cancel") {
		return { action: "cancel" };
	}
	if (record.action !== "accept") return { action: record.action };
	if (!record.content || typeof record.content !== "object" || Array.isArray(record.content)) {
		return { action: "accept" };
	}
	const content: Record<string, DesktopMcpElicitationValue> = {};
	for (const [key, field] of Object.entries(record.content)) {
		if (
			typeof field === "string" ||
			typeof field === "number" ||
			typeof field === "boolean" ||
			(Array.isArray(field) && field.every((item) => typeof item === "string"))
		) {
			content[key] = field as DesktopMcpElicitationValue;
		}
	}
	return { action: "accept", content };
}

function normalizeMcpAppToolCall(value: unknown): DesktopMcpAppToolCall & { readonly arguments?: McpJsonObject } {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid MCP App tool call");
	const record = value as Record<string, unknown>;
	assertNonEmptyString(record.surfaceId, "MCP App surface id");
	assertNonEmptyString(record.name, "MCP App tool name");
	if (record.surfaceId.length > 128 || record.name.length > 256)
		throw new Error("MCP App tool call identifiers are too long");
	if (record.arguments !== undefined && (!isMcpJsonValue(record.arguments) || Array.isArray(record.arguments))) {
		throw new Error("Invalid MCP App tool arguments");
	}
	if (
		record.arguments !== undefined &&
		new TextEncoder().encode(JSON.stringify(record.arguments)).byteLength > 256_000
	) {
		throw new Error("MCP App tool arguments exceed the host limit");
	}
	return {
		surfaceId: record.surfaceId,
		name: record.name,
		...(record.arguments === undefined ? {} : { arguments: record.arguments as McpJsonObject }),
	};
}

function normalizeMcpAppResourceRead(value: unknown): DesktopMcpAppResourceRead {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid MCP App resource read");
	const record = value as Record<string, unknown>;
	assertNonEmptyString(record.surfaceId, "MCP App surface id");
	assertNonEmptyString(record.uri, "MCP App resource URI");
	if (record.surfaceId.length > 128 || record.uri.length > 2048)
		throw new Error("MCP App resource request is too long");
	if (!record.uri.startsWith("ui://")) throw new Error("MCP App resource URI must use ui://");
	return { surfaceId: record.surfaceId, uri: record.uri };
}

function assertMcpAppSender(sender: WebContents, expected: WebContents): void {
	if (sender !== expected || sender.isDestroyed()) throw new Error("Untrusted MCP App IPC sender");
}

export function registerSessionIpc(webContents: WebContents): () => void {
	const resolveDefaultExecutionMode = async (): Promise<SessionExecutionMode> => {
		const config = await readDesktopConfig();
		return config.defaultExecutionMode;
	};

	const runtime = getSharedRuntime();
	const sessionChannels: string[] = [];
	function handleSession(channel: string, handler: Parameters<typeof ipcMain.handle>[1]): void {
		ipcMain.handle(channel, async (event, ...args) => {
			if (event.sender === webContents) {
				assertTrustedMainRenderer(event, webContents);
				return handler(event, ...args);
			}
			const target = sessionWindowTarget(event.sender);
			assertTrustedMainRenderer(event, event.sender);
			const [first] = args;
			// Viewer access is path-bound. Never let the renderer choose a runtime, directory or another file.
			if (channel === CHANNELS.VIEWER_OPEN || channel === CHANNELS.VIEWER_SUBSCRIBE) {
				if (first !== target.sessionPath) throw new Error("Session window scope mismatch");
				return handler(event, target.sessionPath, ...args.slice(1));
			}
			if (channel === CHANNELS.VIEWER_UNSUBSCRIBE) return handler(event, ...args);
			if (target.mode !== "interactive") throw new Error("Read-only session window");
			if (runtimeWindowChannels.has(channel)) {
				assertWindowRuntime(target, first, (id) => runtime.getSessionPath(id));
				return handler(event, ...args);
			}
			switch (channel) {
				case CHANNELS.CREATE: {
					const config = first as DesktopCodingAgentSessionConfig | undefined;
					if (config?.sessionPath !== target.sessionPath || config.cwd !== target.cwd) {
						throw new Error("Session window scope mismatch");
					}
					return handler(event, ...args);
				}
				case CHANNELS.LIST_SESSIONS: {
					if (first !== target.cwd && first !== target.workspaceCwd) return [];
					const entries = await listSessionHistory(target.cwd);
					return entries.filter((entry) => samePath(entry.path, target.sessionPath));
				}
				case CHANNELS.LIST_RUNNING:
					return runtime.getRunningSessionPaths().filter((path) => path === target.sessionPath);
				case CHANNELS.UNSUBSCRIBE:
				case CHANNELS.GET_GLOBAL_THINKING:
				case CHANNELS.GET_AGENT_MODES:
				case CHANNELS.GET_PERSONAS:
					return handler(event, ...args);
				default:
					throw new Error("Session window scope mismatch");
			}
		});
		sessionChannels.push(channel);
	}

	const teardownWorkbench = registerSessionWorkbenchIpc(webContents, (id) => runtime.getSessionPath(id));
	const goalController = new DesktopGoalController(runtime);
	const pluginRuntimeSource = getDesktopCodingAgentPluginRuntimeSource();
	const conversationService = getDesktopConversationService();
	const questionBroker = getDesktopUserQuestionBroker();
	const mcpElicitationBroker = getDesktopMcpElicitationBroker();
	const mcpTaskRegistry = getDesktopMcpTaskRegistry();
	const mcpTaskCoordinator = getDesktopMcpTaskCoordinator();
	const mcpAppRegistry = getDesktopMcpAppRegistry();
	const sandboxAuthorizationBroker = getDesktopSandboxAuthorizationBroker();
	const unsubscribeConversationListChanged = onConversationListChanged((event) => {
		broadcastToAllWindows(CHANNELS.SESSIONS_CHANGED, event);
	});
	const subscriptions = new WindowSubscriptions();
	const subscriptionSessions = new Map<string, string>();
	const questionMap = new Map<string, (result: CodingAgentQuestionResult) => void>();
	const mcpElicitationMap = new Map<string, (result: DesktopMcpElicitationResponse) => void>();
	const sandboxGrantMap = new Map<string, (decision: CodingAgentSandboxAuthorizationDecision) => void>();
	const pluginToolMap = new Map<string, (result: unknown) => void>();
	const pluginToolRendererHost = new PluginToolRendererHostLifecycle();
	const pluginHookMap = new Map<string, (result: unknown) => void>();
	const pluginContinuationMap = new Map<string, (result: unknown) => void>();
	const pluginSystemPromptMap = new Map<string, (result: unknown) => void>();
	/** Track session cwd for debug file writing */
	const sessionCwdMap = new Map<string, string>();
	/** Track debug request sequence per session */
	const debugSeqMap = new Map<string, number>();
	/** Track turn start time per session for duration calculation */
	const turnStartMap = new Map<string, number>();
	const interactiveResidency = new InteractiveSessionResidencyTracker();
	/**
	 * ADR-0002: 交互式 session 的常驻通知订阅（独立于渲染端视图订阅，不随
	 * 切换 session 销毁）。只有经本 IPC CHANNELS.CREATE 创建的 session 才会挂，
	 * 故天然只覆盖交互式 session（批量/定时任务直接调 runtime.createSession）。
	 */
	const notificationSubs = new Map<string, () => void>();

	/** 给某交互式 session 挂常驻通知订阅；已挂则跳过。 */
	const attachNotificationSub = (sessionId: string, cwd: string): void => {
		if (notificationSubs.has(sessionId)) return;
		// 逐轮跟踪终结状态：message.final 带 stopReason，error 事件、aborted
		// lifecycle 各自独立。agent_end 时按累积状态判定该不该通知。
		let lastStopReason: string | undefined;
		let aborted = false;
		const unsubscribe = runtime.subscribe(sessionId, (ev: SessionEvent) => {
			if (ev.type === "message.final") {
				const sr = (ev.message as unknown as { stopReason?: unknown }).stopReason;
				if (typeof sr === "string") lastStopReason = sr;
			} else if (ev.channel === "assistant" && (ev.type === "done" || ev.type === "error")) {
				lastStopReason = ev.type === "done" ? ev.message.stopReason : "error";
			} else if (ev.channel !== "assistant" && ev.type === "error") {
				lastStopReason = "error";
			} else if (ev.type === "session.lifecycle") {
				if (ev.phase === "aborted") {
					aborted = true;
				} else if (ev.phase === "agent_end") {
					const wasAborted = aborted || lastStopReason === "aborted";
					const outcome = lastStopReason === "error" ? "error" : "completed";
					const sessionPath = runtime.getSessionPath(sessionId);
					lastStopReason = undefined;
					aborted = false;
					// 中断不通知；正常完成 / 出错才通知（见 CONTEXT.md「agent 完成通知」）。
					if (!wasAborted && sessionPath) {
						void notify({ type: "agent-turn-complete", sessionPath, cwd, outcome });
					}
				}
			}
		});
		notificationSubs.set(sessionId, unsubscribe);
	};

	/** 释放某 session 的常驻通知订阅。 */
	const detachNotificationSub = (sessionId: string): void => {
		const unsubscribe = notificationSubs.get(sessionId);
		if (unsubscribe) {
			unsubscribe();
			notificationSubs.delete(sessionId);
		}
	};

	const forgetInteractiveSession = (sessionId: string): void => {
		interactiveResidency.forget(sessionId);
		sessionCwdMap.delete(sessionId);
		debugSeqMap.delete(sessionId);
		turnStartMap.delete(sessionId);
		detachNotificationSub(sessionId);
		stopMonitoringRuntimeSession(sessionId);
	};

	const disposeInteractiveSession = async (sessionId: string): Promise<void> => {
		if (
			[...subscriptionSessions.values()].includes(sessionId) ||
			conversationService.isRestoringSessionTurnFiles(sessionId) ||
			getProjectCollaborationService().isSessionEngaged(sessionId)
		)
			return;
		if (runtime.getSessionPath(sessionId) && runtime.getState(sessionId).isStreaming) return;
		await getProjectCollaborationService().unregisterSession(sessionId);
		await runtime.disposeSession(sessionId);
		conversationService.releaseSessionWorkbench(sessionId);
		forgetInteractiveSession(sessionId);
	};

	let residencyReconciling = false;
	let residencyRequested = false;
	const scheduleIdleInteractiveSessionReconcile = (): void => {
		if (residencyReconciling) {
			residencyRequested = true;
			return;
		}
		residencyReconciling = true;
		const runningIds = collectRunningInteractiveSessionIds(
			interactiveResidency.trackedIds(),
			(sessionId) => runtime.getSessionPath(sessionId),
			runtime.getRunningSessionPaths(),
		);
		for (const sessionId of subscriptionSessions.values()) runningIds.add(sessionId);
		for (const sessionId of interactiveResidency.trackedIds())
			if (getProjectCollaborationService().isSessionEngaged(sessionId)) runningIds.add(sessionId);
		void reconcileIdleInteractiveSessions({
			tracker: interactiveResidency,
			runningIds,
			dispose: disposeInteractiveSession,
			onDisposeError: (sessionId, error) => {
				sessionLog.warn("idle interactive session dispose failed", sessionId, error);
			},
		})
			.catch((error) => sessionLog.warn("idle session reconciliation failed", error))
			.finally(() => {
				residencyReconciling = false;
				if (residencyRequested) {
					residencyRequested = false;
					scheduleIdleInteractiveSessionReconcile();
				}
			});
	};

	const unsubscribeSessionOpened = conversationService.onSessionOpened((session) => {
		interactiveResidency.touch(session.sessionId);
		sessionCwdMap.set(session.sessionId, session.cwd);
		scheduleIdleInteractiveSessionReconcile();
	});
	const unsubscribeCollaborationResidency = getProjectCollaborationService().onChanged(() =>
		scheduleIdleInteractiveSessionReconcile(),
	);

	const CANCELLED_QUESTION: CodingAgentQuestionResult = { cancelled: true, answers: [] };

	// ask_user_question 后端：把请求送到渲染端「问答面板」，阻塞等用户提交/取消。
	// 镜像 confirm 的 requestId map 模式；abort（中断/窗口销毁）一律视为取消。
	const questionHandler = (
		request: CodingAgentQuestionFunctionRequest,
		signal?: AbortSignal,
	): Promise<CodingAgentQuestionResult> => {
		if (webContents.isDestroyed()) return Promise.resolve(CANCELLED_QUESTION);
		return new Promise<CodingAgentQuestionResult>((resolve) => {
			const sessionPath = runtime.getSessionPath(request.sessionId);
			const finish = (result: CodingAgentQuestionResult): void => {
				questionMap.delete(request.requestId);
				if (signal) signal.removeEventListener("abort", onAbort);
				// 问答结束（提交/取消/中断）后清掉「待答」标记并广播。
				if (sessionPath) setPendingQuestion(sessionPath, false);
				resolve(result);
			};
			const onAbort = (): void => finish(CANCELLED_QUESTION);
			if (signal?.aborted) {
				resolve(CANCELLED_QUESTION);
				return;
			}
			if (signal) signal.addEventListener("abort", onAbort, { once: true });
			questionMap.set(request.requestId, finish);
			webContents.send(CHANNELS.QUESTION_REQUEST, request);
			// 广播「待答」给所有窗口（侧栏 + 快捷面板）。
			if (sessionPath) setPendingQuestion(sessionPath, true);
			// 同时发系统通知「有问题待确认」（点击跳转该 session）；前台看着该 session 时自动抑制。
			const cwd = sessionCwdMap.get(request.sessionId);
			if (sessionPath && cwd) {
				void notify({ type: "agent-question-pending", sessionPath, cwd });
			}
		});
	};

	// 提问用户面板不再是用户开关：问答 handler 恒注入（能力始终在）。是否向 agent 暴露
	// ask_user_question 改由该工具的 scope_use（仅 conversation/project 场景）决定。
	const unregisterInteractiveQuestionHandler = questionBroker.setInteractiveHandler(questionHandler);
	const unregisterQuestionResolved = questionBroker.onQuestionResolved((event) => {
		if (webContents.isDestroyed()) return;
		try {
			webContents.send(CHANNELS.QUESTION_RESOLVED, event);
		} catch {
			// Renderer may be between render-process-gone and reload; snapshot sync will recover.
		}
	});

	// exit_plan_mode 后端：审批的挂起与应答由 broker 拥有，这里只把它接到本窗口。
	// 计划等待审批与「有问题待回答」对用户是同一件事——会话在等你，复用同一个待办标记与通知。
	const planReviewBroker = getDesktopPlanReviewBroker();
	const unregisterPlanReviewPresenter = planReviewBroker.setPresenter({
		present: (request) => {
			if (webContents.isDestroyed()) {
				planReviewBroker.respond(request.requestId, undefined);
				return;
			}
			webContents.send(CHANNELS.PLAN_REVIEW_REQUEST, request);
			const sessionPath = runtime.getSessionPath(request.sessionId);
			const cwd = sessionCwdMap.get(request.sessionId);
			if (sessionPath) setPendingQuestion(sessionPath, true);
			if (sessionPath && cwd) void notify({ type: "agent-question-pending", sessionPath, cwd });
		},
		resolved: (event) => {
			const sessionPath = runtime.getSessionPath(event.sessionId);
			if (sessionPath) setPendingQuestion(sessionPath, false);
			if (!webContents.isDestroyed()) webContents.send(CHANNELS.PLAN_REVIEW_RESOLVED, event);
		},
	});

	const unregisterMcpElicitationHandler = mcpElicitationBroker.setInteractiveHandler((request, signal) => {
		if (webContents.isDestroyed()) return Promise.resolve({ action: "cancel" });
		return new Promise<DesktopMcpElicitationResponse>((resolve) => {
			const finish = (result: DesktopMcpElicitationResponse): void => {
				mcpElicitationMap.delete(request.requestId);
				signal?.removeEventListener("abort", onAbort);
				resolve(result);
			};
			const onAbort = (): void => finish({ action: "cancel" });
			if (signal?.aborted) {
				resolve({ action: "cancel" });
				return;
			}
			signal?.addEventListener("abort", onAbort, { once: true });
			mcpElicitationMap.set(request.requestId, finish);
			webContents.send(CHANNELS.MCP_ELICITATION_REQUEST, request);
		});
	});
	const unregisterMcpElicitationResolved = mcpElicitationBroker.onResolved((event) => {
		if (!webContents.isDestroyed()) webContents.send(CHANNELS.MCP_ELICITATION_RESOLVED, event);
	});
	const unregisterMcpTasksChanged = mcpTaskRegistry.onChanged((event) => {
		if (!webContents.isDestroyed()) webContents.send(CHANNELS.MCP_TASKS_CHANGED, event);
	});

	const sandboxAuthorizationHandler = (
		request: CodingAgentSandboxAuthorizationFunctionRequest,
		signal?: AbortSignal,
	): Promise<CodingAgentSandboxAuthorizationDecision> => {
		if (webContents.isDestroyed()) return Promise.resolve("deny");
		return new Promise<CodingAgentSandboxAuthorizationDecision>((resolve) => {
			const finish = (decision: CodingAgentSandboxAuthorizationDecision): void => {
				sandboxGrantMap.delete(request.requestId);
				if (signal) signal.removeEventListener("abort", onAbort);
				resolve(decision);
			};
			const onAbort = (): void => {
				finish("deny");
				if (webContents.isDestroyed()) return;
				try {
					webContents.send(CHANNELS.SANDBOX_GRANT_RESOLVED, {
						requestId: request.requestId,
						sessionId: request.sessionId,
					});
				} catch {
					// The request is already closed even if the renderer exited during delivery.
				}
			};
			if (signal?.aborted) {
				resolve("deny");
				return;
			}
			if (signal) signal.addEventListener("abort", onAbort, { once: true });
			sandboxGrantMap.set(request.requestId, finish);
			webContents.send(CHANNELS.SANDBOX_GRANT_REQUEST, request);
		});
	};
	const unregisterSandboxAuthorizationHandler =
		sandboxAuthorizationBroker.setInteractiveHandler(sandboxAuthorizationHandler);

	handleSession(CHANNELS.PLUGIN_HOST_READY, (event) => {
		if (event.sender !== webContents) return;
		pluginToolRendererHost.markReady();
	});

	pluginRuntimeSource.setToolInvoker((request: AgentPluginToolInvocation, signal?: AbortSignal) => {
		if (webContents.isDestroyed()) {
			return Promise.reject(new Error("Plugin host renderer is unavailable"));
		}
		const rejection = pluginAgentContributionService.readHandlerInvocationRejection(
			"tool",
			request.pluginId,
			request.handlerId,
			request.activationId,
		);
		if (rejection) return Promise.reject(new Error(rejection));
		return new Promise<AgentPluginHandlerResult<unknown>>((resolve, reject) => {
			const requestId = randomUUID();
			let releaseRendererLease: (() => void) | undefined;
			const cleanup = (): void => {
				pluginToolMap.delete(requestId);
				releaseRendererLease?.();
				releaseRendererLease = undefined;
				if (signal) signal.removeEventListener("abort", onAbort);
			};
			const rejectInvocation = (error: Error): void => {
				cleanup();
				reject(error);
			};
			const finish = (result: unknown): void => {
				cleanup();
				if (typeof result === "object" && result !== null && "error" in result) {
					reject(new Error(String((result as { error?: unknown }).error ?? "Plugin tool failed")));
					return;
				}
				const currentRejection = pluginAgentContributionService.readHandlerInvocationRejection(
					"tool",
					request.pluginId,
					request.handlerId,
					request.activationId,
				);
				if (currentRejection) {
					reject(new Error(currentRejection));
					return;
				}
				const plugin = listPlugins().find((candidate) => candidate.id === request.pluginId);
				if (!plugin) {
					reject(new Error(`Plugin not found: ${request.pluginId}`));
					return;
				}
				const effects = tryNormalizeDynamicSystemPromptOperations(
					plugin,
					(result as { effects?: unknown }).effects ?? [],
				);
				if (!effects.ok) {
					reject(effects.error);
					return;
				}
				resolve({
					value: (result as { value?: unknown })?.value,
					effects: effects.value,
				});
			};
			const onAbort = (): void => {
				rejectInvocation(
					signal?.reason instanceof Error ? signal.reason : new Error("Plugin tool invocation was aborted"),
				);
			};
			if (signal?.aborted) {
				rejectInvocation(
					signal.reason instanceof Error ? signal.reason : new Error("Plugin tool invocation was aborted"),
				);
				return;
			}
			const rendererLease = pluginToolRendererHost.acquire(rejectInvocation);
			if (!rendererLease.ok) {
				rejectInvocation(rendererLease.error);
				return;
			}
			releaseRendererLease = rendererLease.release;
			if (signal) signal.addEventListener("abort", onAbort, { once: true });
			pluginToolMap.set(requestId, finish);
			try {
				webContents.send(CHANNELS.PLUGIN_TOOL_REQUEST, {
					...request,
					requestId,
				});
			} catch (error) {
				rejectInvocation(error instanceof Error ? error : new Error(String(error)));
			}
		});
	});

	setDesktopPluginHookInvoker((request, signal?: AbortSignal) => {
		if (webContents.isDestroyed()) return Promise.resolve(undefined);
		const rejection = pluginAgentContributionService.readHookInvocationRejection(
			request.pluginId,
			request.handlerId,
			request.activationId,
		);
		if (rejection) return Promise.reject(new Error(rejection));
		return new Promise<unknown>((resolve, reject) => {
			const requestId = randomUUID();
			const finish = (result: unknown): void => {
				pluginHookMap.delete(requestId);
				if (signal) signal.removeEventListener("abort", onAbort);
				if (typeof result === "object" && result !== null && "error" in result) {
					reject(new Error(String((result as { error?: unknown }).error ?? "Plugin hook failed")));
					return;
				}
				const currentRejection = pluginAgentContributionService.readHookInvocationRejection(
					request.pluginId,
					request.handlerId,
					request.activationId,
				);
				if (currentRejection) {
					reject(new Error(currentRejection));
					return;
				}
				resolve((result as { value?: unknown })?.value);
			};
			const onAbort = (): void => {
				pluginHookMap.delete(requestId);
				reject(new Error("Plugin hook invocation was aborted"));
			};
			if (signal?.aborted) {
				reject(new Error("Plugin hook invocation was aborted"));
				return;
			}
			if (signal) signal.addEventListener("abort", onAbort, { once: true });
			pluginHookMap.set(requestId, finish);
			webContents.send(CHANNELS.PLUGIN_HOOK_REQUEST, {
				...request,
				requestId,
			});
		});
	});

	pluginRuntimeSource.setContinuationInvoker((request: AgentPluginContinuationInvocation, signal?: AbortSignal) => {
		if (webContents.isDestroyed()) return Promise.resolve({ value: null, effects: [] });
		const rejection = pluginAgentContributionService.readHandlerInvocationRejection(
			"continuation",
			request.pluginId,
			request.handlerId,
			request.activationId,
		);
		if (rejection) return Promise.reject(new Error(rejection));
		return new Promise<AgentPluginHandlerResult<AgentPluginContinuationResult | null>>((resolve, reject) => {
			const requestId = randomUUID();
			const finish = (result: unknown): void => {
				pluginContinuationMap.delete(requestId);
				if (signal) signal.removeEventListener("abort", onAbort);
				if (typeof result === "object" && result !== null && "error" in result) {
					reject(new Error(String((result as { error?: unknown }).error ?? "Plugin continuation failed")));
					return;
				}
				const value = (result as { value?: unknown })?.value;
				const currentRejection = pluginAgentContributionService.readHandlerInvocationRejection(
					"continuation",
					request.pluginId,
					request.handlerId,
					request.activationId,
				);
				if (currentRejection) {
					reject(new Error(currentRejection));
					return;
				}
				const plugin = listPlugins().find((item) => item.id === request.pluginId);
				if (!plugin) {
					reject(new Error(`Plugin not found: ${request.pluginId}`));
					return;
				}
				const effects = tryNormalizeDynamicSystemPromptOperations(
					plugin,
					(result as { effects?: unknown }).effects ?? [],
				);
				if (!effects.ok) {
					reject(effects.error);
					return;
				}
				if (value === null || value === undefined) {
					resolve({ value: null, effects: effects.value });
					return;
				}
				if (typeof value !== "object" || typeof (value as { text?: unknown }).text !== "string") {
					reject(new Error("Plugin continuation returned an invalid result"));
					return;
				}
				const candidate = value as { text: string; idempotencyKey?: unknown };
				resolve({
					value: {
						text: candidate.text,
						idempotencyKey: typeof candidate.idempotencyKey === "string" ? candidate.idempotencyKey : undefined,
					},
					effects: effects.value,
				});
			};
			const onAbort = (): void => {
				pluginContinuationMap.delete(requestId);
				resolve({ value: null, effects: [] });
			};
			if (signal?.aborted) {
				resolve({ value: null, effects: [] });
				return;
			}
			if (signal) signal.addEventListener("abort", onAbort, { once: true });
			pluginContinuationMap.set(requestId, finish);
			webContents.send(CHANNELS.PLUGIN_CONTINUATION_REQUEST, {
				...request,
				requestId,
			});
		});
	});

	pluginRuntimeSource.setSystemPromptInvoker((request: AgentPluginSystemPromptInvocation, signal?: AbortSignal) => {
		if (webContents.isDestroyed()) {
			pluginLog.warn("[plugin-system-prompt] invocation skipped: renderer destroyed", {
				pluginId: request.pluginId,
				providerId: request.providerId,
				sessionId: request.session.id,
				runIndex: request.runtime.runIndex,
			});
			return Promise.resolve([]);
		}
		const rejection = pluginAgentContributionService.readHandlerInvocationRejection(
			"system-prompt",
			request.pluginId,
			request.handlerId,
			request.activationId,
		);
		if (rejection) return Promise.reject(new Error(rejection));
		return new Promise((resolve, reject) => {
			const requestId = randomUUID();
			const finish = (result: unknown): void => {
				pluginSystemPromptMap.delete(requestId);
				if (signal) signal.removeEventListener("abort", onAbort);
				if (typeof result === "object" && result !== null && "error" in result) {
					pluginLog.warn("[plugin-system-prompt] renderer handler failed", {
						requestId,
						pluginId: request.pluginId,
						providerId: request.providerId,
						error: String((result as { error?: unknown }).error ?? "Plugin system prompt failed"),
					});
					reject(new Error(String((result as { error?: unknown }).error ?? "Plugin system prompt failed")));
					return;
				}
				const currentRejection = pluginAgentContributionService.readHandlerInvocationRejection(
					"system-prompt",
					request.pluginId,
					request.handlerId,
					request.activationId,
				);
				if (currentRejection) {
					reject(new Error(currentRejection));
					return;
				}
				const plugin = listPlugins().find((candidate) => candidate.id === request.pluginId);
				if (!plugin) {
					reject(new Error(`Plugin not found: ${request.pluginId}`));
					return;
				}
				const operations = tryNormalizeDynamicSystemPromptOperations(
					plugin,
					(result as { value?: unknown })?.value,
				);
				if (!operations.ok) {
					reject(operations.error);
					return;
				}
				pluginLog.debug("[plugin-system-prompt] operations normalized", {
					requestId,
					pluginId: request.pluginId,
					providerId: request.providerId,
					operationTypes: operations.value.map((operation) => operation.type),
				});
				resolve(operations.value);
			};
			const onAbort = (): void => {
				pluginSystemPromptMap.delete(requestId);
				reject(new Error("Plugin system prompt invocation was aborted"));
			};
			if (signal?.aborted) {
				reject(new Error("Plugin system prompt invocation was aborted"));
				return;
			}
			if (signal) signal.addEventListener("abort", onAbort, { once: true });
			pluginSystemPromptMap.set(requestId, finish);
			pluginLog.debug("[plugin-system-prompt] sending renderer request", {
				requestId,
				pluginId: request.pluginId,
				providerId: request.providerId,
				handlerId: request.handlerId,
				sessionId: request.session.id,
				runIndex: request.runtime.runIndex,
				messageCount: request.conversation.messageCount,
			});
			const plugin = listPlugins().find((candidate) => candidate.id === request.pluginId);
			if (!plugin) {
				pluginSystemPromptMap.delete(requestId);
				reject(new Error(`Plugin not found: ${request.pluginId}`));
				return;
			}
			const filteredRequest = filterSystemPromptInvocationForPlugin(plugin, request);
			webContents.send(CHANNELS.PLUGIN_SYSTEM_PROMPT_REQUEST, {
				...filteredRequest,
				requestId,
			});
		});
	});

	handleSession(
		CHANNELS.CREATE,
		async (event, config: DesktopCodingAgentSessionConfig | undefined, kind: unknown, rawTraceContext: unknown) => {
			assertSessionKind(kind);
			assertExecutionMode(config?.executionMode);
			if (process.platform === "win32" && config && config.executionMode === "sandbox") {
				config.executionMode = "full-access";
			}
			const binding = sessionWindowTargets.get(event.sender);
			const traceContext = parseSessionTraceContext(rawTraceContext);
			const result = await conversationService
				.createSession(config, kind, "interactive", traceContext)
				.catch((error: unknown) => {
					// Electron serializes Error.message, but stringifies plain RuntimeFailure objects.
					if (isSessionError(error)) throw new Error(error.message, { cause: error });
					throw error;
				});
			const effectiveCwd = result.cwd;
			if (event.sender !== webContents) {
				// The host may migrate a legacy session and resolve a managed worktree at resume time.
				const target = sessionWindowTarget(event.sender);
				if (target !== binding) throw new Error("Session window scope mismatch");
				target.sessionPath = result.sessionPath;
				target.runtimeId = result.sessionId;
				target.workspaceCwd = effectiveCwd;
			}
			interactiveResidency.touch(result.sessionId);
			if (effectiveCwd) {
				sessionCwdMap.set(result.sessionId, effectiveCwd);
			}
			// ADR-0002: 经本通道创建的即交互式 session，挂常驻通知订阅。
			attachNotificationSub(result.sessionId, effectiveCwd);
			scheduleIdleInteractiveSessionReconcile();
			// ADR-0007: 把实际 cwd（可能是「对话」per-session 子目录）返回给渲染端，
			// 否则 activeSession.cwd 仍是用户传入的项目根，ActivityPanel 文件树会
			// 落到项目根、看到其他 session 的子目录。
			return {
				sessionId: result.sessionId,
				sessionPath: result.sessionPath,
				cwd: effectiveCwd,
				...(result.listCwd !== effectiveCwd ? { listCwd: result.listCwd } : {}),
				// 回传生效的 Agent 绑定：新建时是渲染层自己传的，恢复时是主进程读回的，
				// 渲染层据此在消息列表上展示该 Agent 的头像与昵称。
				...(result.agentProfileId ? { agentProfileId: result.agentProfileId } : {}),
			};
		},
	);

	handleSession(CHANNELS.LIST_PROJECTS, async () => {
		return listRuntimeSessionProjects();
	});

	handleSession(CHANNELS.LIST_SESSIONS, async (_event, cwd: unknown) => {
		assertNonEmptyString(cwd, "cwd");
		return listSessionHistory(cwd);
	});

	handleSession(CHANNELS.MIGRATION_EXPORT, async (event, rawRequest: unknown) => {
		if (!rawRequest || typeof rawRequest !== "object" || Array.isArray(rawRequest)) {
			throw new TypeError("Invalid migration export request");
		}
		const request = rawRequest as {
			sessionIds?: unknown;
			passphrase?: unknown;
			cwd?: unknown;
			scopes?: unknown;
		};
		if (!Array.isArray(request.sessionIds) || request.sessionIds.length === 0 || request.sessionIds.length > 20_000) {
			throw new TypeError("Choose one or more conversations to export");
		}
		if (request.sessionIds.some((id) => typeof id !== "string" || id.length === 0)) {
			throw new TypeError("Invalid conversation selection");
		}
		if (new Set(request.sessionIds).size !== request.sessionIds.length) {
			throw new TypeError("Conversation selection contains duplicates");
		}
		assertNonEmptyString(request.passphrase, "passphrase");
		const scopes = Array.isArray(request.scopes)
			? request.scopes.map((scope) => {
					if (!scope || typeof scope !== "object") throw new TypeError("Invalid migration export scope");
					const value = scope as { cwd?: unknown; sessionIds?: unknown };
					assertNonEmptyString(value.cwd, "scope.cwd");
					if (!Array.isArray(value.sessionIds) || value.sessionIds.some((id) => typeof id !== "string")) {
						throw new TypeError("Invalid migration export scope session ids");
					}
					return { cwd: value.cwd, sessionIds: value.sessionIds as string[] };
				})
			: [
					{
						cwd: request.cwd === undefined ? DEFAULT_CONVERSATION_CWD : (request.cwd as string),
						sessionIds: request.sessionIds as string[],
					},
				];
		const selected = (
			await Promise.all(
				scopes.map(async ({ cwd, sessionIds }) => {
					assertNonEmptyString(cwd, "cwd");
					const sessions = await listSessionHistory(cwd);
					const selectedIds = new Set(sessionIds);
					const matches = sessions.filter((session) => selectedIds.has(session.id));
					if (matches.length !== selectedIds.size || matches.some((session) => !session.access.readHistory)) {
						throw new Error("Some selected conversations are unavailable for export");
					}
					return matches;
				}),
			)
		).flat();
		const requestedCount = scopes.reduce((total, scope) => total + scope.sessionIds.length, 0);
		if (
			selected.length !== requestedCount ||
			new Set(selected.map((session) => session.path)).size !== selected.length
		) {
			throw new Error("Some selected conversations are unavailable for export");
		}
		const historyByPath = new Map(
			selected.map((session) => [session.path, runtime.readSessionHistoryFromFile(resolve(session.path)).history]),
		);
		const archive = await buildDesktopSessionMigrationArchive(selected, historyByPath);
		const plaintext = Buffer.from(JSON.stringify(archive), "utf8");
		let encrypted: Buffer | undefined;
		try {
			if (plaintext.byteLength > SESSION_MIGRATION_MAX_BYTES) throw new Error("Migration archive is too large");
			encrypted = encryptSessionMigrationArchive(plaintext, request.passphrase);
		} finally {
			plaintext.fill(0);
		}
		const saveOptions = {
			defaultPath: "567-agent-conversations.567backup",
			filters: [{ name: "567 Agent backup", extensions: ["567backup"] }],
		};
		const parent = BrowserWindow.fromWebContents(event.sender);
		const result = parent
			? await dialog.showSaveDialog(parent, saveOptions)
			: await dialog.showSaveDialog(saveOptions);
		if (result.canceled || !result.filePath) {
			encrypted?.fill(0);
			return { canceled: true };
		}
		const destination = resolve(result.filePath);
		const temporaryPath = `${destination}.${randomUUID()}.tmp`;
		try {
			await writeFile(temporaryPath, encrypted!, { flag: "wx", mode: 0o600 });
			await rename(temporaryPath, destination);
		} catch (error) {
			await rm(temporaryPath, { force: true }).catch(() => undefined);
			throw error;
		} finally {
			encrypted?.fill(0);
		}
		return { canceled: false, sessionCount: selected.length };
	});

	handleSession(CHANNELS.MIGRATION_IMPORT, async (event, passphrase: unknown) => {
		assertNonEmptyString(passphrase, "passphrase");
		const openOptions: OpenDialogOptions = {
			properties: ["openFile"],
			filters: [{ name: "567 Agent backup", extensions: ["567backup"] }],
		};
		const parent = BrowserWindow.fromWebContents(event.sender);
		const result = parent
			? await dialog.showOpenDialog(parent, openOptions)
			: await dialog.showOpenDialog(openOptions);
		if (result.canceled || result.filePaths.length === 0) return { canceled: true };
		const sourcePath = result.filePaths[0];
		if (!sourcePath) return { canceled: true };
		const sourceStat = await stat(sourcePath);
		if (!sourceStat.isFile() || sourceStat.size > SESSION_MIGRATION_MAX_BYTES) {
			throw new Error("Migration backup is too large or is not a regular file");
		}
		const encrypted = await readFile(sourcePath);
		let plaintext: Buffer | undefined;
		try {
			plaintext = decryptSessionMigrationArchive(encrypted, passphrase);
			const archive = parseSessionMigrationArchive(plaintext);
			const imported = await conversationService.importSessionMigrationArchive(archive, DEFAULT_CONVERSATION_CWD);
			return { canceled: false, ...imported };
		} finally {
			encrypted.fill(0);
			plaintext?.fill(0);
		}
	});

	handleSession(SESSION_SEARCH_CHANNELS.start, (event, requestId: unknown, request: unknown) => {
		desktopSessionSearch.start(event.sender, requestId, request);
	});
	handleSession(SESSION_SEARCH_CHANNELS.cancel, (event, requestId: unknown) => {
		desktopSessionSearch.cancel(event.sender, requestId);
	});

	handleSession(CHANNELS.PROMPT, async (event, sessionId: unknown, request: unknown, rawTraceContext: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		interactiveResidency.touch(sessionId);
		const traceContext = parseSessionTraceContext(rawTraceContext);
		const prompt = parseInteractivePrompt(request);
		const req = prompt.request;
		sessionLog.info(
			`prompt session=${sessionId} textLength=${req.text.length} images=${req.images?.length ?? 0} streamingBehavior=${req.streamingBehavior ?? "default"}`,
			traceContext ? { interactionId: traceContext.interactionId } : undefined,
		);
		pluginLog.debug("session prompt plugin snapshot", {
			sessionId,
			...summarizeAgentPluginRuntimeConfig(pluginAgentContributionService.buildRuntimeConfig()),
		});
		return runWithOfficeSelection(event.sender, sessionId, prompt, () =>
			conversationService.promptInteractiveSession(sessionId, req, sessionCwdMap.get(sessionId)),
		);
	});

	handleSession(CHANNELS.CONTINUE, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		await conversationService.continueInteractiveSession(sessionId);
	});

	handleSession(CHANNELS.ABORT, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		// Stopping is unconditional: the turn comes down together with the work it
		// spawned. Subagents and background commands outlive the turn by design, so
		// cancelling the turn alone would leave workflows running behind the button.
		await Promise.allSettled([
			getProjectCollaborationService().stopSession(sessionId),
			runtime.abort(sessionId),
			stopSessionBackgroundWork(runtime, sessionId),
		]);
	});

	// 输入队列管理（ADR-0060）：薄桥接，能力全部在 RuntimeHost。
	handleSession(CHANNELS.QUEUE_STATE, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return runtime.getQueueState(sessionId);
	});
	handleSession(CHANNELS.QUEUE_CONTEXT_COMPACTION, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return conversationService.withManagedSessionOperation(sessionId, async () =>
			runtime.queueSessionContextCompaction(sessionId),
		);
	});
	handleSession(CHANNELS.QUEUE_REMOVE, async (_event, sessionId: unknown, itemId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(itemId, "itemId");
		return runtime.removeQueuedMessage(sessionId, itemId);
	});
	handleSession(CHANNELS.QUEUE_REORDER, async (_event, sessionId: unknown, itemIds: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		if (!Array.isArray(itemIds) || itemIds.some((id) => typeof id !== "string" || id.length === 0)) {
			throw new Error("itemIds must be a non-empty-string array");
		}
		runtime.reorderQueuedMessages(sessionId, itemIds as string[]);
	});
	handleSession(CHANNELS.QUEUE_SEND_NOW, async (_event, sessionId: unknown, itemId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(itemId, "itemId");
		return conversationService.runInteractiveOperation(sessionId, () =>
			runtime.sendQueuedMessageNow(sessionId, itemId),
		);
	});
	handleSession(CHANNELS.QUEUE_RESUME, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		await conversationService.runInteractiveOperation(sessionId, () => runtime.resumeQueue(sessionId));
	});
	handleSession(CHANNELS.QUEUE_CLEAR, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		runtime.clearQueue(sessionId);
	});

	handleSession(CHANNELS.CLEAR_TODOS, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return runtime.invokeSessionExtension(sessionId, CODING_AGENT_TODO_CLEAR, undefined);
	});

	handleSession(CHANNELS.UPDATE_SETTINGS, async (_event, sessionId: unknown, partialSettings: SettingsPatch) => {
		assertNonEmptyString(sessionId, "sessionId");
		if (partialSettings.modelKey !== undefined) {
			assertNonEmptyString(partialSettings.modelKey, "modelKey");
			conversationService.assertPromptModel(sessionId, partialSettings.modelKey);
		}
		await runtime.updateSettings(sessionId, partialSettings);
	});
	handleSession(CHANNELS.SET_EXECUTION_MODE, async (_event, sessionId: unknown, mode: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertExecutionMode(mode);
		await assertSandboxAvailableForMode(mode as SessionExecutionMode, resolveDefaultExecutionMode);
		await runtime.setExecutionMode(sessionId, mode as SessionExecutionMode);
	});

	handleSession(CHANNELS.SET_GLOBAL_EXECUTION_MODE, async (_event, mode: unknown) => {
		assertExecutionMode(mode);
		await assertSandboxAvailableForMode(mode as SessionExecutionMode, resolveDefaultExecutionMode);
		await updateDesktopConfig((settings) => ({ ...settings, defaultExecutionMode: mode as SessionExecutionMode }));
	});

	// 只更新「新会话默认工作模式」。工作模式在会话创建时固化、会话内不可变，
	// 因此这里不重建任何活跃 session 的插件配置，也不重载 renderer 插件清单
	// （模式已不再排除任何插件，重建出来的是同一份配置）。
	// 广播仅用于各窗口新会话页 toggle 的显示同步。
	handleSession(CHANNELS.SET_GLOBAL_AGENT_MODE, async (_event, mode: unknown) => {
		const next = isAgentMode(mode) ? mode : DEFAULT_AGENT_MODE;
		await updateDesktopConfig((settings) => ({ ...settings, defaultAgentMode: next }));
		for (const win of BrowserWindow.getAllWindows()) {
			win.webContents.send(CHANNELS.AGENT_MODE_CHANGED, next);
		}
	});

	handleSession(CHANNELS.SET_GLOBAL_THINKING, (_event, level: unknown) => {
		assertNonEmptyString(level, "level");
		// Broadcast to all open sessions
		runtime.updateGlobalThinkingLevel(level as any);
		// Persist to settings.json
		updateSettings((settings) => {
			settings.defaultThinkingLevel = level;
		});
	});

	handleSession(CHANNELS.GET_GLOBAL_THINKING, () => {
		const settings = readSettings();
		return (settings.defaultThinkingLevel as string) ?? "off";
	});

	// 个性化人设清单：唯一来源是 coding-agent 注册表，只下发 id/label/description，不含提示词正文。
	handleSession(CHANNELS.GET_PERSONAS, () => {
		return PERSONAS.map((p) => ({ id: p.id, label: p.label, description: p.description }));
	});

	// 工作模式注册表：唯一来源是 main/agent-modes 的 modes/*.md（ADR-0071），只下发
	// id/label/description/icon，不含提示词正文。renderer 的模式 toggle 据此遍历渲染，
	// 新增模式无需改任何 UI 代码。
	handleSession(CHANNELS.GET_AGENT_MODES, () => {
		return MODE_PROMPTS.map((m) => ({
			id: m.id,
			label: m.label,
			description: m.description,
			icon: m.icon,
			narration: m.narration,
		}));
	});

	// 个性化配置（人设 + 自定义指令）。仅写盘；运行中的 session 在下一轮 prompt 经
	// settingsManager.reloadPersonalizationSettings() 懒重建生效，无需重启或广播。
	handleSession(CHANNELS.GET_PERSONALIZATION, () => {
		const settings = readSettings();
		const p = settings.personalization as { personaId?: string; customPrompt?: string } | undefined;
		return {
			personaId: p?.personaId ?? DEFAULT_PERSONA_ID,
			customPrompt: p?.customPrompt ?? "",
		};
	});

	handleSession(CHANNELS.SET_PERSONALIZATION, (_event, input: unknown) => {
		if (typeof input !== "object" || input === null) {
			throw new Error("Invalid personalization payload");
		}
		const { personaId, customPrompt } = input as { personaId?: unknown; customPrompt?: unknown };
		if (typeof personaId !== "string" || !PERSONAS.some((p) => p.id === personaId)) {
			throw new Error("Invalid personaId");
		}
		if (typeof customPrompt !== "string") {
			throw new Error("Invalid customPrompt");
		}
		updateSettings((settings) => {
			settings.personalization = { personaId, customPrompt };
		});
	});

	handleSession(CHANNELS.GET_STATE, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		const state = runtime.getState(sessionId);
		const productState = runtime.invokeSessionExtensionSync(
			sessionId,
			CODING_AGENT_SESSION_PROFILE_STATE_READ,
			undefined,
		);
		return {
			...state,
			// 没有模型时恢复的旧会话挂的是占位模型：不交给界面，免得模型选择器把它当成一个可选的模型显示。
			model: isUnavailableModel(state.model) ? undefined : state.model,
			scenario: productState.scenario,
			...(productState.agentMode !== undefined ? { agentMode: productState.agentMode } : {}),
		};
	});

	handleSession(CHANNELS.GET_MESSAGES, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return runtime.getMessages(sessionId);
	});

	handleSession(CHANNELS.GET_FULL_HISTORY, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return runtime.getFullHistory(sessionId);
	});

	handleSession(CHANNELS.NAVIGATE_FOR_EDIT, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return runtime.navigateForEdit(sessionId, entryId);
	});

	handleSession(CHANNELS.SWITCH_BRANCH, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return runtime.switchBranch(sessionId, entryId);
	});

	handleSession(CHANNELS.DELETE_MESSAGE, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return runtime.deleteMessage(sessionId, entryId);
	});

	handleSession(CHANNELS.REPLACE_LAST_USER_MESSAGE, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return runtime.replaceLastUserMessage(sessionId, entryId);
	});

	handleSession(CHANNELS.FORK_SESSION, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return conversationService.withManagedSessionOperation(sessionId, () => runtime.forkSession(sessionId, entryId));
	});

	handleSession(CHANNELS.DELETE, async (_event, sessionPath: unknown) => {
		assertNonEmptyString(sessionPath, "sessionPath");
		await assertOrdinaryConversationPath(sessionPath);
		// ADR-0007: 「对话」项目下的 session cwd 是独立子目录；删除 session 时
		// 连带回收子目录里的产物。读 header 先取 cwd，再 delete，最后 rm 子目录。
		const cwdFromHeader = await readSessionCwdFromHeader(sessionPath);
		await runtime.deleteSession(sessionPath);
		try {
			getDesktopSessionDraftStore().deleteDraft(sessionPath);
		} catch {
			// Session deletion succeeded; draft cleanup failure is logged by the store.
		}
		notifyAutomationSessionsDeleted((path) => samePath(path, sessionPath));
		if (cwdFromHeader && isConversationSubCwd(cwdFromHeader)) {
			await rm(resolve(cwdFromHeader), { recursive: true, force: true }).catch((err) => {
				sessionLog.error("failed to remove conversation sub cwd", cwdFromHeader, err);
			});
		}
	});

	handleSession(CHANNELS.DELETE_ALL_FOR_CWD, async (_event, cwd: unknown) => {
		assertNonEmptyString(cwd, "cwd");
		return purgeProjectSessions(cwd, {
			listSessions: (target) => listSessionHistory(target),
			deleteSession: async (sessionPath) => {
				await runtime.deleteSession(sessionPath);
				try {
					getDesktopSessionDraftStore().deleteDraft(sessionPath);
				} catch {
					// Session deletion succeeded; draft cleanup failure is logged by the store.
				}
				notifyAutomationSessionsDeleted((path) => samePath(path, sessionPath));
			},
			// 分片目录是新会话的落点；`<项目>/.vetta/sessions` 是存量兼容位置，随项目目录
			// 一起消失，这里不重复处理（见 composition.resolveDesktopRuntimeSessionRoots）。
			resolveSessionDirs: (target) => [codingAgentSessionShardPath(target)],
			removeDirectory: (dir) => rm(dir, { recursive: true, force: true }),
			logError: (message, ...args) => sessionLog.error(message, ...args),
		});
	});

	handleSession(CHANNELS.RENAME, async (_event, sessionPath: unknown, name: unknown) => {
		assertNonEmptyString(sessionPath, "sessionPath");
		assertNonEmptyString(name, "name");
		await assertOrdinaryConversationPath(sessionPath);
		await runtime.renameSession(sessionPath, name);
	});

	handleSession(
		CHANNELS.AUTO_TITLE,
		async (_event, sessionId: unknown, userText: unknown, assistantText: unknown): Promise<string | null> => {
			assertNonEmptyString(sessionId, "sessionId");
			if (typeof userText !== "string" || typeof assistantText !== "string") {
				throw new Error("Invalid auto-title payload");
			}
			if (userText.trim().length === 0 && assistantText.trim().length === 0) return null;
			const title = await runtime.invokeSessionExtension(sessionId, CODING_AGENT_SESSION_TITLE_GENERATE, {
				userText,
				assistantText,
			});
			if (title) await runtime.renameSessionById(sessionId, title);
			return title;
		},
	);

	handleSession(
		CHANNELS.NEXT_PROMPT_SUGGESTIONS,
		async (_event, sessionId: unknown, conversation: unknown): Promise<string[]> => {
			assertNonEmptyString(sessionId, "sessionId");
			if (typeof conversation !== "string" || conversation.trim().length === 0) return [];
			return [
				...(await runtime.invokeSessionExtension(sessionId, CODING_AGENT_NEXT_PROMPT_SUGGESTIONS, {
					conversation,
				})),
			];
		},
	);

	handleSession(CHANNELS.DISPOSE, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		await disposeInteractiveSession(sessionId);
	});

	handleSession(CHANNELS.GET_SESSION_PATH, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return runtime.getSessionPath(sessionId);
	});

	handleSession(CHANNELS.LIST_RUNNING, () => [
		...new Set([
			...runtime.getRunningSessionPaths(),
			...agentTeamSessionService.getRunningCoordinationSessionPaths(),
		]),
	]);

	/**
	 * 当前有会话在跑的项目 cwd（去重）。
	 *
	 * 为什么不让调用方拿 LIST_RUNNING 的路径自己反推：会话文件默认落在
	 * `<agentDir>/sessions/--编码后的 cwd--/` 下，而那个编码把 `/`、`\`、`:` 全压成 `-`
	 * 且不可逆，`my-project` 与 `my/project` 会撞进同一个分片；`<cwd>/.vetta/sessions`
	 * 等别的布局也同时存在。唯一可靠的来源是会话头里的 cwd。
	 * 运行中的会话通常只有个位数，逐个读头的代价可以忽略。
	 */
	handleSession(CHANNELS.LIST_RUNNING_CWDS, async () => {
		const paths = runtime.getRunningSessionPaths();
		const cwds = await Promise.all(
			paths.map(async (path) => {
				const cwd = await readSessionCwdFromHeader(path);
				const placement = await resolveManagedWorktreePlacement(cwd, path).catch(() => undefined);
				return placement?.projectCwd ?? cwd;
			}),
		);
		return [...new Set(cwds.filter((cwd): cwd is string => typeof cwd === "string" && cwd.length > 0))];
	});

	handleSession(CHANNELS.CLEAR_DEFAULT_CONVERSATION, async (_event, scope: unknown) => {
		// 物理分家后（ADR-0005）每个 scope 对应一个独立 cwd，互不干扰：
		// - "conversation"：清桌面「对话」cwd 下 .vetta/sessions 内的全部会话（保留产物）
		// - "claw"：清 IM cwd 下 .vetta/sessions 内的全部会话（保留产物）
		if (scope !== "conversation" && scope !== "claw") {
			throw new Error("Invalid scope for clearDefaultConversation");
		}
		const targetCwd = resolve(scope === "claw" ? DEFAULT_IM_CONVERSATION_CWD : DEFAULT_CONVERSATION_CWD);
		const targetSessionDir = resolve(
			scope === "claw" ? DEFAULT_IM_CONVERSATION_SESSION_DIR : DEFAULT_CONVERSATION_SESSION_DIR,
		);

		const running = runtime.getRunningSessionPaths();
		const sessionDirectories = [targetSessionDir, join(targetCwd, ".vetta", "sessions")];
		const blocking = running.filter((p) => sessionDirectories.some((dir) => isSessionPathInDirectory(p, dir)));
		if (blocking.length > 0) {
			throw new Error(
				scope === "claw"
					? "存在运行中的 Claw 会话，请先停止后再清空。"
					: "默认项目存在运行中的会话，请先停止后再清空。",
			);
		}

		const toDispose: string[] = [];
		for (const [sessionId, cwd] of sessionCwdMap.entries()) {
			const absCwd = resolve(cwd);
			// "conversation" 场景下 session cwd 可能是 DEFAULT_CONVERSATION_CWD
			// 本身（老 session）或其 per-session 子目录（ADR-0007 之后的新 session）。
			const matched = absCwd === targetCwd || (scope === "conversation" && isConversationSubCwd(cwd));
			if (!matched) continue;
			toDispose.push(sessionId);
		}
		await Promise.all(
			toDispose.map(async (sessionId) => {
				try {
					await disposeInteractiveSession(sessionId);
				} catch (err) {
					sessionLog.error("clear-default-conversation dispose failed", sessionId, err);
				}
			}),
		);

		try {
			for (const directory of sessionDirectories) await rmExceptPreserved(directory, new Set());
		} catch (err) {
			sessionLog.error("clear-default-conversation failed to clear session dir", err);
			throw err;
		}
		await mkdir(targetSessionDir, { recursive: true });
	});

	handleSession(CHANNELS.CLEAR_DEFAULT_ARTIFACTS, async (_event, scope: unknown) => {
		// 清空「对话」或 Claw cwd 下的产物文件（保留 .vetta 目录，会话不受影响）。
		// ADR-0007：UUID 子目录 *就是* session 的运行 cwd，不能整目录删除——否则 header
		// 仍指向该路径，重开/编辑后 bash、文件树全部 ENOENT。只清空目录内容并保留壳。
		if (scope !== "conversation" && scope !== "claw") {
			throw new Error("Invalid scope for clearDefaultArtifacts");
		}
		const targetCwd = resolve(scope === "claw" ? DEFAULT_IM_CONVERSATION_CWD : DEFAULT_CONVERSATION_CWD);

		let entries: Dirent[];
		try {
			entries = await readdir(targetCwd, { withFileTypes: true });
		} catch {
			return;
		}
		await Promise.all(
			entries
				.filter((entry) => entry.name !== ".vetta" && entry.name !== ".567agent")
				.map(async (entry) => {
					const full = join(targetCwd, entry.name);
					if (entry.isDirectory() && isSessionArtifactDirName(entry.name)) {
						await clearDirectoryContents(full);
						return;
					}
					await rm(full, { recursive: true, force: true });
				}),
		);
	});

	const broadcastRunningChanged = (payload: {
		sessionPath: string;
		running: boolean;
		sessionId?: string;
		reason?: "agent_end" | "aborted" | "error";
	}) => {
		// 主窗口（订阅方）原样投递，保持既有行为。
		if (!webContents.isDestroyed()) {
			webContents.send(CHANNELS.RUNNING_CHANGED, payload);
		}
		// 并行广播给其它窗口（如独立的快捷面板窗口），让它们也能跟随运行态。
		for (const win of BrowserWindow.getAllWindows()) {
			if (win.isDestroyed()) continue;
			const wc = win.webContents;
			if (wc === webContents || wc.isDestroyed() || isRevokedSessionWindow(wc)) continue;
			const target = sessionWindowTargets.get(wc);
			if (target && (target.mode !== "interactive" || target.sessionPath !== payload.sessionPath)) continue;
			wc.send(CHANNELS.RUNNING_CHANGED, payload);
		}
	};
	const unsubscribeRunning = runtime.onRunningChanged((sessionPath, running, sessionId, reason) => {
		broadcastRunningChanged({ sessionPath, running, sessionId, reason });
		if (!sessionId || !interactiveResidency.has(sessionId)) return;
		interactiveResidency.touch(sessionId);
		if (!running) scheduleIdleInteractiveSessionReconcile();
	});
	const unsubscribeTeamRunning = agentTeamSessionService.onRunningChanged((sessionPath, running, sessionId) =>
		broadcastRunningChanged({ sessionPath, running, sessionId }),
	);

	handleSession(CHANNELS.QUESTION_LIST_PENDING, () => questionBroker.listPendingQuestions());
	handleSession(CHANNELS.MCP_ELICITATION_LIST_PENDING, () => mcpElicitationBroker.listPending());

	handleSession(CHANNELS.QUESTION_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		const resolve = questionMap.get(requestId);
		if (!resolve) return;
		resolve(normalizeQuestionResult(result));
	});

	handleSession(CHANNELS.PLAN_REVIEW_LIST_PENDING, () => planReviewBroker.listPending());
	handleSession(CHANNELS.PLAN_REVIEW_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		planReviewBroker.respond(requestId, result);
	});
	handleSession(CHANNELS.PLAN_MODE_GET_STATE, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return runtime.invokeSessionExtensionSync(sessionId, CODING_AGENT_PLAN_MODE_STATE_READ, undefined);
	});
	handleSession(CHANNELS.PLAN_MODE_SET_PERMISSION_MODE, (_event, sessionId: unknown, permissionMode: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		if (!isCodingAgentPermissionMode(permissionMode)) throw new Error("Invalid permission mode");
		return runtime.invokeSessionExtensionSync(sessionId, CODING_AGENT_PERMISSION_MODE_SET, { permissionMode });
	});
	handleSession(CHANNELS.GOAL_GET_STATE, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return goalController.read(sessionId);
	});
	handleSession(CHANNELS.GOAL_START, (_event, sessionId: unknown, objective: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(objective, "objective");
		return conversationService.withManagedSessionOperation(sessionId, () =>
			goalController.start(sessionId, objective),
		);
	});
	handleSession(CHANNELS.GOAL_PAUSE, (_event, sessionId: unknown, goalId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(goalId, "goalId");
		return goalController.pause(sessionId, goalId);
	});
	handleSession(CHANNELS.GOAL_RESUME, (_event, sessionId: unknown, goalId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(goalId, "goalId");
		return conversationService.withManagedSessionOperation(sessionId, () => goalController.resume(sessionId, goalId));
	});
	handleSession(CHANNELS.GOAL_CLEAR, (_event, sessionId: unknown, goalId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(goalId, "goalId");
		return goalController.clear(sessionId, goalId);
	});

	handleSession(CHANNELS.MCP_ELICITATION_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		mcpElicitationMap.get(requestId)?.(normalizeMcpElicitationResponse(result));
	});
	handleSession(CHANNELS.MCP_TASKS_LIST, (_event, sessionId: unknown) => {
		if (sessionId === undefined) return mcpTaskRegistry.listPublic();
		assertNonEmptyString(sessionId, "sessionId");
		return mcpTaskRegistry.listPublic(sessionId);
	});
	handleSession(CHANNELS.MCP_TASKS_CANCEL, (_event, id: unknown) => {
		assertNonEmptyString(id, "MCP task id");
		return mcpTaskCoordinator.cancel(id);
	});
	handleSession(CHANNELS.MCP_TASKS_CLEAR_FINISHED, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return mcpTaskRegistry.clearTerminal(sessionId);
	});
	handleSession(CHANNELS.MCP_APP_SURFACE_GET, (event, id: unknown) => {
		assertMcpAppSender(event.sender, webContents);
		assertNonEmptyString(id, "MCP App surface id");
		return mcpAppRegistry.getSurface(id);
	});
	handleSession(CHANNELS.MCP_APP_CALL_TOOL, async (event, input: unknown) => {
		assertMcpAppSender(event.sender, webContents);
		const request = normalizeMcpAppToolCall(input);
		return await mcpAppRegistry.callTool(request.surfaceId, request.name, request.arguments);
	});
	handleSession(CHANNELS.MCP_APP_READ_RESOURCE, async (event, input: unknown) => {
		assertMcpAppSender(event.sender, webContents);
		const request = normalizeMcpAppResourceRead(input);
		return await mcpAppRegistry.readResource(request.surfaceId, request.uri);
	});
	handleSession(CHANNELS.MCP_APP_RELEASE, (event, id: unknown) => {
		assertMcpAppSender(event.sender, webContents);
		assertNonEmptyString(id, "MCP App surface id");
		return mcpAppRegistry.release(id);
	});

	handleSession(CHANNELS.SANDBOX_GRANT_RESPONSE, (_event, requestId: unknown, decision: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		const resolve = sandboxGrantMap.get(requestId);
		if (!resolve) return;
		const value: CodingAgentSandboxAuthorizationDecision =
			decision === "allow_once" || decision === "allow_session" ? decision : "deny";
		resolve(value);
	});

	handleSession(CHANNELS.PLUGIN_TOOL_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		const resolve = pluginToolMap.get(requestId);
		if (!resolve) return;
		resolve(result);
	});
	handleSession(CHANNELS.PLUGIN_HOOK_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		pluginHookMap.get(requestId)?.(result);
	});

	handleSession(CHANNELS.PLUGIN_CONTINUATION_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		const resolve = pluginContinuationMap.get(requestId);
		if (resolve) resolve(result);
	});
	handleSession(CHANNELS.PLUGIN_SYSTEM_PROMPT_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "plugin system prompt request id");
		const resolve = pluginSystemPromptMap.get(requestId);
		pluginLog.debug("[plugin-system-prompt] renderer response received", {
			requestId,
			hasPendingRequest: Boolean(resolve),
			operationCount:
				typeof result === "object" &&
				result !== null &&
				"value" in result &&
				Array.isArray((result as { value?: unknown }).value)
					? (result as { value: unknown[] }).value.length
					: undefined,
		});
		if (resolve) resolve(result);
	});

	handleSession(CHANNELS.SANDBOX_GRANTS_LIST, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return runtime.listSandboxGrants(sessionId);
	});

	handleSession(CHANNELS.SANDBOX_GRANTS_REVOKE, (_event, sessionId: unknown, grantId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(grantId, "grantId");
		return runtime.revokeSandboxGrant(sessionId, grantId);
	});

	handleSession(CHANNELS.SANDBOX_GRANTS_REVOKE_ALL, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return runtime.revokeAllSandboxGrants(sessionId);
	});

	handleSession(CHANNELS.BACKGROUND_TASKS_CLEAR_FINISHED, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return runtime.invokeSessionExtension(sessionId, CODING_AGENT_BACKGROUND_TASKS_CLEAR_FINISHED, undefined);
	});

	handleSession(CHANNELS.BACKGROUND_TASKS_KILL, (_event, sessionId: unknown, taskId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(taskId, "taskId");
		return runtime.invokeSessionExtension(sessionId, CODING_AGENT_BACKGROUND_TASK_KILL, { taskId });
	});

	handleSession(CHANNELS.SUBAGENT_INTERRUPT, async (_event, sessionId: unknown, target: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(target, "target");
		const snap = await runtime.invokeSessionExtension(sessionId, CODING_AGENT_SUBAGENT_INTERRUPT, { target });
		return snap != null;
	});

	handleSession(CHANNELS.SUBSCRIBE, async (event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		const recipient = event.sender;
		const subscriptionId = `${sessionId}:${randomUUID()}`;
		const canDeliver = () => {
			if (recipient.isDestroyed() || !subscriptionSessions.has(subscriptionId)) return false;
			if (recipient === webContents) return true;
			const target = sessionWindowTargets.get(recipient);
			return target?.runtimeId === sessionId && target.sessionPath === runtime.getSessionPath(sessionId);
		};
		const backgroundBatch = new BackgroundSessionEventBatch((event) => {
			if (!canDeliver()) return;
			try {
				recipient.send(CHANNELS.EVENT, subscriptionId, event);
			} catch (error) {
				sessionLog.debug("session renderer no longer accepts events", { subscriptionId, error: String(error) });
			}
		});
		const unsubscribe = runtime.subscribe(sessionId, (runtimeEvent: SessionEvent) => {
			// Debug mode: intercept events for request history recording
			try {
				if (runtimeEvent.type === "session.lifecycle" && runtimeEvent.phase === "turn_start") {
					turnStartMap.set(sessionId, Date.now());
				}
				const assistantMessage =
					runtimeEvent.type === "message.final"
						? runtimeEvent.message
						: runtimeEvent.channel === "assistant" && runtimeEvent.type === "done"
							? runtimeEvent.message
							: runtimeEvent.channel === "assistant" && runtimeEvent.type === "error"
								? runtimeEvent.error
								: undefined;
				// The runtime can be visible in both the main and a session window. Record one copy.
				if (
					assistantMessage &&
					[...subscriptionSessions].find(([, id]) => id === sessionId)?.[0] === subscriptionId &&
					readConfigSync().debugMode
				) {
					const cwd = sessionCwdMap.get(sessionId);
					if (cwd) {
						const projectName = basename(cwd);
						const seq = (debugSeqMap.get(sessionId) ?? 0) + 1;
						debugSeqMap.set(sessionId, seq);
						const msg = assistantMessage as unknown as Record<string, unknown>;
						const usage = (msg.usage ?? {}) as DebugRequestData["usage"];
						const turnStart = turnStartMap.get(sessionId) ?? Date.now();
						const now = Date.now();
						const data: DebugRequestData = {
							timestamp: now,
							sessionId,
							model: (msg.model as string) ?? "unknown",
							provider: (msg.provider as string) ?? "unknown",
							api: (msg.api as string) ?? "unknown",
							usage,
							stopReason: (msg.stopReason as string) ?? "unknown",
							durationMs: now - turnStart,
							message: msg,
						};
						void writeDebugRequest(projectName, sessionId, data, seq);
					}
				}
			} catch {
				// Debug recording should never break the event pipeline
			}
			// 渲染进程崩溃后 webContents 短暂处于"frame 已 disposed"状态——
			// runtime 这边 agent 还在跑，每个事件都尝试 send 就会刷屏
			// "Render frame was disposed before WebFrameMain could be accessed"。
			// 此处提前 bail，避免把事件 buffer 灌进死掉的渲染端。
			if (recipient.isDestroyed()) return;
			const selected = visibleConversation.selectedRuntimeId;
			backgroundBatch.push(slimSessionEventForIpc(runtimeEvent), selected !== null && selected !== sessionId);
		});
		const release = subscriptions.add(subscriptionId, recipient, () => {
			backgroundBatch.dispose();
			unsubscribe();
			subscriptionSessions.delete(subscriptionId);
			scheduleIdleInteractiveSessionReconcile();
		});
		subscriptionSessions.set(subscriptionId, sessionId);

		try {
			// 回放后台任务快照：注册表在主进程内存中跨 renderer 重载存活，但
			// 后台任务扩展观察只在状态变化时推送——renderer 刷新后 atom
			// 清空，若不回放，无输出的运行中任务（如 sleep）要等到结束才再现。
			const backgroundTasks = await runtime.invokeSessionExtension(
				sessionId,
				CODING_AGENT_BACKGROUND_TASKS_READ,
				undefined,
			);
			if (backgroundTasks.length > 0 && canDeliver()) {
				recipient.send(CHANNELS.EVENT, subscriptionId, {
					schemaVersion: 1,
					channel: "runtime",
					sessionId,
					eventId: randomUUID(),
					timestamp: Date.now(),
					source: "extension",
					...sessionExtensionObservation(CODING_AGENT_BACKGROUND_TASKS_OBSERVATION, backgroundTasks),
				});
			}

			// 回放激活工具集：renderer 的 getState 快照取于 subscribe 之前，插件若恰好在这两步
			// 之间才 activate，那次 active_tools_update 就没人接。补一次当前快照堵住这个窗口。
			if (canDeliver()) {
				try {
					recipient.send(CHANNELS.EVENT, subscriptionId, {
						schemaVersion: 1,
						channel: "runtime",
						sessionId,
						eventId: randomUUID(),
						timestamp: Date.now(),
						source: "runtime-core",
						type: "active_tools_update",
						activeToolNames: runtime.getState(sessionId).activeToolNames,
					});
				} catch {
					// session 可能已被销毁，回放失败不影响订阅本身。
				}
			}

			const subagents = await runtime.invokeSessionExtension(sessionId, CODING_AGENT_SUBAGENTS_READ, undefined);
			if (subagents.length > 0 && canDeliver()) {
				recipient.send(CHANNELS.EVENT, subscriptionId, {
					schemaVersion: 1,
					channel: "runtime",
					sessionId,
					eventId: randomUUID(),
					timestamp: Date.now(),
					source: "extension",
					...sessionExtensionObservation(CODING_AGENT_SUBAGENTS_OBSERVATION, subagents),
				});
			}

			return { subscriptionId };
		} catch (error) {
			release();
			throw error;
		}
	});

	handleSession(CHANNELS.UNSUBSCRIBE, (event, subscriptionId: unknown) => {
		assertNonEmptyString(subscriptionId, "subscriptionId");
		subscriptions.remove(subscriptionId, event.sender);
	});

	// 渲染进程崩溃 / 重新加载时，旧 subscription 永远不会等到 UNSUBSCRIBE IPC
	// 调用——它们的回调还挂在 runtime 上、继续接收 agent 事件、继续往 dead
	// frame 上 send（哪怕有 isDestroyed 守卫，事件流仍在 runtime 端继续）。
	// 这里集中清理一次：渲染端恢复后会重新 SUBSCRIBE，生成新的 subscriptionId。
	const onDidStartNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
		if (!details.isMainFrame || details.isSameDocument) return;
		pluginToolRendererHost.markLoading();
	};
	webContents.on("did-start-navigation", onDidStartNavigation);

	const onRenderGone = (): void => {
		sessionLog.warn("main renderer unavailable");
		pluginToolRendererHost.markUnavailable();
		for (const resolve of questionMap.values()) {
			resolve(CANCELLED_QUESTION);
		}
		questionMap.clear();
		planReviewBroker.cancelAll();
		for (const resolve of mcpElicitationMap.values()) resolve({ action: "cancel" });
		mcpElicitationMap.clear();
		for (const resolve of sandboxGrantMap.values()) {
			resolve("deny");
		}
		sandboxGrantMap.clear();
		for (const resolve of pluginToolMap.values()) {
			resolve({ error: "Plugin host renderer is unavailable" });
		}
		pluginToolMap.clear();
		for (const resolve of pluginHookMap.values()) {
			resolve({ error: "Plugin host renderer is unavailable" });
		}
		pluginHookMap.clear();
		for (const resolve of pluginContinuationMap.values()) {
			resolve({ value: null });
		}
		pluginContinuationMap.clear();
		for (const resolve of pluginSystemPromptMap.values()) {
			resolve({ error: "Plugin host renderer disposed" });
		}
		pluginSystemPromptMap.clear();
	};
	webContents.on("render-process-gone", onRenderGone);

	// ----- read-only viewer (no lock) -----------------------------------
	// Tracks live fs watchers per subscription id so the renderer can
	// open/close many concurrent viewers (e.g. preview hover) without
	// leaking watchers.
	handleSession(CHANNELS.VIEWER_OPEN, async (_event, path: unknown, options?: unknown) => {
		assertNonEmptyString(path, "path");
		const snapshot = runtime.readSessionHistoryFromFile(resolve(path));
		if (options === undefined) return snapshot;
		if (!options || typeof options !== "object" || Array.isArray(options)) {
			throw new TypeError("options must be an object");
		}
		const tailTurns = (options as { tailTurns?: unknown }).tailTurns;
		if (tailTurns === undefined) return snapshot;
		if (!Number.isInteger(tailTurns) || (tailTurns as number) < 1 || (tailTurns as number) > 10) {
			throw new TypeError("options.tailTurns must be an integer between 1 and 10");
		}
		return { history: selectSessionHistoryPreview(snapshot.history, tailTurns as number) };
	});

	handleSession(CHANNELS.VIEWER_SUBSCRIBE, async (event, path: unknown) => {
		assertNonEmptyString(path, "path");
		const abs = resolve(path);
		const recipient = event.sender;
		const subscriptionId = `viewer-${randomUUID()}`;
		// Debounce flurries of write events (jsonl is append-only but
		// editors/fs sometimes fire multiple change events per write).
		let pending: NodeJS.Timeout | undefined;
		const emit = () => {
			pending = undefined;
			if (
				recipient.isDestroyed() ||
				(recipient !== webContents && sessionWindowTargets.get(recipient)?.sessionPath !== path)
			) {
				subscriptions.remove(subscriptionId, recipient);
				return;
			}
			try {
				const snapshot = runtime.readSessionHistoryFromFile(abs);
				recipient.send(CHANNELS.VIEWER_EVENT, subscriptionId, snapshot);
			} catch {
				// File may have been deleted between events; ignore.
			}
		};
		const watcher = watch(abs, { persistent: false }, () => {
			if (pending) return;
			pending = setTimeout(emit, 80);
		});
		subscriptions.add(subscriptionId, recipient, () => {
			clearTimeout(pending);
			watcher.close();
		});
		return { subscriptionId };
	});

	handleSession(CHANNELS.VIEWER_UNSUBSCRIBE, (event, subscriptionId: unknown) => {
		if (typeof subscriptionId === "string") subscriptions.remove(subscriptionId, event.sender);
	});

	return () => {
		for (const channel of sessionChannels) ipcMain.removeHandler(channel);
		teardownWorkbench();
		unsubscribeSessionOpened();
		unsubscribeCollaborationResidency();
		unsubscribeConversationListChanged();
		webContents.removeListener("did-start-navigation", onDidStartNavigation);
		webContents.removeListener("render-process-gone", onRenderGone);
		pluginToolRendererHost.dispose();
		subscriptions.clear();
		unsubscribeRunning();
		unsubscribeTeamRunning();
		for (const unsubscribe of notificationSubs.values()) {
			unsubscribe();
		}
		notificationSubs.clear();
		for (const resolve of questionMap.values()) {
			resolve(CANCELLED_QUESTION);
		}
		questionMap.clear();
		planReviewBroker.cancelAll();
		for (const resolve of mcpElicitationMap.values()) resolve({ action: "cancel" });
		mcpElicitationMap.clear();
		for (const resolve of sandboxGrantMap.values()) {
			resolve("deny");
		}
		sandboxGrantMap.clear();
		for (const resolve of pluginToolMap.values()) {
			resolve({ error: "Plugin host renderer disposed" });
		}
		pluginToolMap.clear();
		for (const resolve of pluginHookMap.values()) {
			resolve({ error: "Plugin host renderer disposed" });
		}
		pluginHookMap.clear();
		for (const resolve of pluginContinuationMap.values()) {
			resolve({ value: null });
		}
		pluginContinuationMap.clear();
		unregisterInteractiveQuestionHandler();
		unregisterPlanReviewPresenter();
		unregisterQuestionResolved();
		unregisterMcpElicitationHandler();
		unregisterMcpElicitationResolved();
		unregisterMcpTasksChanged();
		unregisterSandboxAuthorizationHandler();
		pluginRuntimeSource.setToolInvoker(undefined);
		setDesktopPluginHookInvoker(undefined);
		pluginRuntimeSource.setContinuationInvoker(undefined);
		pluginRuntimeSource.setSystemPromptInvoker(undefined);
		// 不在此处 disposeAllSessions：共享 runtime 的 session 可能正被
		// scheduler/batch-tasks 在后台使用。全进程 session 释放由 main.ts
		// 的 before-quit 负责（见 disposeSharedRuntime）。
	};
}
