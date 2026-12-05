import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
	type AgentCatalogSession,
	buildAgentProcess,
	isLocalAgentClient,
	listExternalAgentProfiles,
	readCodexCatalog,
} from "@567agent/agent-bridge";
import {
	type AgentAttempt,
	AgentTaskStore,
	agentTaskStatus,
	executeAgentTask,
	spawnAgentLineProcess,
} from "@567agent/agent-bridge/node";
import { getAgentDir } from "@567agent/coding-agent/config";

const HELP = `Run an installed coding agent over its structured local protocol.

Usage:
  567-agent agents clients
  567-agent agents catalog codex --cwd DIRECTORY [--cursor CURSOR]
  567-agent agents list [--client dsh|pi|codex|claude|opencode|antigravity] [--cwd DIRECTORY]
  567-agent agents run dsh|pi|codex|claude|opencode|antigravity --prompt TEXT [--cwd DIRECTORY]
  567-agent agents status TASK_ID
  567-agent agents resume TASK_ID --prompt TEXT

Run and resume accept --request-id UUID and --timeout-ms MILLISECONDS (default 600000).
DSH run accepts --provider and --model. OpenCode and Antigravity run accept --model MODEL_ID.
Antigravity run accepts --read-only for an explicit sandboxed, non-interactive review.
Ctrl+C requests cancellation.
Output is JSON Lines. Use agents list to find sessions started by 567 Agent.
`;

export async function runAgentBridgeCommand(argv: string[]): Promise<number> {
	const [command, ...args] = argv;
	if (!command || command === "--help" || command === "-h") {
		process.stdout.write(HELP);
		return 0;
	}
	try {
		const store = new AgentTaskStore(join(getAgentDir(), "agent-bridge", "tasks-v1"));
		if (command === "clients" && !args.length) {
			writeJson({ type: "clients", clients: listExternalAgentProfiles() });
			return 0;
		}
		if (command === "catalog") {
			const { values, positionals } = parseArgs({
				args,
				allowPositionals: true,
				options: {
					cwd: { type: "string" },
					cursor: { type: "string" },
				},
			});
			if (positionals.length !== 1 || positionals[0] !== "codex" || !values.cwd) {
				throw new Error("Use agents catalog codex --cwd DIRECTORY to read the native Codex catalog");
			}
			const cwd = localDirectory(values.cwd);
			const child = spawnAgentLineProcess(buildAgentProcess({ client: "codex", cwd, piSessionDir: "" }));
			const stop = () => {
				void child.kill();
			};
			process.on("SIGINT", stop);
			process.on("SIGTERM", stop);
			try {
				const page = await readCodexCatalog(child, cwd, values.cursor);
				const groups = new Map<
					string | undefined,
					{ section: AgentCatalogSession["section"]; sessions: AgentCatalogSession[] }
				>();
				for (const session of page.sessions) {
					const key = session.section?.id;
					const group = groups.get(key) ?? { section: session.section, sessions: [] };
					group.sessions.push(session);
					groups.set(key, group);
				}
				writeJson({
					type: "catalog",
					client: "codex",
					cwd,
					groups: [...groups.values()],
					nextCursor: page.nextCursor,
				});
				return 0;
			} finally {
				process.off("SIGINT", stop);
				process.off("SIGTERM", stop);
			}
		}
		if (command === "list") {
			const { values } = parseArgs({ args, options: { cwd: { type: "string" }, client: { type: "string" } } });
			if (values.client && !isLocalAgentClient(values.client))
				throw new Error("Use dsh, pi, codex, claude, opencode, or antigravity for --client");
			const cwd = values.cwd === undefined ? undefined : localDirectory(values.cwd);
			const groups = new Map<string, ReturnType<typeof summary>[]>();
			for (const attempt of store.list().sort((a, b) => b.task.updatedAt - a.task.updatedAt)) {
				if ((cwd && attempt.cwd !== cwd) || (values.client && values.client !== attempt.client)) continue;
				const group = groups.get(attempt.cwd) ?? [];
				group.push(summary(attempt));
				groups.set(attempt.cwd, group);
			}
			writeJson({ type: "groups", groups: [...groups].map(([cwd, sessions]) => ({ cwd, sessions })) });
			return 0;
		}
		if (command === "status" && args.length === 1 && args[0]) {
			const attempt = store.read(args[0].toLowerCase());
			if (!attempt) throw new Error("No external agent task has that ID");
			writeJson(detail(attempt));
			return 0;
		}
		if (command !== "run" && command !== "resume") throw new Error("See 567-agent agents --help");
		const { values, positionals } = parseArgs({
			args,
			allowPositionals: true,
			options: {
				prompt: { type: "string" },
				"request-id": { type: "string" },
				"timeout-ms": { type: "string" },
				cwd: { type: "string" },
				provider: { type: "string" },
				model: { type: "string" },
				"read-only": { type: "boolean" },
			},
		});
		if (
			command === "resume" &&
			(values.cwd !== undefined || values.provider !== undefined || values.model !== undefined)
		) {
			throw new Error("Resume uses the working directory and model route saved with the session");
		}
		const target = positionals[0];
		if (!target || positionals.length !== 1 || !values.prompt?.trim() || values.prompt.length > 64 * 1024) {
			throw new Error("Specify one client or task ID and a non-empty --prompt of at most 65536 characters");
		}
		const timeoutMs = Number(values["timeout-ms"] ?? 600_000);
		if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3_600_000)
			throw new Error("--timeout-ms must be between 1 and 3600000");
		const requestId = values["request-id"] ?? randomUUID();
		if (!/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu.test(requestId))
			throw new Error("--request-id must be a UUID");
		const normalizedRequestId = requestId.toLowerCase();
		const taskId = command === "resume" ? target.toLowerCase() : normalizedRequestId;
		const latest = store.read(taskId);
		const client = command === "resume" ? latest?.client : target;
		if (!isLocalAgentClient(client))
			throw new Error(
				command === "resume"
					? "No external agent task has that ID"
					: "Use dsh, pi, codex, claude, opencode, or antigravity",
			);
		const usesAcp = client === "antigravity" || client === "opencode";
		if (client !== "dsh" && values.provider !== undefined) throw new Error("--provider is for DSH");
		if (client !== "dsh" && !usesAcp && values.model !== undefined)
			throw new Error("--model is for DSH, OpenCode, or Antigravity");
		if (values.model !== undefined && (!values.model.trim() || values.model.length > 512))
			throw new Error("Specify a model ID between 1 and 512 characters");
		const cwd = localDirectory(latest && command === "resume" ? latest.cwd : (values.cwd ?? process.cwd()));
		const dshProvider = command === "resume" ? latest?.dshProvider : values.provider;
		const dshModel = command === "resume" ? latest?.dshModel : client === "dsh" ? values.model : undefined;
		const acpModel = command === "resume" ? latest?.acpModel : usesAcp ? values.model : undefined;
		const readOnlyAntigravity =
			command === "resume" ? latest?.readOnlyAntigravity : client === "antigravity" && values["read-only"] === true;
		if (values["read-only"] === true && client !== "antigravity") {
			throw new Error("--read-only is only supported for Antigravity review sessions");
		}
		const duplicate = store.read(taskId, normalizedRequestId);
		if (duplicate) {
			if (
				duplicate.client !== client ||
				duplicate.cwd !== cwd ||
				duplicate.task.prompt !== values.prompt ||
				duplicate.dshProvider !== dshProvider ||
				duplicate.dshModel !== dshModel ||
				duplicate.acpModel !== acpModel ||
				duplicate.readOnlyAntigravity !== readOnlyAntigravity ||
				(command === "resume" && duplicate.attempt === 1)
			) {
				throw new Error("The request ID already belongs to different input");
			}
			writeJson(detail(duplicate));
			return exitCode(agentTaskStatus(duplicate.task));
		}
		if (latest && (!latest.resumable || !latest.task.externalSessionId || latest.native?.agents.length !== 1)) {
			throw new Error(
				"This task has no confirmed resumable session. Check agents status for the last recorded outcome.",
			);
		}
		const abort = new AbortController();
		const stop = () => {
			abort.abort();
		};
		process.on("SIGINT", stop);
		process.on("SIGTERM", stop);
		process.stdout.on("error", stop);
		try {
			const finished = await executeAgentTask(store, {
				client,
				cwd,
				dshProvider,
				dshModel,
				acpModel,
				readOnlyAntigravity,
				taskId,
				requestId: normalizedRequestId,
				prompt: values.prompt,
				timeoutMs,
				signal: abort.signal,
				previous: latest,
				emit: (event, attempt) =>
					writeJson({ type: "event", taskId, executionId: attempt.task.executionId, ...event }),
			});
			if (!process.stdout.destroyed) writeJson(detail(finished));
			return exitCode(finished.task.status);
		} finally {
			process.off("SIGINT", stop);
			process.off("SIGTERM", stop);
			process.stdout.off("error", stop);
		}
	} catch (error) {
		process.stderr.write(`agents: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}

function localDirectory(path: string): string {
	const cwd = realpathSync(path);
	if (!statSync(cwd).isDirectory()) throw new Error("The local working directory must be a directory");
	return cwd;
}

function summary(attempt: AgentAttempt) {
	const { task } = attempt;
	return {
		taskId: task.taskId,
		client: attempt.client,
		status: agentTaskStatus(task),
		externalSessionId: task.externalSessionId,
		model: attempt.reportedModel,
		title: task.prompt.split("\n", 1)[0]?.slice(0, 160),
		updatedAt: task.updatedAt,
		resumable: attempt.resumable,
	};
}

function detail(attempt: AgentAttempt) {
	const { task } = attempt;
	return {
		type: "result",
		...summary(attempt),
		cwd: attempt.cwd,
		attempt: attempt.attempt,
		sessionId: task.sessionId,
		requestId: task.requestId,
		executionId: task.executionId,
		text: attempt.finalText,
		usage: attempt.usage,
		errorMessage:
			task.errorMessage ??
			(task.endedAt === undefined
				? "This execution may still be active or may have stopped without reporting a result"
				: undefined),
	};
}

function exitCode(status: string): number {
	if (status === "completed") return 0;
	if (status === "unconfirmed") return 2;
	if (status === "cancelled") return 130;
	return 1;
}

function writeJson(value: unknown): void {
	if (process.stdout.destroyed || process.stdout.writableLength > 8 * 1024 * 1024)
		throw new Error("External agent output consumer is unavailable");
	process.stdout.write(`${JSON.stringify(value)}\n`);
}
