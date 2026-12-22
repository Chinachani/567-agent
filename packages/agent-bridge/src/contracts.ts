import type { AgentTurnUsage } from "./usage.js";

export type LocalAgentClientId = "dsh" | "pi" | "codex" | "claude" | "opencode" | "antigravity";
export type ExternalAgentClientId = LocalAgentClientId | "claude" | "opencode" | "antigravity";

export type AgentHost = { readonly kind: "local" } | { readonly kind: "ssh"; readonly hostId: string };

export type AgentProtocol =
	| "dsh-sdk-jsonrpc"
	| "pi-jsonl"
	| "codex-app-server"
	| "claude-stream-json"
	| "acp-v1"
	| "acp-v2"
	| "opencode-http-sse";

export type AgentStateFreshness = "live_stream" | "live_rpc" | "replayed" | "cached_snapshot" | "deactivated_readonly";

export type AgentWriterLockState = "free" | "busy_local" | "busy_remote" | "unknown";

export type AgentAckStage =
	| "persisted_local"
	| "dispatched"
	| "accepted_by_agent"
	| "streaming"
	| "completed"
	| "unconfirmed"
	| "failed"
	| "cancelled";

export type AgentReplayState = "idle" | "replaying" | "complete" | "unavailable";

export interface AgentTarget {
	readonly id: string;
	readonly client: ExternalAgentClientId;
	readonly label: string;
	readonly host: AgentHost;
	readonly cwd: string;
	readonly executable?: string;
	readonly clientVersion?: string;
}

export type AgentCapability =
	| "session.create"
	| "session.resume"
	| "session.prompt"
	| "session.interrupt"
	| "session.observe"
	| "session.approval"
	| "session.subagents"
	| "session.working-directory";

export interface AgentCapabilities {
	readonly client: ExternalAgentClientId;
	readonly protocol: AgentProtocol;
	readonly version?: string;
	readonly capabilities: readonly AgentCapability[];
}

export type AgentTaskStatus =
	| "queued"
	| "starting"
	| "running"
	| "waiting_user"
	| "waiting_external"
	| "completed"
	| "failed"
	| "cancelled"
	| "unconfirmed";

export type AgentErrorCode = "session_writer_conflict";

export interface AgentApprovalRequest {
	readonly kind: "command" | "file_change" | "tool";
	readonly operationId: string;
	readonly title: string;
	readonly details: string;
	/** A verified read-only operation inside the selected project. */
	readonly reviewable?: boolean;
}

export type AcpDeliveryCheck = { readonly checkedAt: number } & (
	| { readonly outcome: "read"; readonly messageCount: number; readonly truncated: boolean }
	| { readonly outcome: "unavailable" | "failed" }
);

export interface AgentTask {
	readonly taskId: string;
	readonly executionId: string;
	readonly requestId: string;
	readonly targetId: string;
	readonly parentTaskId?: string;
	readonly sessionId?: string;
	readonly externalSessionId?: string;
	readonly codexTurnId?: string;
	readonly dshMessageId?: string;
	readonly externalMessageId?: string;
	readonly externalTurnId?: string;
	readonly workspaceId?: string;
	readonly ackStage?: AgentAckStage;
	readonly lastBridgeSequence?: number;
	readonly stateFreshness?: AgentStateFreshness;
	readonly replayState?: AgentReplayState;
	readonly status: AgentTaskStatus;
	readonly prompt: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly endedAt?: number;
	readonly errorMessage?: string;
	readonly errorCode?: AgentErrorCode;
}

export interface AgentSession {
	readonly sessionId: string;
	readonly targetId: string;
	readonly externalSessionId: string;
	readonly cwd: string;
	readonly status: "idle" | "running" | "waiting_user" | "waiting_external" | "completed" | "failed" | "closed";
	readonly lastEventSequence: number;
}

export type AgentEvent =
	| { readonly type: "session_started"; readonly session: AgentSession }
	| { readonly type: "status"; readonly status: AgentSession["status"]; readonly detail?: string }
	| { readonly type: "text_delta"; readonly text: string }
	| { readonly type: "thinking_delta"; readonly text: string }
	| { readonly type: "tool_started"; readonly toolName: string; readonly callId?: string }
	| {
			readonly type: "tool_output";
			readonly text: string;
			readonly isError?: boolean;
			readonly callId?: string;
			/** ACP updates replace the previous display state of this call. Other protocols send deltas. */
			readonly snapshot?: Pick<AgentHistoryMessage, "toolName" | "toolStatus">;
	  }
	| {
			readonly type: "subagent";
			readonly childSessionId: string;
			readonly status: "started" | "completed";
			readonly parentSessionId?: string;
	  }
	| { readonly type: "completed"; readonly text?: string }
	| { readonly type: "failed"; readonly message: string };

export interface SequencedAgentEvent {
	readonly sequence: number;
	readonly at: number;
	readonly event: AgentEvent;
}

export interface AgentPromptOptions {
	readonly requestId: string;
	readonly prompt: string;
}

export interface AgentProcessSpec {
	readonly command: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly env?: Readonly<Record<string, string>>;
}

export interface AgentCatalogSession {
	readonly externalSessionId: string;
	readonly cwd: string;
	readonly targetId?: string;
	readonly title?: string;
	readonly updatedAt?: number;
	readonly section?: { readonly id: string; readonly name: string };
	readonly model?: string;
	readonly modelProvider?: string;
	readonly stateFreshness?: AgentStateFreshness;
	readonly writerLockState?: AgentWriterLockState;
	readonly observedAt?: number;
}

export interface AgentReasoningOptions {
	readonly current?: string;
	readonly default?: string;
	readonly options: readonly { readonly id: string; readonly label: string }[];
}

export interface AgentModelCatalog {
	readonly current?: string;
	readonly reasoning?: AgentReasoningOptions;
	readonly options: readonly {
		readonly id: string;
		readonly label: string;
		readonly reasoning?: AgentReasoningOptions;
	}[];
}

export interface AgentHistoryMessage {
	readonly toolName?: string;
	readonly toolStatus?: "pending" | "in_progress" | "completed" | "failed";
	readonly callId?: string;
	/** Native turn identity when the history protocol provides it. */
	readonly turnId?: string;
	readonly role: "user" | "assistant" | "tool" | "thinking";
	readonly text: string;
	readonly at?: number;
	readonly model?: string;
	readonly modelProvider?: string;
	readonly usage?: AgentTurnUsage;
	/** Estimate saved by the originating client, in USD. */
	readonly estimatedCostUsd?: number;
	/** 567 Agent's estimate at the public catalog's base rates, in USD. */
	readonly offlineEstimateUsd?: number;
}

export interface AgentHistoryUsageSummary {
	readonly usage?: AgentTurnUsage;
	readonly turnsWithUsage: number;
	readonly complete: boolean;
}

export interface AgentSessionHistory {
	readonly externalSessionId: string;
	readonly cwd: string;
	readonly model?: string;
	readonly modelProvider?: string;
	readonly messages: readonly AgentHistoryMessage[];
	readonly truncated: boolean;
	readonly stateFreshness?: AgentStateFreshness;
	readonly replayState?: AgentReplayState;
	readonly observedAt?: number;
	readonly usageSummary?: {
		readonly own: AgentHistoryUsageSummary;
		readonly withSubagents?: AgentHistoryUsageSummary & { readonly subagents: number };
	};
}

export interface AgentCatalogPage {
	readonly sessions: readonly AgentCatalogSession[];
	readonly nextCursor?: string;
}
