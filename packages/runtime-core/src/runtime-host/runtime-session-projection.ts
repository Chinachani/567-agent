import type { Message } from "@567agent/ai";
import type { ContextCompositionReport } from "../context-composition/contracts.js";
import type { HistoryEntry } from "../contracts.js";
import { selectConversationDocumentMessages } from "../conversation/commands.js";
import { applyStoredEventToConversationDocument, type ConversationDocument } from "../conversation/document.js";
import { projectConversationDocumentHistory } from "../conversation/history-projection.js";
import type { StoredConversation, StoredSessionEvent } from "../kernel/contracts.js";
import type { ContextCompactionEligibility } from "../session-context-state.js";
import type { PositionedDialogueMessage, RuntimeSessionState } from "./session-ports.js";

export interface RuntimeSessionIdentity {
	/** 持久化 Session 所属的平级主 Agent；revision/Instance 仍由运行时代际管理。 */
	readonly agentId?: string;
	readonly cwd?: string;
	/** 宿主持有的持久化会话制品位置；Runtime 不解释其格式。 */
	readonly sessionDirectory?: string;
	readonly sessionPath?: string;
	readonly parentSessionPath?: string;
	readonly parentEntryId?: string;
}

export type RuntimeDynamicState = Pick<
	RuntimeSessionState,
	"contextPercent" | "contextWindow" | "contextTokens" | "activeToolNames"
> & {
	readonly contextComposition?: ContextCompositionReport;
};

/** 由 Runtime Composition Root 提供上下文和当前 Snapshot 的实时只读状态。 */
export interface RuntimeStateSource {
	read(): RuntimeDynamicState;
	readCompactionEligibility?(document: ConversationDocument): ContextCompactionEligibility;
}

/**
 * 已持久化 Conversation 的同步消息投影。
 *
 * Repository 仍是事实来源；Backend 创建或恢复完成后先加载一次，随后只在
 * 会话文档事件已成功持久化并发布时更新投影，因此 RuntimeHost 无需把既有同步
 * 读取 API 改成异步，也不会在每次读取时重新访问文件。
 */
export class RuntimeSessionProjection {
	private sessionId: string;
	private messages: Message[];
	private dialogue: PositionedDialogueMessage[];
	private document: ConversationDocument;

	constructor(conversation: StoredConversation, document: ConversationDocument) {
		assertMatchingConversation(conversation, document);
		this.sessionId = conversation.sessionId;
		this.messages = [...selectConversationDocumentMessages(document)];
		this.dialogue = collectDialogue(this.messages);
		this.document = document;
	}

	apply(event: StoredSessionEvent): void {
		if (event.sessionId !== this.sessionId) {
			throw new Error(`Projection ${this.sessionId} cannot apply event for ${event.sessionId}`);
		}
		const document = applyStoredEventToConversationDocument(this.document, event, this.document.journalVersion + 1);
		if (event.type === "message.appended") {
			const { message } = event;
			if (message.role === "user" || message.role === "assistant") {
				this.dialogue.push({ index: this.messages.length, message });
			}
			this.messages.push(event.message);
		}
		this.document = document;
	}

	replaceDocument(document: ConversationDocument): void {
		if (document.identity.sessionId !== this.sessionId) {
			throw new Error(`Projection ${this.sessionId} cannot use document for ${document.identity.sessionId}`);
		}
		if (document.journalVersion < this.document.journalVersion) {
			throw new Error(
				`Document journal ${document.journalVersion} is behind projection ${this.document.journalVersion}`,
			);
		}
		this.replaceSnapshot(document);
	}

	replaceConversation(conversation: StoredConversation, document: ConversationDocument): void {
		assertMatchingConversation(conversation, document);
		this.replaceSnapshot(document);
	}

	private replaceSnapshot(document: ConversationDocument): void {
		const messages = [...selectConversationDocumentMessages(document)];
		const dialogue = collectDialogue(messages);
		this.sessionId = document.identity.sessionId;
		this.document = document;
		this.messages = messages;
		this.dialogue = dialogue;
	}

	readMessages(): readonly Message[] {
		return [...this.messages];
	}

	readDialogueMessagePage(offset: number, limit: number): readonly PositionedDialogueMessage[] {
		return this.dialogue.slice(offset, offset + limit);
	}

	readMessageCount(): number {
		return this.messages.length;
	}

	readHistory(): readonly HistoryEntry[] {
		return projectConversationDocumentHistory(this.document);
	}

	readDocument(): ConversationDocument {
		return this.document;
	}
}

function collectDialogue(messages: readonly Message[]): PositionedDialogueMessage[] {
	const dialogue: PositionedDialogueMessage[] = [];
	for (const [index, message] of messages.entries()) {
		if (message.role === "user" || message.role === "assistant") dialogue.push({ index, message });
	}
	return dialogue;
}

function assertMatchingConversation(conversation: StoredConversation, document: ConversationDocument): void {
	if (conversation.sessionId !== document.identity.sessionId) {
		throw new Error(`Conversation ${conversation.sessionId} does not match document ${document.identity.sessionId}`);
	}
	if (conversation.version !== document.journalVersion) {
		throw new Error(
			`Conversation version ${conversation.version} does not match document journal ${document.journalVersion}`,
		);
	}
}
