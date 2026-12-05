import type { AgentCapabilities, AgentProcessSpec, AgentProtocol, LocalAgentClientId } from "./contracts.js";

export interface ExternalAgentProfile {
	readonly id: LocalAgentClientId;
	readonly label: string;
	readonly protocol: AgentProtocol;
	readonly defaultCommand: string;
	readonly capabilities: AgentCapabilities["capabilities"];
}

const common = ["session.create", "session.resume", "session.prompt", "session.observe"] as const;
const profiles: Record<LocalAgentClientId, ExternalAgentProfile> = {
	dsh: {
		id: "dsh",
		label: "DeepSeek Harness",
		protocol: "dsh-sdk-jsonrpc",
		defaultCommand: "dsh",
		capabilities: common,
	},
	pi: {
		id: "pi",
		label: "Pi",
		protocol: "pi-jsonl",
		defaultCommand: "pi",
		capabilities: [...common, "session.interrupt"],
	},
	codex: {
		id: "codex",
		label: "Codex",
		protocol: "codex-app-server",
		defaultCommand: "codex",
		capabilities: [...common, "session.interrupt"],
	},
	claude: {
		id: "claude",
		label: "Claude Code",
		protocol: "claude-stream-json",
		defaultCommand: "claude",
		capabilities: common,
	},
	opencode: {
		id: "opencode",
		label: "OpenCode",
		protocol: "acp-v1",
		defaultCommand: "opencode",
		capabilities: [...common, "session.interrupt"],
	},
	antigravity: {
		id: "antigravity",
		label: "Antigravity",
		protocol: "acp-v1",
		defaultCommand: "agy",
		capabilities: [...common, "session.interrupt"],
	},
};

export function isLocalAgentClient(client: unknown): client is LocalAgentClientId {
	return (
		client === "dsh" ||
		client === "pi" ||
		client === "codex" ||
		client === "claude" ||
		client === "opencode" ||
		client === "antigravity"
	);
}

export function getExternalAgentProfile(client: LocalAgentClientId): ExternalAgentProfile {
	if (!isLocalAgentClient(client)) throw new Error(`Unsupported external agent client: ${client}`);
	return profiles[client];
}

export function listExternalAgentProfiles(): readonly ExternalAgentProfile[] {
	return Object.values(profiles);
}

export function buildAgentProcess(options: {
	client: LocalAgentClientId;
	cwd: string;
	executable?: string;
	piSessionDir?: string;
	piExistingSessionPath?: string;
	resumeExternalSessionId?: string;
	newClaudeSessionId?: string;
	sandboxAntigravity?: boolean;
	readOnlyAntigravity?: boolean;
}): AgentProcessSpec {
	const { client, cwd, piSessionDir, resumeExternalSessionId } = options;
	const command = options.executable?.trim() || getExternalAgentProfile(client).defaultCommand;
	switch (client) {
		case "dsh":
			return { command, args: ["--profile", "sdk"], cwd };
		case "pi": {
			if (resumeExternalSessionId && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(resumeExternalSessionId)) {
				throw new Error("Invalid Pi session ID");
			}
			if (options.piExistingSessionPath) {
				return {
					command,
					args: [
						"--mode",
						"rpc",
						"--no-extensions",
						"--no-mcp",
						"--tools",
						"read,grep,find,ls",
						"--session",
						options.piExistingSessionPath,
					],
					cwd,
				};
			}
			const args = ["--mode", "rpc"];
			if (piSessionDir !== undefined) args.push("--session-dir", piSessionDir);
			if (resumeExternalSessionId) args.push("--session", resumeExternalSessionId);
			return { command, args, cwd };
		}
		case "codex":
			return { command, args: ["app-server"], cwd };
		case "claude":
			return {
				command,
				args: [
					"-p",
					"--output-format",
					"stream-json",
					"--verbose",
					"--input-format",
					"stream-json",
					...(resumeExternalSessionId
						? ["--resume", resumeExternalSessionId]
						: options.newClaudeSessionId
							? ["--session-id", options.newClaudeSessionId]
							: []),
				],
				cwd,
			};
		case "opencode":
			return { command, args: ["acp"], cwd };
		case "antigravity":
			return {
				command,
				args: [
					"acp",
					...(options.sandboxAntigravity ? ["--sandbox"] : []),
					...(options.readOnlyAntigravity ? ["--dangerously-skip-permissions"] : []),
				],
				cwd,
			};
	}
}
