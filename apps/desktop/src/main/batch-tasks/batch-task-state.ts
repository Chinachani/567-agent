import { readFile } from "node:fs/promises";
import type { SessionExecutionMode } from "@567agent/runtime-core";
import { atomicWriteJSONAsync } from "@567agent/toolkit/atomic-write";
import { existingProjectStatePath, projectStatePath } from "../config/project-state-paths.js";
import { getAppLogger } from "../logger.js";
import { discoverBatchProjects } from "./batch-task-storage";
import { serializeProjectOperation } from "./queue.js";

const log = getAppLogger("batch-state");

export type BatchTaskStatus = "pending" | "running" | "completed" | "failed" | "paused";

export interface BatchTaskState {
	taskId: string;
	status: BatchTaskStatus;
	sessionId?: string;
	sessionPath?: string;
	executionMode?: SessionExecutionMode;
	error?: string;
	startedAt?: number;
	completedAt?: number;
	lastModified: number;
}

export type ProjectTaskStates = Record<string, BatchTaskState>;

// ─── Per-project cache ───

const cachedStates = new Map<string, ProjectTaskStates>();

async function readProjectTaskStates(projectDir: string): Promise<ProjectTaskStates> {
	try {
		const data = await readFile(existingProjectStatePath(projectDir, "task-states.json"), "utf-8");
		const states: unknown = JSON.parse(data);
		if (!states || typeof states !== "object" || Array.isArray(states)) throw new Error("Invalid batch task states");
		return states as ProjectTaskStates;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
}

async function readCachedStates(projectDir: string): Promise<ProjectTaskStates> {
	const cached = cachedStates.get(projectDir);
	if (cached) return cached;
	const states = await readProjectTaskStates(projectDir);
	cachedStates.set(projectDir, states);
	return states;
}

export const loadProjectTaskStates = serializeProjectOperation(readCachedStates);

const changeStates = serializeProjectOperation(
	async (projectDir: string, change: (states: ProjectTaskStates) => boolean) => {
		const states = { ...(await readCachedStates(projectDir)) };
		if (!change(states)) return;
		try {
			await atomicWriteJSONAsync(projectStatePath(projectDir, "task-states.json"), states);
			cachedStates.set(projectDir, states);
		} catch (error) {
			cachedStates.delete(projectDir);
			throw error;
		}
	},
);

// Called only inside a queued reset or deletion, after all previous state writes have settled.
export function releaseProjectTaskStates(projectDir: string): void {
	cachedStates.delete(projectDir);
}

export async function getTaskState(projectDir: string, taskId: string): Promise<BatchTaskState | undefined> {
	const states = await loadProjectTaskStates(projectDir);
	return states[taskId];
}

export async function saveTaskState(projectDir: string, taskId: string, state: BatchTaskState): Promise<void> {
	await changeStates(projectDir, (states) => {
		states[taskId] = state;
		return true;
	});
}

export async function deleteTaskState(projectDir: string, taskId: string): Promise<void> {
	await changeStates(projectDir, (states) => {
		if (!states[taskId]) return false;
		delete states[taskId];
		return true;
	});
}

export async function updateTaskState(
	projectDir: string,
	taskId: string,
	patch: Partial<BatchTaskState>,
): Promise<void> {
	await changeStates(projectDir, (states) => {
		if (!states[taskId]) return false;
		states[taskId] = { ...states[taskId], ...patch, lastModified: Date.now() };
		return true;
	});
}

export async function recoverRunningTasks(): Promise<void> {
	for (const projectDir of await discoverBatchProjects()) {
		try {
			await changeStates(projectDir, (states) => {
				let changed = false;
				for (const [id, state] of Object.entries(states)) {
					if (state.status !== "running") continue;
					const now = Date.now();
					states[id] = { ...state, status: "failed", error: "应用异常退出", completedAt: now, lastModified: now };
					changed = true;
				}
				return changed;
			});
		} catch {
			log.warn(`Cannot recover task states in ${projectDir}`);
		}
	}
}
