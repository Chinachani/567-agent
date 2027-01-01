import { cpus, platform, release, totalmem } from "node:os";
import { collectTextSources } from "@567agent/ai/protocol";
import {
	isCodingAgentMcpReloadStarted,
	readCodingAgentBackgroundTasksObservation,
	readCodingAgentMcpReloadFinished,
	readCodingAgentSubagentsObservation,
} from "@567agent/coding-agent/session-extensions";
import type { RemoteSessionDraftAppendPayload, RemoteSessionDraftAppendResult } from "@567agent/remote-control";
import type { SessionEvent } from "@567agent/runtime-core";
import { dialog } from "electron";
import type {
	ProjectCollaborationControl,
	ProjectCollaborationPatch,
	ProjectCollaborationSnapshot,
} from "../../shared/project-collaboration.js";
import type { DesktopDeviceStatusSnapshot } from "../../shared/visible-conversation.js";
import type {
	DesktopConversationService,
	DesktopConversationSession,
} from "../conversations/desktop-conversation-service.js";
import { getDesktopSessionDraftStore } from "../conversations/session-draft-store.js";
import type { SessionMigrationArchive } from "../conversations/session-migration-backup.js";
import {
	decryptSessionMigrationArchive,
	parseSessionMigrationArchive,
	SESSION_MIGRATION_MAX_BYTES,
} from "../conversations/session-migration-backup.js";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import { mainT } from "../i18n/index.js";
import { getAppLogger } from "../logger.js";
import type {
	DesktopRemoteOperations,
	DesktopRemotePromptEvent,
	DesktopRemoteSessionCatalog,
	DesktopRemoteSessionSummary,
	DesktopRemoteToolboxAbility,
} from "./desktop-remote-connector.js";
import { RemoteOperationError } from "./remote-error-mapping.js";
import type { RemoteFiles } from "./remote-files.js";
import { storeRemotePromptFile } from "./remote-prompt-attachment.js";

interface ManagedSession {
	readonly canInteract: boolean;
	readonly session: DesktopConversationSession;
}

/** Task ownership survives transport replacement within the same pairing run. */
export class DesktopRemoteConversationState {
	readonly sessions = new Map<string, ManagedSession>();
	readonly activeTurns = new Map<string, AbortController>();
	readonly deletingSessions = new Set<string>();
	readonly sessionLocations = new Map<string, { readonly cwd: string; readonly sessionDir?: string }>();
}

export interface DesktopConversationRemoteOperationsOptions {
	readonly files?: RemoteFiles;
	readonly readDeviceStatus?: () => DesktopDeviceStatusSnapshot;
	readonly pairingId?: string;
	readonly canInteract?: () => boolean;
	readonly canAppendDraft?: boolean;
	readonly cwd: string;
	readonly sessionRoots?: readonly { readonly cwd: string; readonly sessionDir?: string }[];
	readonly resolveSessionRoots?: () => readonly { readonly cwd: string; readonly sessionDir?: string }[];
	readonly allowSessionMigrationTransfer?: boolean;
	readonly readDefaultModelKey?: () => Promise<string | undefined>;
	readonly readGeneratedImageChunk?: (
		id: string,
		offset: number,
		length: number,
	) => Promise<{
		mimeType: string;
		sizeBytes: number;
		dataBase64: string;
	} | null>;
	readonly turnTimeoutMs?: number | null;
	readonly readToolbox?: () => Promise<readonly DesktopRemoteToolboxAbility[]>;
	readonly installToolbox?: (type: "skill" | "scene" | "plugin", slug: string) => Promise<void>;
}

class DesktopRemoteOperationError extends Error {
	constructor(
		readonly code: "SESSION_NOT_OPEN" | "MODEL_UNAVAILABLE",
		message: string,
	) {
		super(message);
	}
}

class RemoteSessionMigrationImportError extends Error {
	readonly code = "SESSION_MIGRATION_IMPORT_FAILED";

	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "RemoteSessionMigrationImportError";
	}
}

const log = getAppLogger("remote-session-migration");

/**
 * Adapts the existing Desktop conversation ownership boundary to the remote protocol.
 * It keeps runtime session objects in process memory; only opaque IDs cross the relay.
 */
export class DesktopConversationRemoteOperations implements DesktopRemoteOperations {
	private readonly sessions: DesktopRemoteConversationState["sessions"];
	private readonly activeTurns: DesktopRemoteConversationState["activeTurns"];
	private readonly deletingSessions: DesktopRemoteConversationState["deletingSessions"];
	private readonly resolveSessionRoots: () => readonly { readonly cwd: string; readonly sessionDir?: string }[];
	private readonly sessionLocations: DesktopRemoteConversationState["sessionLocations"];
	private readonly turnTimeoutMs: number | null;
	readonly readDeviceStatus?: () => DesktopDeviceStatusSnapshot;
	readonly canManageContext: boolean;
	readonly canReadWorkbench: boolean;
	readonly canReadFiles: boolean;
	readonly canManageCollaboration = true;
	readonly canSelectContext: boolean;
	readonly canAppendDraft: boolean;
	readonly canReadGeneratedImages: boolean;
	readonly canReceiveSessionMigration: boolean;
	readonly readToolbox?: () => Promise<readonly DesktopRemoteToolboxAbility[]>;
	readonly installToolbox?: (type: "skill" | "scene" | "plugin", slug: string) => Promise<void>;
	private draftAppendQueue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly conversations: Pick<
			DesktopConversationService,
			"createSession" | "listSessions" | "openSession" | "runTurn"
		> &
			Partial<
				Pick<
					DesktopConversationService,
					| "resolveSessionAccess"
					| "readSessionWorkbench"
					| "readSessionWorkbenchDetail"
					| "readSessionAttachmentChunk"
					| "updateContextSelection"
					| "readRemoteContext"
					| "setRemoteAutoCompaction"
					| "compactSessionContext"
					| "subscribe"
					| "readRemoteModelCatalog"
					| "assertPromptModel"
					| "readRemoteSessionHistory"
					| "hasRemoteSessionContent"
					| "selectRemoteSessionModel"
					| "replaceRemoteLastUserTurn"
					| "deleteRemoteSession"
					| "generateRemotePromptSuggestions"
					| "generateRemoteSessionTitle"
					| "importSessionMigrationArchive"
				>
			>,
		private readonly options: DesktopConversationRemoteOperationsOptions,
		state = new DesktopRemoteConversationState(),
	) {
		this.readDeviceStatus = options.readDeviceStatus;
		this.canReadFiles = options.files !== undefined;
		this.sessions = state.sessions;
		this.activeTurns = state.activeTurns;
		this.deletingSessions = state.deletingSessions;
		this.sessionLocations = state.sessionLocations;
		this.canReadWorkbench = Boolean(conversations.readSessionWorkbench && conversations.readSessionWorkbenchDetail);
		this.canSelectContext = Boolean(conversations.updateContextSelection);
		this.canManageContext = Boolean(
			conversations.readRemoteContext &&
				conversations.setRemoteAutoCompaction &&
				conversations.compactSessionContext,
		);
		this.turnTimeoutMs = options.turnTimeoutMs ?? null;
		this.resolveSessionRoots = options.resolveSessionRoots ?? (() => options.sessionRoots ?? [{ cwd: options.cwd }]);
		this.canReadGeneratedImages = options.readGeneratedImageChunk !== undefined;
		this.canReceiveSessionMigration = options.allowSessionMigrationTransfer === true;
		this.canAppendDraft = options.canAppendDraft !== false;
		this.readToolbox = options.readToolbox;
		this.installToolbox = options.installToolbox;
	}

	async appendDraft(
		input: RemoteSessionDraftAppendPayload,
		context?: { readonly peerDeviceId?: string },
	): Promise<RemoteSessionDraftAppendResult> {
		const run = async (): Promise<RemoteSessionDraftAppendResult> => {
			if (!this.canAppendDraft) {
				throw new RemoteOperationError("forbidden", "电脑端未开启接收手机草稿功能", false);
			}
			const peerScope =
				[this.options.pairingId, context?.peerDeviceId]
					.filter((value): value is string => typeof value === "string" && value.length > 0)
					.join(":") || "unpaired-peer";
			const store = getDesktopSessionDraftStore();
			if (input.targetType === "new") {
				return store.appendRemoteDraft({
					peerScope,
					idempotencyKey: input.idempotencyKey,
					targetKey: `new:${this.options.cwd}`,
					targetType: "new",
					appendText: input.text,
				});
			}
			const sessionId = input.sessionId;
			if (!sessionId) {
				throw new RemoteOperationError("invalid_frame", "已有会话草稿必须指定目标会话 ID", false);
			}
			if (this.deletingSessions.has(sessionId)) {
				throw new RemoteOperationError("not_found", "这条电脑端会话正在删除，无法写入草稿", false);
			}
			let targetKey = this.sessions.get(sessionId)?.session.sessionPath;
			let sessionTitle: string | undefined;
			if (!targetKey) {
				const found = await this.findSession(sessionId).catch(() => null);
				if (!found) {
					throw new RemoteOperationError("not_found", "找不到这条电脑端会话，请刷新列表后重试", false);
				}
				if (found.record.access && !found.record.access.resume) {
					throw new RemoteOperationError("forbidden", "该电脑端会话为只读会话，无法写入输入草稿", false);
				}
				targetKey = found.record.path;
				sessionTitle = (found.record.name?.trim() || found.record.firstMessage)?.slice(0, 120);
			}
			return store.appendRemoteDraft({
				peerScope,
				idempotencyKey: input.idempotencyKey,
				targetKey,
				targetType: "existing",
				sessionId,
				...(sessionTitle ? { sessionTitle } : {}),
				appendText: input.text,
			});
		};
		const task = this.draftAppendQueue.then(run, run);
		this.draftAppendQueue = task.catch(() => undefined);
		return task;
	}

	async listTaskResults() {
		const { listRemoteTaskResults } = await import("../result-inbox/result-inbox-service.js");
		return listRemoteTaskResults();
	}

	async listSessions(): Promise<readonly DesktopRemoteSessionSummary[]> {
		return (await this.listSessionCatalog()).sessions;
	}

	async listSessionCatalog(): Promise<DesktopRemoteSessionCatalog> {
		const sessionRoots = this.resolveSessionRoots();
		const locatedSessions = await Promise.all(
			sessionRoots.map(async (root) => {
				try {
					return {
						root,
						sessions: await this.conversations.listSessions(root.cwd, root.sessionDir),
						failed: false,
					};
				} catch (error) {
					log.warn("could not list remote conversation root", {
						cwd: root.cwd,
						sessionDir: root.sessionDir,
						error: formatErrorDetails(error),
					});
					return { root, sessions: null, failed: true };
				}
			}),
		);
		const failedRootCount = locatedSessions.filter(({ failed }) => failed).length;
		const successfulRootCount = locatedSessions.length - failedRootCount;
		if (successfulRootCount === 0) {
			const error = new Error("无法读取任何电脑会话目录，请检查目录权限后重试");
			Object.assign(error, { code: "SESSION_ROOTS_UNAVAILABLE" });
			throw error;
		}
		const summaries = new Map<string, DesktopRemoteSessionSummary>();
		this.sessionLocations.clear();
		for (const { root, sessions } of locatedSessions) {
			if (sessions === null) continue;
			for (const session of sessions) {
				if (summaries.has(session.id)) continue;
				summaries.set(session.id, {
					id: session.id,
					title: session.name?.trim() || session.firstMessage,
					updatedAtEpochMs: session.modifiedAt,
				});
				this.sessionLocations.set(session.id, root);
			}
		}
		return {
			sessions: [...summaries.values()],
			failedRootCount,
		};
	}

	async confirmSessionMigrationArchive(encrypted: Buffer): Promise<boolean> {
		if (this.options.allowSessionMigrationTransfer !== true) {
			throw new Error("Encrypted conversation transfer is available only over a paired LAN connection");
		}
		if (encrypted.byteLength > SESSION_MIGRATION_MAX_BYTES) throw new Error("Migration archive is too large");
		const { getMainWindow } = await import("../window-manager.js");
		const parent = getMainWindow();
		const options = {
			type: "question" as const,
			title: mainT("sessionMigration.receiveTitle"),
			message: mainT("sessionMigration.receiveMessage", {
				size: `${(encrypted.byteLength / (1024 * 1024)).toFixed(1)} MB`,
			}),
			detail: mainT("sessionMigration.receiveDetail"),
			buttons: [mainT("sessionMigration.receiveConfirm"), mainT("sessionMigration.receiveCancel")],
			defaultId: 1,
			cancelId: 1,
			noLink: true,
		};
		const result =
			parent && !parent.isDestroyed()
				? await dialog.showMessageBox(parent, options)
				: await dialog.showMessageBox(options);
		return result.response === 0;
	}

	async receiveEncryptedSessionMigrationArchive(encrypted: Buffer, passphrase: string) {
		let stage = "验证备份";
		try {
			if (this.options.allowSessionMigrationTransfer !== true) {
				throw new Error("Encrypted conversation transfer is available only over a paired LAN connection");
			}
			if (encrypted.byteLength === 0) throw new Error("Migration backup is empty");
			if (encrypted.byteLength > SESSION_MIGRATION_MAX_BYTES) throw new Error("Migration archive is too large");
			if (passphrase.length < 8 || passphrase.length > 128) throw new Error("Invalid migration password length");
			stage = "解密备份";
			let plaintext: Buffer;
			try {
				plaintext = decryptSessionMigrationArchive(encrypted, passphrase);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				const reason = /password is incorrect|authentication|auth tag/i.test(message)
					? "备份密码不正确，或备份数据已损坏"
					: "备份包为空或损坏";
				throw migrationImportError(reason, error);
			}
			try {
				stage = "校验备份格式";
				let archive: SessionMigrationArchive;
				try {
					archive = parseSessionMigrationArchive(plaintext);
				} catch (error) {
					throw migrationImportError("备份包为空或损坏", error);
				}
				if (!this.conversations.importSessionMigrationArchive) {
					throw migrationImportError(
						"桌面端当前无法导入会话备份",
						new Error("Session migration import is unavailable"),
					);
				}
				stage = "导入会话";
				try {
					return await this.conversations.importSessionMigrationArchive(archive, this.options.cwd);
				} catch (error) {
					throw migrationImportError("导入会话失败", error);
				}
			} finally {
				plaintext.fill(0);
			}
		} catch (error) {
			const wrapped =
				error instanceof RemoteSessionMigrationImportError ? error : migrationImportError(`${stage}失败`, error);
			log.error("mobile conversation archive import failed", { error: formatErrorDetails(wrapped) });
			throw wrapped;
		} finally {
			encrypted.fill(0);
		}
	}

	async deleteSession(sessionId: string): Promise<void> {
		if (!this.conversations.deleteRemoteSession) {
			throw new Error("Desktop session deletion is unavailable");
		}
		if (this.activeTurns.has(sessionId) || this.deletingSessions.has(sessionId)) {
			throw new Error("Stop the active response before deleting this session.");
		}
		this.deletingSessions.add(sessionId);
		try {
			const location = await this.findSessionLocation(sessionId);
			await this.conversations.deleteRemoteSession(sessionId, location.cwd, location.sessionDir);
			this.sessions.delete(sessionId);
			this.sessionLocations.delete(sessionId);
		} finally {
			this.deletingSessions.delete(sessionId);
		}
	}

	async deleteEmptySession(sessionId: string): Promise<boolean> {
		if (!this.conversations.deleteRemoteSession) {
			throw new Error("Desktop session deletion is unavailable");
		}
		if (!this.conversations.hasRemoteSessionContent) return false;
		await this.openSession(sessionId);
		const location = await this.findSessionLocation(sessionId);
		if (
			this.conversations.hasRemoteSessionContent(sessionId) ||
			this.activeTurns.has(sessionId) ||
			this.deletingSessions.has(sessionId)
		)
			return false;
		this.deletingSessions.add(sessionId);
		try {
			await this.conversations.deleteRemoteSession(sessionId, location.cwd, location.sessionDir);
			this.sessions.delete(sessionId);
			this.sessionLocations.delete(sessionId);
			return true;
		} finally {
			this.deletingSessions.delete(sessionId);
		}
	}

	async createSession(): Promise<{ sessionId: string }> {
		const defaultModelKey = await this.options.readDefaultModelKey?.();
		const session = await this.conversations.createSession({ cwd: this.options.cwd }, "conversation", "interactive");
		// SessionConfig does not accept modelKey. Select after runtime initialization so
		// custom-provider defaults are applied before the session is exposed to the phone.
		if (defaultModelKey) {
			if (!this.conversations.selectRemoteSessionModel) {
				throw new DesktopRemoteOperationError("MODEL_UNAVAILABLE", "Desktop model selection is unavailable");
			}
			await this.conversations.selectRemoteSessionModel(session.sessionId, defaultModelKey);
		}
		this.sessions.set(session.sessionId, { session, canInteract: true });
		this.sessionLocations.set(session.sessionId, { cwd: session.listCwd || this.options.cwd });
		return { sessionId: session.sessionId };
	}

	async openSession(sessionId: string): Promise<{ sessionId: string }> {
		const known = this.sessions.get(sessionId);
		if (known) return { sessionId };
		const { root, record } = await this.findSession(sessionId);
		const session = await this.conversations.openSession(record.path, "sandbox", "interactive");
		this.sessions.set(session.sessionId, {
			session,
			canInteract: record.access?.resume === true && record.access.readHistory,
		});
		this.sessionLocations.set(sessionId, root);
		return { sessionId: session.sessionId };
	}

	private async findSessionLocation(sessionId: string) {
		return (await this.findSession(sessionId)).root;
	}

	private async findSession(sessionId: string) {
		const preferred = this.sessionLocations.get(sessionId);
		const roots = preferred
			? [preferred, ...this.resolveSessionRoots().filter((root) => root !== preferred)]
			: this.resolveSessionRoots();
		for (const root of roots) {
			try {
				const record = (await this.conversations.listSessions(root.cwd, root.sessionDir)).find(
					(session) => session.id === sessionId,
				);
				if (record) {
					this.sessionLocations.set(sessionId, root);
					return { root, record };
				}
			} catch (error) {
				log.warn("could not inspect remote conversation root", {
					cwd: root.cwd,
					sessionDir: root.sessionDir,
					error: formatErrorDetails(error),
				});
			}
		}
		throw new Error("Desktop session was not found");
	}

	async readHistory(sessionId: string, offset: number, limit: number) {
		if (!this.conversations.readRemoteSessionHistory) {
			throw new DesktopRemoteOperationError("SESSION_NOT_OPEN", "Desktop session history is unavailable");
		}
		await this.openSession(sessionId);
		const session = this.sessions.get(sessionId)?.session;
		if (!session) throw new DesktopRemoteOperationError("SESSION_NOT_OPEN", "Desktop session is no longer open");
		return this.conversations.readRemoteSessionHistory(session.sessionId, offset, limit);
	}

	private async fileSession(sessionId: string): Promise<{ cwd: string; files: RemoteFiles }> {
		const opened = await this.openSession(sessionId);
		const session = this.sessions.get(opened.sessionId)?.session;
		if (!session || !this.options.files) throw new RemoteOperationError("not_found", "Desktop files are unavailable");
		return { cwd: session.cwd, files: this.options.files };
	}

	async listFiles(sessionId: string, payload: unknown) {
		const { cwd, files } = await this.fileSession(sessionId);
		return files.list(cwd, payload);
	}
	async statFile(sessionId: string, payload: unknown) {
		const { cwd, files } = await this.fileSession(sessionId);
		return files.stat(cwd, payload);
	}
	async readFile(sessionId: string, payload: unknown) {
		const { cwd, files } = await this.fileSession(sessionId);
		return files.read(cwd, payload);
	}

	async readWorkbench(sessionId: string) {
		await this.openSession(sessionId);
		if (!this.conversations.readSessionWorkbench) throw new Error("Desktop workbench is unavailable");
		return this.conversations.readSessionWorkbench(sessionId);
	}
	async readWorkbenchDetail(sessionId: string, kind: string, id: string) {
		await this.openSession(sessionId);
		if (!this.conversations.readSessionWorkbenchDetail) throw new Error("Desktop workbench is unavailable");
		return this.conversations.readSessionWorkbenchDetail(sessionId, kind, id);
	}
	private async collaborationCwd(sessionId: string): Promise<string> {
		await this.openSession(sessionId);
		const location = this.sessionLocations.get(sessionId);
		if (!location) throw new Error("Desktop session is not authorized for project collaboration");
		return location.cwd;
	}
	async readCollaboration(sessionId: string): Promise<ProjectCollaborationSnapshot> {
		const cwd = await this.collaborationCwd(sessionId);
		const { getProjectCollaborationService } = await import("../project-collaboration/service.js");
		return getProjectCollaborationService().read(cwd);
	}
	async updateCollaboration(sessionId: string, patch: unknown): Promise<ProjectCollaborationSnapshot> {
		const cwd = await this.collaborationCwd(sessionId);
		const { getProjectCollaborationService } = await import("../project-collaboration/service.js");
		return getProjectCollaborationService().update(cwd, patch as ProjectCollaborationPatch);
	}
	async controlCollaboration(sessionId: string, control: unknown): Promise<ProjectCollaborationSnapshot> {
		const cwd = await this.collaborationCwd(sessionId);
		const { getProjectCollaborationService } = await import("../project-collaboration/service.js");
		return getProjectCollaborationService().control(cwd, control as ProjectCollaborationControl);
	}
	async readAttachmentChunk(sessionId: string, id: string, offset: number, length: number) {
		await this.openSession(sessionId);
		if (!this.conversations.readSessionAttachmentChunk) throw new Error("Desktop attachment transfer is unavailable");
		return this.conversations.readSessionAttachmentChunk(sessionId, id, offset, length);
	}
	async updateContextSelection(sessionId: string, selection: unknown) {
		await this.openSession(sessionId);
		if (!this.conversations.updateContextSelection) throw new Error("Desktop context selection is unavailable");
		await this.conversations.updateContextSelection(sessionId, selection);
		return this.readContext(sessionId);
	}

	async readContext(sessionId: string) {
		await this.openSession(sessionId);
		if (!this.conversations.readRemoteContext) throw new Error("电脑端暂不支持上下文管理，请更新电脑端");
		return this.conversations.readRemoteContext(sessionId);
	}

	async setAutoCompaction(sessionId: string, enabled: boolean) {
		await this.openSession(sessionId);
		if (!this.conversations.setRemoteAutoCompaction) throw new Error("电脑端暂不支持上下文管理，请更新电脑端");
		this.conversations.setRemoteAutoCompaction(sessionId, enabled);
		return this.readContext(sessionId);
	}

	async compactContext(sessionId: string, signal?: AbortSignal) {
		await this.openSession(sessionId);
		const session = this.sessions.get(sessionId)?.session;
		if (!session || !this.conversations.compactSessionContext)
			throw new Error("电脑端暂不支持上下文管理，请更新电脑端");
		if (
			this.activeTurns.has(sessionId) ||
			this.deletingSessions.has(sessionId) ||
			this.conversations.readRemoteContext?.(sessionId).busy
		) {
			throw Object.assign(new Error("请等待当前回复或压缩完成后再压缩上下文"), { code: "SESSION_BUSY" });
		}
		signal?.throwIfAborted();
		// Shares the prompt/deletion gate, so mobile cannot race its own compaction.
		const controller = new AbortController();
		const abort = () => controller.abort(signal?.reason);
		signal?.addEventListener("abort", abort, { once: true });
		this.activeTurns.set(sessionId, controller);
		try {
			const result = await this.conversations.compactSessionContext(session, undefined, controller.signal);
			return { ...(await this.readContext(sessionId)), summary: result.summary };
		} finally {
			signal?.removeEventListener("abort", abort);
			if (this.activeTurns.get(sessionId) === controller) this.activeTurns.delete(sessionId);
		}
	}

	assertPromptModel(sessionId: string): void {
		this.conversations.assertPromptModel?.(sessionId);
	}

	readModels(sessionId: string): unknown {
		if (!this.sessions.has(sessionId)) {
			throw new DesktopRemoteOperationError(
				"SESSION_NOT_OPEN",
				"Desktop session must be opened before reading its models",
			);
		}
		if (!this.conversations.readRemoteModelCatalog) {
			throw new DesktopRemoteOperationError("MODEL_UNAVAILABLE", "Desktop model selection is unavailable");
		}
		return this.conversations.readRemoteModelCatalog(sessionId);
	}

	async readGeneratedImageChunk(sessionId: string, imageId: string, offset: number, length: number) {
		if (!this.sessions.has(sessionId)) {
			throw new DesktopRemoteOperationError(
				"SESSION_NOT_OPEN",
				"Desktop session must be opened before reading images",
			);
		}
		if (!this.options.readGeneratedImageChunk) return null;
		return this.options.readGeneratedImageChunk(imageId, offset, length);
	}

	async selectModel(sessionId: string, modelKey: string, reasoningLevel?: string | null): Promise<void> {
		if (!this.sessions.has(sessionId)) {
			throw new DesktopRemoteOperationError(
				"SESSION_NOT_OPEN",
				"Desktop session must be opened before selecting a model",
			);
		}
		if (!this.conversations.selectRemoteSessionModel) {
			throw new DesktopRemoteOperationError("MODEL_UNAVAILABLE", "Desktop model selection is unavailable");
		}
		const pairingId = this.options.pairingId;
		if (pairingId || reasoningLevel !== undefined) {
			if (!pairingId || !this.canInteract(sessionId, pairingId)) {
				throw new RemoteOperationError("forbidden", mainT("remote.questionUnavailable"));
			}
			await this.checkInteractionAccess(sessionId);
		}
		await this.conversations.selectRemoteSessionModel(sessionId, modelKey, reasoningLevel);
	}

	async readSuggestions(sessionId: string, signal?: AbortSignal): Promise<readonly string[]> {
		if (!this.sessions.has(sessionId)) {
			throw new DesktopRemoteOperationError(
				"SESSION_NOT_OPEN",
				"Desktop session must be opened before reading suggestions",
			);
		}
		return (await this.conversations.generateRemotePromptSuggestions?.(sessionId, signal)) ?? [];
	}

	async *prompt(
		sessionId: string,
		text: string,
		retryPreviousTurn = false,
		retryTargetMessageId?: string,
		remoteAttachments?: {
			readonly refs: readonly { readonly kind: "file" | "image"; readonly path: string }[];
			readonly images: readonly { readonly type: "image"; readonly data: string; readonly mimeType: string }[];
		},
	): AsyncIterable<DesktopRemotePromptEvent> {
		const managed = this.sessions.get(sessionId);
		if (!managed) throw new Error("Desktop session must be opened before prompting");
		if (this.activeTurns.has(sessionId) || this.deletingSessions.has(sessionId)) {
			throw new Error("Desktop session is already processing or being deleted");
		}
		const controller = new AbortController();
		this.activeTurns.set(sessionId, controller);
		try {
			if (retryPreviousTurn) {
				if (!this.conversations.replaceRemoteLastUserTurn) throw new Error("Remote retry is unavailable");
				if (retryTargetMessageId === undefined) throw new Error("Retry target is required");
				await this.conversations.replaceRemoteLastUserTurn(sessionId, retryTargetMessageId);
			}
		} catch (error) {
			this.activeTurns.delete(sessionId);
			throw error;
		}
		const queue = new AsyncPromptQueue();
		let observedTextDelta = false;
		let observedText = "";
		queue.push({ type: "state", payload: { state: "running" } });
		const hasRuntimeEvents = typeof this.conversations.subscribe === "function";
		const unsubscribe = this.conversations.subscribe?.(sessionId, (event) => {
			const mapped = mapRuntimeEvent(event, observedText);
			if (event.type === "message.delta") observedText += event.delta;
			if (event.channel === "assistant" && event.type === "text_delta") {
				observedText += event.delta;
			}
			if (mapped?.type === "delta") {
				observedTextDelta = true;
				if (
					event.type === "message.final" ||
					(event.channel === "assistant" && (event.type === "done" || event.type === "error"))
				) {
					observedText += mapped.text ?? "";
				}
			}
			if (mapped) queue.push(mapped);
		});
		const endRemoteTurn =
			this.options.pairingId && this.canInteract(sessionId, this.options.pairingId)
				? getDesktopUserQuestionBroker().beginRemoteTurn(sessionId)
				: undefined;
		const turn = this.conversations
			.runTurn({
				session: managed.session,
				prompt: {
					text,
					...(remoteAttachments?.refs.length ? { attachments: [...remoteAttachments.refs] } : {}),
					...(remoteAttachments?.images.length ? { images: [...remoteAttachments.images] } : {}),
				},
				timeoutMs: this.turnTimeoutMs,
				signal: controller.signal,
			})
			.then((result) => {
				void Promise.resolve()
					.then(() => this.conversations.generateRemoteSessionTitle?.(managed.session, text, result.assistantText))
					.catch(() => undefined);
				if ((!hasRuntimeEvents || !observedTextDelta) && result.assistantText) {
					queue.push({ type: "delta", text: result.assistantText });
				}
				queue.push({ type: "state", payload: { state: result.status, stopReason: result.stopReason } });
				return result;
			})
			.catch((error) => {
				throw error;
			})
			.finally(() => {
				unsubscribe?.();
				endRemoteTurn?.();
				queue.close();
				this.activeTurns.delete(sessionId);
			});
		try {
			for await (const event of queue) yield event;
			await turn;
		} finally {
			controller.abort();
			await turn.catch(() => undefined);
			this.activeTurns.delete(sessionId);
		}
	}

	async fileUploadWorkspace(sessionId: string): Promise<string> {
		const managed = this.sessions.get(sessionId);
		if (!managed?.canInteract || this.deletingSessions.has(sessionId))
			throw new RemoteOperationError("forbidden", "File upload requires a writable session");
		const { session } = managed;
		const access = await this.conversations.resolveSessionAccess?.(session.sessionPath, session.cwd);
		if (!access?.resume || !access.readHistory || this.sessions.get(sessionId) !== managed)
			throw new RemoteOperationError("forbidden", "File upload access changed");
		return session.cwd;
	}

	async storeRemotePromptAttachment(
		sessionId: string,
		fileName: string,
		mimeType: string,
		data: Buffer,
	): Promise<{ readonly kind: "file" | "image"; readonly path: string }> {
		const managed = this.sessions.get(sessionId);
		if (!managed)
			throw new DesktopRemoteOperationError(
				"SESSION_NOT_OPEN",
				"Desktop session must be opened before receiving attachments",
			);
		if (data.byteLength < 1 || data.byteLength > 12 * 1024 * 1024)
			throw new Error("Remote attachment exceeds the 12 MB limit");
		const path = await storeRemotePromptFile(managed.session.cwd, fileName, data);
		return { kind: mimeType.toLowerCase().startsWith("image/") ? "image" : "file", path };
	}

	async abort(sessionId: string): Promise<void> {
		this.activeTurns.get(sessionId)?.abort();
	}

	canInteract(sessionId: string, pairingId: string): boolean {
		const managed = this.sessions.get(sessionId);
		return Boolean(
			pairingId &&
				pairingId === this.options.pairingId &&
				this.options.canInteract?.() &&
				managed?.canInteract &&
				managed.session.sessionId === sessionId &&
				managed.session.source === "interactive" &&
				!this.deletingSessions.has(sessionId),
		);
	}

	async checkInteractionAccess(sessionId: string): Promise<void> {
		const session = this.sessions.get(sessionId)?.session;
		const access = session && (await this.conversations.resolveSessionAccess?.(session.sessionPath, session.cwd));
		if (
			!access?.readHistory ||
			!access.resume ||
			session !== this.sessions.get(sessionId)?.session ||
			!this.canInteract(sessionId, this.options.pairingId ?? "")
		) {
			throw new RemoteOperationError("forbidden", mainT("remote.questionUnavailable"));
		}
	}

	async resume(_sessionId: string, _lastEventSequence: number): Promise<void> {
		// Connection-level event replay is handled by RemoteConnection's ACK buffer.
	}

	async diagnostics(): Promise<Record<string, unknown>> {
		return {
			activeSessionCount: this.sessions.size,
			...this.readDeviceStatus?.(),
			cwd: this.options.cwd,
			osLabel: formatOsLabel(),
			cpu: cpus()[0]?.model,
			ram: formatMemory(totalmem()),
		};
	}
}

function formatErrorDetails(error: unknown): Record<string, unknown> {
	if (!(error instanceof Error)) return { value: String(error) };
	return {
		name: error.name,
		message: error.message,
		stack: error.stack,
		cause: error.cause instanceof Error ? formatErrorDetails(error.cause) : error.cause,
	};
}

function migrationImportError(stage: string, error: unknown): RemoteSessionMigrationImportError {
	const cause = error instanceof Error ? error : new Error(String(error));
	return new RemoteSessionMigrationImportError(`${stage}：${cause.message}`, { cause });
}

class AsyncPromptQueue implements AsyncIterable<DesktopRemotePromptEvent> {
	private readonly values: DesktopRemotePromptEvent[] = [];
	private readonly waiters: Array<(result: IteratorResult<DesktopRemotePromptEvent>) => void> = [];
	private closed = false;

	push(value: DesktopRemotePromptEvent): void {
		const waiter = this.waiters.shift();
		if (waiter) waiter({ value, done: false });
		else this.values.push(value);
	}

	close(): void {
		this.closed = true;
		while (this.waiters.length > 0) this.waiters.shift()?.({ value: undefined, done: true });
	}

	[Symbol.asyncIterator](): AsyncIterator<DesktopRemotePromptEvent> {
		return {
			next: async () => {
				const value = this.values.shift();
				if (value) return { value, done: false };
				if (this.closed) return { value: undefined, done: true };
				return await new Promise<IteratorResult<DesktopRemotePromptEvent>>((resolve) => this.waiters.push(resolve));
			},
		};
	}
}

function mapRuntimeEvent(event: SessionEvent, observedText = ""): DesktopRemotePromptEvent | undefined {
	if (event.channel === "assistant") {
		if (event.type === "text_delta") return { type: "delta", text: event.delta };
		if (event.type === "thinking_delta") {
			return { type: "state", payload: { state: "thinking", text: event.delta } };
		}
		if (event.type === "toolcall_start" || event.type === "toolcall_delta" || event.type === "toolcall_end") {
			const call = event.partial.content[event.contentIndex];
			if (call?.type !== "toolCall") return undefined;
			return {
				type: "tool",
				payload: {
					phase: event.type === "toolcall_start" ? "generating" : "arguments",
					toolCallId: call.id,
					toolName: call.name,
					...(event.type === "toolcall_start" ? {} : { args: preview(call.arguments) }),
				},
			};
		}
		if (event.type === "done" || event.type === "error") {
			const message = event.type === "done" ? event.message : event.error;
			const text = message.content
				.filter((part): part is { type: "text"; text: string } => part.type === "text")
				.map((part) => part.text)
				.join("");
			if (!text) return undefined;
			const missing = observedText && text.startsWith(observedText) ? text.slice(observedText.length) : text;
			const sources = collectTextSources(message.content);
			return missing || sources.length
				? { type: "delta", text: missing, ...(sources.length ? { sources } : {}) }
				: undefined;
		}
		return undefined;
	}
	if (event.type === "session.extension") {
		if (isCodingAgentMcpReloadStarted(event)) return { type: "state", payload: { state: "preparing" } };
		if (readCodingAgentMcpReloadFinished(event)) return { type: "state", payload: { state: "running" } };
		const tasks = readCodingAgentBackgroundTasksObservation(event);
		if (tasks) return { type: "state", payload: { state: tasks.length > 0 ? "background" : "running" } };
		const agents = readCodingAgentSubagentsObservation(event);
		if (agents) return { type: "state", payload: { state: agents.length > 0 ? "background" : "running" } };
	}
	switch (event.type) {
		case "message.delta":
			return { type: "delta", text: event.delta };
		case "message.final": {
			if (event.message.role !== "assistant") return undefined;
			const text = event.message.content
				.filter((part): part is { type: "text"; text: string } => part.type === "text")
				.map((part) => part.text)
				.join("");
			if (!text) return undefined;
			// A turn may contain several model calls. Emit only text not already
			// delivered as deltas, while preserving providers that report per-call text.
			const missing = observedText && text.startsWith(observedText) ? text.slice(observedText.length) : text;
			const sources = collectTextSources(event.message.content);
			return missing || sources.length
				? { type: "delta", text: missing, ...(sources.length ? { sources } : {}) }
				: undefined;
		}
		case "thinking.delta":
			return { type: "state", payload: { state: "thinking", text: event.delta } };
		case "toolcall.start":
			return {
				type: "tool",
				payload: { phase: "generating", toolCallId: event.toolCallId, toolName: event.toolName },
			};
		case "toolcall.args":
			return {
				type: "tool",
				payload: {
					phase: "arguments",
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: preview(event.args),
				},
			};
		case "tool.start":
			return {
				type: "tool",
				payload: {
					phase: "started",
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: preview(event.args),
				},
			};
		case "tool.update":
			return {
				type: "tool",
				payload: {
					phase: "updated",
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					result: preview(event.partialResult),
				},
			};
		case "tool.phase":
			return {
				type: "tool",
				payload: { phase: "phase", toolCallId: event.toolCallId, toolName: event.toolName, label: event.label },
			};
		case "tool.end": {
			const images = event.isError ? [] : extractGeneratedImageRefs(event.result);
			return {
				type: "tool",
				payload: {
					phase: event.isError ? "failed" : "completed",
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					result: preview(event.result),
					...(images.length > 0 ? { images } : {}),
					durationMs: event.durationMs,
				},
			};
		}
		case "retry.start":
			return {
				type: "state",
				payload: { state: "retrying", attempt: event.attempt, maxAttempts: event.maxAttempts },
			};
		case "retry.end":
			return { type: "state", payload: { state: "running" } };
		case "compaction.start":
			return { type: "state", payload: { state: "compacting" } };
		case "compaction.end":
			return { type: "state", payload: { state: "running" } };
		case "usage.update": {
			const input = event.input + event.cacheRead + event.cacheWrite;
			const reported = event.cacheUsageReporting === "read-only" || event.cacheUsageReporting === "read-write";
			return {
				type: "state",
				payload: {
					state: "usage",
					input,
					...(reported ? { cachedTokens: event.cacheRead } : {}),
					output: event.output,
					total: input + event.output,
					contextPercent: event.contextPercent,
				},
			};
		}
		case "session.lifecycle":
			if (event.phase === "agent_start" || event.phase === "turn_start")
				return { type: "state", payload: { state: "running" } };
			if (event.phase === "aborted") return { type: "state", payload: { state: "aborted" } };
			return undefined;
		default:
			return undefined;
	}
}

function preview(value: unknown): string {
	let text: string;
	try {
		if (typeof value === "string") {
			try {
				text = JSON.stringify(redactSensitive(JSON.parse(value)));
			} catch {
				text = value;
			}
		} else {
			text = JSON.stringify(redactSensitive(value)) ?? String(value);
		}
	} catch {
		text = String(value);
	}
	text = text
		.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[redacted]")
		.replace(
			/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|client[_-]?secret)\s*[:=]\s*["']?[^\s,"'}]+/gi,
			"$1=[redacted]",
		);
	return text.length > 1_200 ? `${text.slice(0, 1_200)}…` : text;
}

function extractGeneratedImageRefs(value: unknown): Array<{ id: string; mimeType: string }> {
	let parsed: unknown = value;
	if (typeof parsed === "string") {
		const marker = /<(agent567|vetta)-images>([\s\S]*?)<\/\1-images>/.exec(parsed);
		try {
			parsed = JSON.parse(marker?.[2] ?? parsed);
		} catch {
			return [];
		}
	}
	if (typeof parsed !== "object" || parsed === null) return [];
	const images = Array.isArray(parsed) ? parsed : (parsed as Record<string, unknown>).images;
	if (!Array.isArray(images)) return [];
	const seen = new Set<string>();
	return images.flatMap((entry) => {
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
		const { id, mimeType } = entry as Record<string, unknown>;
		if (typeof id !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(id) || seen.has(id)) return [];
		const safeMimeType = typeof mimeType === "string" && mimeType.startsWith("image/") ? mimeType : "image/png";
		seen.add(id);
		return [{ id, mimeType: safeMimeType }];
	});
}

function redactSensitive(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(redactSensitive);
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) =>
			/(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|secret|cookie)/i.test(key)
				? [key, "[redacted]"]
				: [key, redactSensitive(item)],
		),
	);
}

function formatMemory(bytes: number): string {
	const gigabytes = bytes / 1024 ** 3;
	if (gigabytes >= 1) return `${gigabytes.toFixed(1)} GB`;
	return `${Math.round(bytes / 1024 ** 2)} MB`;
}

function formatOsLabel(): string {
	const version = release();
	let name: string;
	switch (platform()) {
		case "win32":
			name = "Windows";
			break;
		case "darwin":
			name = "macOS";
			break;
		case "linux":
			name = "Linux";
			break;
		default:
			name = platform();
	}
	return `${name} (${version})`;
}
