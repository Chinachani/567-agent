import type { ErrorBlock } from "@shared/store/atoms";

export type ErrorSeverity = "warning" | "error" | "critical";
export type PresentedErrorKind =
	| ErrorBlock["kind"]
	| "run_limit"
	| "tool_round_limit"
	| "persistence"
	| "empty_response"
	| "non_stream_response";

export function presentChatError(block: ErrorBlock): { kind: PresentedErrorKind; severity: ErrorSeverity } {
	const code = block.details?.code?.toLowerCase();
	if (block.details?.providerCode === "non_stream_response") return { kind: "non_stream_response", severity: "error" };
	if (block.details?.providerCode === "empty_completion" || block.details?.providerCode === "empty_provider_stream")
		return { kind: "empty_response", severity: "error" };
	if (code === "turn_persistence") return { kind: "persistence", severity: "critical" };
	if (code === undefined || code === "turn_failed") {
		if (/^Agent run ended with status:\s*max_tool_rounds(?:\s|$)/i.test(block.text))
			return { kind: "tool_round_limit", severity: "warning" };
		if (/^Agent run ended with status:\s*max_model_calls(?:\s|$)/i.test(block.text))
			return { kind: "run_limit", severity: "error" };
	}
	if (block.kind === "rate_limit" || block.kind === "network" || block.kind === "server") {
		return { kind: block.kind, severity: "warning" };
	}
	return { kind: block.kind, severity: "error" };
}
