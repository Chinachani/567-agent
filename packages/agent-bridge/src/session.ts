import { openAcp } from "./acp.js";
import type { RequestAgentApproval } from "./approval.js";
import { openClaude } from "./claude.js";
import { openCodex } from "./codex.js";
import type { LocalAgentClientId } from "./contracts.js";
import { openDsh } from "./dsh.js";
import { openPi } from "./pi.js";
import { JsonRpcLineClient, type LineProcess } from "./process.js";
import type { ExternalAgentSession } from "./turn.js";

export interface OpenExternalAgentOptions {
	readonly client: LocalAgentClientId;
	readonly cwd: string;
	readonly sessionId: string;
	readonly resumeExternalSessionId?: string;
	readonly checkPiSessionFile?: (path: string) => Promise<void>;
	readonly checkCwd?: (cwd: string) => Promise<void>;
	readonly dshProvider?: string;
	readonly dshModel?: string;
	readonly acpModel?: string;
	readonly codexModel?: string;
	readonly reasoningEffort?: string;
	readonly idempotencyKey?: string;
	readonly localManagedCodex?: boolean;
	readonly requestApproval?: RequestAgentApproval;
}

/** The caller owns process creation and termination if session negotiation fails. */
export async function openExternalAgentSession(
	process: LineProcess,
	options: OpenExternalAgentOptions,
): Promise<ExternalAgentSession> {
	const { client, cwd, resumeExternalSessionId } = options;
	const wire =
		client === "claude"
			? undefined
			: new JsonRpcLineClient(process, client === "codex" ? "codex" : client === "pi" ? "pi" : "jsonrpc");
	try {
		switch (client) {
			case "dsh":
				return await openDsh(wire!, {
					cwd,
					externalSessionId: resumeExternalSessionId ?? `session-${options.sessionId.replaceAll("-", "")}`,
					resume: resumeExternalSessionId !== undefined,
					checkCwd: options.checkCwd,
					provider: options.dshProvider ?? "deepseek-official",
					model: options.dshModel ?? "deepseek-v4-flash",
				});
			case "pi":
				return await openPi(wire!, resumeExternalSessionId, options.checkPiSessionFile);
			case "codex":
				return await openCodex(
					wire!,
					cwd,
					resumeExternalSessionId,
					options.checkCwd,
					options.localManagedCodex,
					options.requestApproval,
					options.codexModel,
					options.reasoningEffort,
				);
			case "claude":
				return await openClaude(process, { externalSessionId: resumeExternalSessionId ?? options.sessionId });
			case "opencode":
			case "antigravity":
				return await openAcp(wire!, client, {
					cwd,
					externalSessionId: resumeExternalSessionId,
					checkCwd: options.checkCwd,
					model: options.acpModel,
					reasoningEffort: options.reasoningEffort,
					idempotencyKey: options.idempotencyKey,
					requestApproval: options.requestApproval,
				});
		}
	} catch (error) {
		wire?.dispose();
		throw error;
	}
}
