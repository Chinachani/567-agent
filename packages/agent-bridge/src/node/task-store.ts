import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SubagentRecoveryState } from "@567agent/runtime-subagents";
import { z } from "zod";
import {
	type AcpDeliveryCheck,
	type AgentAckStage,
	type AgentReplayState,
	type AgentStateFreshness,
	type AgentTask,
	isLocalAgentClient,
	type LocalAgentClientId,
} from "../index.js";
import { agentTurnUsageSchema } from "../usage.js";

const localClient = z.custom<LocalAgentClientId>(isLocalAgentClient);
const id = z.string().uuid();
const MAX_ACP_DELIVERY_CHECKS = 10;
const acpDeliveryCheck = z.discriminatedUnion("outcome", [
	z.object({
		checkedAt: z.number(),
		outcome: z.literal("read"),
		messageCount: z.number().int().nonnegative(),
		truncated: z.boolean(),
	}),
	z.object({ checkedAt: z.number(), outcome: z.enum(["unavailable", "failed"]) }),
]);
const nativeId = z.union([id, z.string().regex(/^pending-external-[^/\\]{1,128}$/u)]);
const ackStage = z.enum([
	"persisted_local",
	"dispatched",
	"accepted_by_agent",
	"streaming",
	"completed",
	"unconfirmed",
	"failed",
	"cancelled",
]);
const stateFreshness = z.enum(["live_stream", "live_rpc", "replayed", "cached_snapshot", "deactivated_readonly"]);
const replayState = z.enum(["idle", "replaying", "complete", "unavailable"]);
const nativeState = z.object({
	agents: z
		.array(
			z.object({
				id: nativeId,
				taskName: z.literal("external"),
				path: z.literal("/root/external"),
				agentType: localClient,
				status: z.enum(["queued", "pending", "running", "completed", "failed", "interrupted"]),
				task: z.string(),
				parentSessionId: id,
				startedAt: z.number(),
				endedAt: z.number().optional(),
				finalText: z.string().optional(),
				errorMessage: z.string().optional(),
				generation: z.number().int().nonnegative(),
				usage: z.object({
					input: z.number(),
					output: z.number(),
					cacheRead: z.number(),
					cacheWrite: z.number(),
					costTotal: z.number(),
				}),
			}),
		)
		.max(1),
	delivered: z.array(z.object({ id: nativeId, generation: z.number().int().nonnegative() })),
});
const state = z.object({
	version: z.literal(1),
	attempt: z.number().int().positive(),
	client: localClient,
	cwd: z.string(),
	dshProvider: z.string().optional(),
	dshModel: z.string().optional(),
	acpModel: z.string().optional(),
	reasoningEffort: z.string().max(128).optional(),
	readOnlyAntigravity: z.boolean().optional(),
	reportedModel: z.string().optional(),
	task: z.object({
		taskId: id,
		requestId: id,
		executionId: id,
		targetId: z.string(),
		sessionId: id.optional(),
		externalSessionId: z.string().optional(),
		codexTurnId: z.string().min(1).max(512).optional(),
		dshMessageId: z.string().min(1).max(512).optional(),
		externalMessageId: z.string().min(1).max(512).optional(),
		externalTurnId: z.string().min(1).max(512).optional(),
		ackStage: ackStage.optional(),
		lastBridgeSequence: z.number().int().nonnegative().optional(),
		stateFreshness: stateFreshness.optional(),
		replayState: replayState.optional(),
		status: z.enum([
			"queued",
			"starting",
			"running",
			"waiting_user",
			"waiting_external",
			"completed",
			"cancelled",
			"failed",
			"unconfirmed",
		]),
		prompt: z.string(),
		createdAt: z.number(),
		updatedAt: z.number(),
		endedAt: z.number().optional(),
		errorMessage: z.string().optional(),
		errorCode: z.literal("session_writer_conflict").optional(),
	}),
	native: nativeState.optional(),
	finalText: z.string().optional(),
	usage: agentTurnUsageSchema.optional(),
	acpDeliveryChecks: z.array(acpDeliveryCheck).max(MAX_ACP_DELIVERY_CHECKS).optional(),
	resumable: z.boolean(),
});

export type AgentAttempt = z.infer<typeof state>;

export function agentTaskStatus(task: AgentTask): AgentTask["status"] {
	return task.endedAt === undefined ? "unconfirmed" : task.status;
}

export function agentAckStage(task: AgentTask): AgentAckStage {
	if (task.ackStage) return task.ackStage;
	if (task.endedAt === undefined) {
		if (task.codexTurnId || task.dshMessageId || task.externalMessageId || task.externalTurnId)
			return "accepted_by_agent";
		return "unconfirmed";
	}
	if (task.status === "completed") return "completed";
	if (task.status === "cancelled") return "cancelled";
	if (task.status === "failed") return "failed";
	return "dispatched";
}

export function agentStateFreshness(task: AgentTask, active = false): AgentStateFreshness {
	if (active) return "live_stream";
	if (task.stateFreshness) return task.stateFreshness;
	return task.endedAt === undefined ? "replayed" : "cached_snapshot";
}

export function agentReplayState(task: AgentTask): AgentReplayState {
	if (task.replayState) return task.replayState;
	return task.endedAt === undefined ? "unavailable" : "complete";
}

export class AgentTaskStore {
	constructor(readonly root: string) {}

	read(taskId: string, requestId?: string): AgentAttempt | undefined {
		const directory = this.taskDir(taskId);
		const attempts = readEntries(directory)
			.map((entry) => /^attempt-(\d+)\.json$/u.exec(entry.name)?.[1])
			.filter((number) => number !== undefined)
			.map(Number);
		for (const attempt of attempts.sort((a, b) => b - a)) {
			const record = state.parse(JSON.parse(readFileSync(this.path(taskId, attempt), "utf8")));
			if (record.task.taskId !== taskId || record.attempt !== attempt)
				throw new Error("Invalid external agent task identity");
			if (!requestId || record.task.requestId === requestId) return record;
		}
		return undefined;
	}

	list(): AgentAttempt[] {
		return readEntries(this.root).flatMap((entry) => {
			if (!entry.isDirectory() || !id.safeParse(entry.name).success) return [];
			const attempt = this.read(entry.name);
			return attempt ? [attempt] : [];
		});
	}

	claim(attempt: AgentAttempt): void {
		this.write(attempt, true);
	}

	save(attempt: AgentAttempt): void {
		this.write(attempt, false);
	}

	recordAcpDeliveryCheck(attempt: AgentAttempt, check: AcpDeliveryCheck): AgentAttempt {
		const acpDeliveryChecks = [...(attempt.acpDeliveryChecks ?? []), check].slice(-MAX_ACP_DELIVERY_CHECKS);
		const updated = { ...attempt, acpDeliveryChecks };
		this.save(updated);
		return updated;
	}

	private write(attempt: AgentAttempt, exclusive: boolean): void {
		const directory = this.taskDir(attempt.task.taskId);
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		const destination = this.path(attempt.task.taskId, attempt.attempt);
		const temp = join(directory, `.pending-${randomUUID()}`);
		try {
			writeFileSync(temp, JSON.stringify(attempt), { encoding: "utf8", flag: "wx", mode: 0o600, flush: true });
			if (exclusive) linkSync(temp, destination);
			else renameSync(temp, destination);
		} catch (error) {
			if (exclusive && z.object({ code: z.literal("EEXIST") }).safeParse(error).success) {
				throw new Error("An execution already owns this task attempt. Check agents status before continuing.");
			}
			throw error;
		} finally {
			rmSync(temp, { force: true });
		}
	}

	private path(taskId: string, attempt: number): string {
		return join(this.taskDir(taskId), `attempt-${attempt}.json`);
	}

	private taskDir(taskId: string): string {
		return join(this.root, id.parse(taskId));
	}
}

export function nativeRecovery(agents: SubagentRecoveryState["agents"], delivered: SubagentRecoveryState["delivered"]) {
	return nativeState.parse({ agents, delivered });
}

function readEntries(directory: string) {
	try {
		return readdirSync(directory, { withFileTypes: true });
	} catch (error) {
		if (z.object({ code: z.literal("ENOENT") }).safeParse(error).success) return [];
		throw error;
	}
}
