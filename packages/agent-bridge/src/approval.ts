import type { AgentApprovalRequest } from "./contracts.js";
import type { WireRecord } from "./process.js";

export type RequestAgentApproval = (request: AgentApprovalRequest, signal: AbortSignal) => Promise<boolean>;

/** How 567 Agent handles permission requests from an external ACP session. */
export type AgentApprovalMode = "review" | "ask" | "deny";

export function isAgentApprovalMode(value: unknown): value is AgentApprovalMode {
	return value === "review" || value === "ask" || value === "deny";
}

export interface AgentApproval {
	readonly request: AgentApprovalRequest;
	readonly accept: WireRecord;
}

export type ResolveAgentApproval = (method: string, params: WireRecord) => AgentApproval | undefined;

// Refuse details that cannot be shown in full. Literal control characters are escaped by JSON.
export function approvalDetails(value: WireRecord): string | undefined {
	const details = JSON.stringify(value, null, 2);
	if (details.length > 16 * 1024 || /\p{Cf}/u.test(details)) return;
	return details;
}

export function approvalId(value: unknown): string | undefined {
	if (typeof value === "string" && value.length <= 512 && value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value)) {
		return value;
	}
}

export function operationText(value: unknown): value is string {
	return typeof value === "string" && value.length <= 16 * 1024 && value.trim().length > 0;
}
