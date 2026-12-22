import type {
	AcpDeliveryCheck,
	AgentAckStage,
	AgentErrorCode,
	AgentHistoryMessage,
	AgentModelCatalog,
	AgentReplayState,
	AgentSessionHistory,
	AgentStateFreshness,
	AgentTaskStatus,
	AgentTurnUsage,
	AgentWriterLockState,
	LocalAgentClientId,
} from "@567agent/agent-bridge";

export const AGENT_BRIDGE_CHANNELS = {
	SOURCES: "agent567:agent-bridge:sources",
	CATALOG: "agent567:agent-bridge:catalog",
	CREATE: "agent567:agent-bridge:create",
	FORK: "agent567:agent-bridge:fork",
	SAVED: "agent567:agent-bridge:saved",
	SET_SAVED: "agent567:agent-bridge:set-saved",
	HISTORY: "agent567:agent-bridge:history",
	MODELS: "agent567:agent-bridge:models",
	ASSERT_SEND_READY: "agent567:agent-bridge:assert-send-ready",
	SEND: "agent567:agent-bridge:send",
	RECENT: "agent567:agent-bridge:recent",
	CHAT_STATUS: "agent567:agent-bridge:chat-status",
	STATUS: "agent567:agent-bridge:status",
	CHECK_ACP_DELIVERY: "agent567:agent-bridge:check-acp-delivery",
	LIST_APPROVALS: "agent567:agent-bridge:list-approvals",
	RESPOND_TO_APPROVAL: "agent567:agent-bridge:respond-to-approval",
	SET_EXECUTABLE: "agent567:agent-bridge:set-executable",
} as const;

export const AGENT_BRIDGE_APPROVALS_CHANGED = "agent567:agent-bridge:approvals-changed";

export interface DesktopAgentScope {
	readonly hostId: string | null;
	readonly project: string;
	readonly client: LocalAgentClientId;
}

export interface DesktopAgentSources {
	readonly clients: readonly {
		readonly id: LocalAgentClientId;
		readonly label: string;
		readonly pluginId?: string;
		readonly defaultCommand?: string;
		readonly configuredExecutable?: string;
		readonly detectedExecutable?: string;
		readonly installation?: {
			readonly kind: "cli" | "desktop" | "config";
			readonly path: string;
		};
	}[];
	readonly historyClients?: readonly { readonly id: LocalAgentClientId; readonly label: string }[];
	readonly hosts: readonly { readonly id: string; readonly label: string }[];
	readonly projects: readonly { readonly path: string; readonly name?: string; readonly hostId: string | null }[];
}

export interface DesktopAgentSession {
	readonly selectionId: string;
	readonly targetId?: string;
	readonly displayId: string;
	readonly title?: string;
	readonly updatedAt?: number;
	readonly section?: { readonly id: string; readonly name: string };
	readonly model?: string;
	readonly modelProvider?: string;
	/** Whether the selected session can accept a new message through the bridge. */
	readonly sendable?: boolean;
	readonly readOnly?: boolean;
	readonly historyOnly?: boolean;
	readonly forkedFrom?: string;
	readonly stateFreshness?: AgentStateFreshness;
	readonly writerLockState?: AgentWriterLockState;
	readonly observedAt?: number;
}

export interface DesktopAgentCatalog {
	readonly sessions: readonly DesktopAgentSession[];
	readonly nextCursor?: string;
}

export interface DesktopAgentSend {
	readonly scope: DesktopAgentScope;
	readonly selectionId: string;
	readonly requestId: string;
	readonly prompt: string;
	readonly model?: string;
	readonly reasoningEffort?: string;
	readonly checkedUnconfirmedRequestId?: string;
	readonly targetId?: string;
	readonly expectedStateRevision?: string;
}

export interface DesktopAgentApproval {
	readonly approvalId: string;
	readonly requestId: string;
	readonly expiresAt: number;
	readonly scope: DesktopAgentScope;
	readonly hostLabel?: string;
	readonly sessionTitle?: string;
	readonly kind: "command" | "file_change" | "tool";
	readonly title: string;
	readonly details: string;
}

export interface DesktopAgentChatStatus {
	readonly delivery: DesktopAgentDelivery;
	readonly messages: readonly AgentHistoryMessage[];
	readonly truncated: boolean;
}

export interface DesktopAgentDelivery {
	readonly model?: string;
	readonly requestId: string;
	readonly targetId?: string;
	readonly sessionId?: string;
	readonly codexTurnId?: string;
	readonly externalMessageId?: string;
	readonly externalTurnId?: string;
	readonly ackStage?: AgentAckStage;
	readonly stateFreshness?: AgentStateFreshness;
	readonly replayState?: AgentReplayState;
	readonly lastBridgeSequence?: number;
	readonly writerLockState?: AgentWriterLockState;
	readonly stateRevision?: string;
	readonly observedAt?: number;
	readonly codexTurnInProgress?: boolean;
	readonly status: AgentTaskStatus;
	readonly prompt: string;
	readonly updatedAt: number;
	readonly text?: string;
	readonly usage?: AgentTurnUsage;
	readonly toolName?: string;
	readonly errorMessage?: string;
	readonly errorCode?: AgentErrorCode;
	readonly acpDeliveryChecks?: readonly AcpDeliveryCheck[];
}

export interface DesktopAcpDeliveryCheckResult {
	readonly delivery: DesktopAgentDelivery;
	readonly history?: AgentSessionHistory;
}

export interface DesktopAgentBridgeApi {
	sources(): Promise<DesktopAgentSources>;
	catalog(scope: DesktopAgentScope, cursor?: string): Promise<DesktopAgentCatalog>;
	create(scope: DesktopAgentScope): Promise<DesktopAgentSession>;
	fork(scope: DesktopAgentScope, selectionId: string): Promise<DesktopAgentSession>;
	saved(scope: DesktopAgentScope): Promise<readonly DesktopAgentSession[]>;
	setSaved(scope: DesktopAgentScope, selectionId: string, save: boolean): Promise<void>;
	history(scope: DesktopAgentScope, selectionId: string): Promise<AgentSessionHistory>;
	models(scope: DesktopAgentScope, selectionId: string): Promise<AgentModelCatalog>;
	assertSendReady(scope: DesktopAgentScope, selectionId: string): Promise<void>;
	send(request: DesktopAgentSend): Promise<DesktopAgentDelivery>;
	recent(scope: DesktopAgentScope): Promise<readonly DesktopAgentDelivery[]>;
	chatStatus(
		scope: DesktopAgentScope,
		selectionId: string,
		requestId?: string,
	): Promise<DesktopAgentChatStatus | null>;
	status(scope: DesktopAgentScope, selectionId: string, requestId?: string): Promise<DesktopAgentDelivery | null>;
	checkAcpDelivery(
		scope: DesktopAgentScope,
		selectionId: string,
		requestId: string,
	): Promise<DesktopAcpDeliveryCheckResult>;
	listApprovals(): Promise<readonly DesktopAgentApproval[]>;
	onApprovalsChanged(handler: () => void): () => void;
	respondToApproval(approvalId: string, approved: boolean): Promise<boolean>;
	setExecutablePath(client: LocalAgentClientId, path: string | null): Promise<void>;
}
