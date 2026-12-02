import { type AgentApproval, approvalDetails, approvalId, operationText } from "./approval.js";
import { record, type WireRecord } from "./process.js";

export function codexFileDetails(item: WireRecord, cwd: string): string | undefined {
	if (
		item.status !== "inProgress" ||
		!Array.isArray(item.changes) ||
		!item.changes.length ||
		item.changes.length > 32
	) {
		return;
	}
	const changes = [];
	for (const value of item.changes) {
		const change = record(value);
		const kind = record(change.kind);
		if (
			!operationText(change.path) ||
			typeof change.diff !== "string" ||
			change.diff.length > 16 * 1024 ||
			Object.keys(change).length !== 3
		)
			return;
		if (kind.type === "update") {
			if (Object.keys(kind).some((key) => key !== "type" && key !== "move_path")) return;
			if (kind.move_path != null && !operationText(kind.move_path)) return;
		} else if ((kind.type !== "add" && kind.type !== "delete") || Object.keys(kind).length !== 1) return;
		changes.push({ path: change.path, kind, diff: change.diff });
	}
	return approvalDetails({ cwd, changes });
}

export function codexApproval(
	method: string,
	params: WireRecord,
	threadId: string,
	turnId: string,
	cwd: string,
	fileItems: ReadonlyMap<string, string | undefined>,
): AgentApproval | undefined {
	if (params.threadId !== threadId || params.turnId !== turnId) return;
	const operationId = approvalId(params.itemId);
	if (!operationId) return;
	const accept = { decision: "accept" };
	if (method === "item/fileChange/requestApproval" && params.grantRoot == null) {
		const details = fileItems.get(operationId);
		if (details)
			return { request: { kind: "file_change", operationId, title: "Apply file changes", details }, accept };
	}
	if (method !== "item/commandExecution/requestApproval") return;
	const environmentId = params.environmentId;
	if (
		(params.kind != null && params.kind !== "command") ||
		params.approvalId != null ||
		(environmentId != null && environmentId !== "local") ||
		params.networkApprovalContext != null ||
		params.additionalPermissions != null ||
		params.proposedNetworkPolicyAmendments != null ||
		(params.availableDecisions != null &&
			(!Array.isArray(params.availableDecisions) || !params.availableDecisions.includes("accept"))) ||
		(params.reason != null && !operationText(params.reason)) ||
		!operationText(params.command) ||
		params.cwd !== cwd
	)
		return;
	const details = approvalDetails({ command: params.command, cwd, environmentId, reason: params.reason ?? undefined });
	if (details) return { request: { kind: "command", operationId, title: "Run command", details }, accept };
}
