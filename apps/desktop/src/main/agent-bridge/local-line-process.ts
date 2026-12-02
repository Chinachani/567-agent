import type { AgentProcessSpec } from "@567agent/agent-bridge";
import { AgentExecutableNotFoundError, agentCliFallbacks, spawnAgentLineProcess } from "@567agent/agent-bridge/node";
import { mainT } from "../i18n/messages.js";

const LINUX_CODEX_EXECUTABLES = ["/usr/lib/chatgpt/resources/codex"];

export async function openLocalAgentProcess(spec: AgentProcessSpec) {
	const fallbacks = [
		...agentCliFallbacks(spec.command),
		...(process.platform === "linux" && spec.command === "codex" ? LINUX_CODEX_EXECUTABLES : []),
	];
	try {
		return spawnAgentLineProcess(spec, fallbacks);
	} catch (error) {
		if (!(error instanceof AgentExecutableNotFoundError)) throw error;
		throw new Error(mainT("agentBridge.localClientMissing", { command: error.command }), { cause: error });
	}
}
