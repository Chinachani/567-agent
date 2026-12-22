import type { AgentProcessSpec } from "@567agent/agent-bridge";
import { AgentExecutableNotFoundError, spawnAgentLineProcess } from "@567agent/agent-bridge/node";
import { electronProxyResolver, resolveChildProcessProxyEnv } from "../child-process-proxy.js";
import { mainT } from "../i18n/messages.js";

export async function openLocalAgentProcess(spec: AgentProcessSpec) {
	try {
		const proxy = await resolveChildProcessProxyEnv(
			electronProxyResolver,
			{ ...process.env, ...spec.env },
			"https://daily-cloudcode-pa.googleapis.com",
		);
		return spawnAgentLineProcess({ ...spec, env: { ...proxy.env, ...spec.env } });
	} catch (error) {
		if (!(error instanceof AgentExecutableNotFoundError)) throw error;
		throw new Error(mainT("agentBridge.localClientMissing", { command: error.command }), { cause: error });
	}
}
