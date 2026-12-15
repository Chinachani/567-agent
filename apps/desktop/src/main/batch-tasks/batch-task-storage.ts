import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { SessionExecutionMode } from "@567agent/runtime-core";
import { atomicWriteJSONAsync } from "@567agent/toolkit/atomic-write";
import {
	type DesktopConfig,
	type ProjectEntry,
	readDesktopConfig,
	updateDesktopConfig,
} from "../config/desktop-config-store.js";
import {
	existingProjectStatePath,
	LEGACY_PROJECT_STATE_DIRECTORY,
	PROJECT_STATE_DIRECTORY,
	projectStatePath,
} from "../config/project-state-paths.js";
import { type ExecutionModeOverride, normalizeExecutionModeOverride } from "../execution-mode.js";
import { getAppLogger } from "../logger.js";
import {
	type BatchTaskState,
	type BatchTaskStatus,
	loadProjectTaskStates,
	releaseProjectTaskStates,
} from "./batch-task-state";

import { serializeProjectOperation } from "./queue.js";

export type { BatchTaskStatus } from "./batch-task-state";

// ─── meta.json structures ───

interface BatchItemMeta {
	id: string;
	name: string;
	sourcePath: string;
	createdAt: number;
}

export interface BatchSkillRef {
	name: string;
	alias?: string;
	type: "skill" | "scene";
}

interface BatchProjectMeta {
	type: "batch";
	prompt: string;
	modelKey?: string;
	concurrency: number;
	executionMode?: ExecutionModeOverride;
	artifactPatterns?: string[];
	/** When true, broadcast a webhook message after each subtask finalizes and once when the project as a whole finishes. */
	notifyEnabled?: boolean;
	/** Per-task hard timeout in minutes. Used by executor's scheduleTimeout. Defaults to 60. */
	timeoutMinutes?: number;
	skill?: BatchSkillRef;
	items: BatchItemMeta[];
	createdAt: number;
	updatedAt: number;
}

// ─── Exported types ───

export interface BatchTask {
	id: string;
	name: string;
	cwd: string;
	sourcePath: string;
	status: BatchTaskStatus;
	sessionId?: string;
	sessionPath?: string;
	executionMode?: SessionExecutionMode;
	error?: string;
	createdAt: number;
	updatedAt: number;
}

export interface BatchProject {
	id: string;
	name: string;
	prompt: string;
	modelKey?: string;
	concurrency: number;
	executionMode?: ExecutionModeOverride;
	artifactPatterns?: string[];
	notifyEnabled?: boolean;
	timeoutMinutes?: number;
	skill?: BatchSkillRef;
	tasks: BatchTask[];
	createdAt: number;
	updatedAt: number;
}

export const DEFAULT_BATCH_TIMEOUT_MINUTES = 60;

const log = getAppLogger("batch-storage");

// ─── Internal helpers ───

function isStateDirectory(name: string): boolean {
	const normalized = name.toLowerCase();
	return normalized === PROJECT_STATE_DIRECTORY || normalized === LEGACY_PROJECT_STATE_DIRECTORY;
}

function taskDirectory(projectDir: string, name: string): string {
	if (!name || name === "." || name === ".." || basename(name) !== name || isStateDirectory(name)) {
		throw new Error("任务目录名称无效或与项目配置目录冲突");
	}
	return join(projectDir, name);
}

async function readProjectMeta(projectDir: string): Promise<BatchProjectMeta | null> {
	try {
		const raw = await readFile(existingProjectStatePath(projectDir, "meta.json"), "utf-8");
		const parsed = JSON.parse(raw) as BatchProjectMeta & { pausedAt?: number };
		if (parsed.type !== "batch") return null;
		// 历史 meta 可能残留 pausedAt（已废弃的项目级暂停标志）。直接剥离，
		// 避免回写时再持久化进新 meta。
		if ("pausedAt" in parsed) {
			delete parsed.pausedAt;
		}
		return parsed;
	} catch {
		return null;
	}
}

async function writeProjectMeta(projectDir: string, meta: BatchProjectMeta): Promise<void> {
	await atomicWriteJSONAsync(projectStatePath(projectDir, "meta.json"), meta);
}

async function createItem(projectDir: string, sourcePath: string, reserved: Set<string>): Promise<BatchItemMeta> {
	const baseName = basename(sourcePath);
	for (let counter = 1; ; counter++) {
		const name = counter === 1 ? baseName : `${baseName}-${counter}`;
		if (isStateDirectory(name) || reserved.has(name)) continue;
		try {
			// Reserve the name atomically. A directory on disk may belong to an unrelated task or user.
			await mkdir(taskDirectory(projectDir, name));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
			throw error;
		}
		reserved.add(name);
		return { id: generateTaskId(), name, sourcePath, createdAt: Date.now() };
	}
}

async function appendFolders(projectDir: string, items: BatchItemMeta[], folders: string[]): Promise<void> {
	const sources = new Set(items.map((item) => item.sourcePath));
	const reserved = new Set(items.map((item) => item.name));
	for (const sourcePath of folders) {
		if (sources.has(sourcePath)) continue;
		items.push(await createItem(projectDir, sourcePath, reserved));
		sources.add(sourcePath);
	}
}

function assembleProject(
	projectDir: string,
	meta: BatchProjectMeta,
	states: Record<string, BatchTaskState>,
): BatchProject {
	const tasks: BatchTask[] = meta.items.map((item) => {
		const state: BatchTaskState | undefined = states[item.id];
		return {
			id: item.id,
			name: item.name,
			cwd: join(projectDir, item.name),
			sourcePath: item.sourcePath,
			status: state?.status ?? "pending",
			sessionId: state?.sessionId,
			sessionPath: state?.sessionPath,
			executionMode: state?.executionMode,
			error: state?.error,
			createdAt: item.createdAt,
			updatedAt: state?.lastModified ?? item.createdAt,
		};
	});

	return {
		id: projectDir,
		name: basename(projectDir),
		prompt: meta.prompt,
		modelKey: meta.modelKey,
		concurrency: meta.concurrency,
		executionMode: normalizeExecutionModeOverride(meta.executionMode, "full-access"),
		artifactPatterns: meta.artifactPatterns,
		notifyEnabled: meta.notifyEnabled ?? false,
		timeoutMinutes: meta.timeoutMinutes ?? DEFAULT_BATCH_TIMEOUT_MINUTES,
		skill: meta.skill,
		tasks,
		createdAt: meta.createdAt,
		updatedAt: meta.updatedAt,
	};
}

// ─── Config registration ───
//
// Source of truth for sidebar visibility is `desktop-config.json:projects`.
// Each batch project is also registered there as `{ path, name }`. Workspace
// directory is no longer the registration boundary — it is only used as a
// migration source: any unregistered batch project found under it is
// auto-imported on next discovery (idempotent), so older installs and
// hand-edited workspaces keep working.

async function registerProjectInConfig(projectPath: string, name: string): Promise<void> {
	await updateDesktopConfig((config) => {
		if (config.projects.some((p) => p.path === projectPath)) return config;
		if (config.archivedProjects.some((p) => p.path === projectPath)) return config;
		return {
			...config,
			projects: [...config.projects, { path: projectPath, name }],
		};
	});
}

async function unregisterProjectFromConfig(projectPath: string): Promise<void> {
	await updateDesktopConfig((config) => {
		const projects = config.projects.filter((p) => p.path !== projectPath);
		const archivedProjects = config.archivedProjects.filter((p) => p.path !== projectPath);
		if (projects.length === config.projects.length && archivedProjects.length === config.archivedProjects.length) {
			return config;
		}
		return { ...config, projects, archivedProjects };
	});
}

/**
 * Backfill desktop-config.json with any batch project whose metadata
 * exists under `workspacePath` but isn't registered yet (active or archived).
 * Idempotent: safe to call on every discover.
 */
async function autoRegisterLooseBatchProjects(config: DesktopConfig): Promise<DesktopConfig> {
	const entries = await readdir(config.workspacePath, { withFileTypes: true }).catch(() => null);
	if (!entries) return config; // workspace dir doesn't exist yet

	const known = new Set<string>();
	for (const p of config.projects) known.add(p.path);
	for (const p of config.archivedProjects) known.add(p.path);

	const additions: ProjectEntry[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
		const projectDir = join(config.workspacePath, entry.name);
		if (known.has(projectDir)) continue;
		const meta = await readProjectMeta(projectDir);
		if (meta?.type !== "batch") continue;
		additions.push({ path: projectDir, name: entry.name });
	}
	if (additions.length === 0) return config;

	let registeredCount = 0;
	const next = await updateDesktopConfig((current) => {
		if (current.workspacePath !== config.workspacePath) return current;
		const known = new Set([...current.projects, ...current.archivedProjects].map((project) => project.path));
		const newProjects = additions.filter((project) => !known.has(project.path));
		if (newProjects.length === 0) return current;
		registeredCount = newProjects.length;
		return { ...current, projects: [...current.projects, ...newProjects] };
	});
	if (registeredCount > 0) log.info(`auto-registered ${registeredCount} loose batch project(s) into config`);
	return next;
}

// ─── Public API ───

export async function discoverBatchProjects(): Promise<string[]> {
	let config = await readDesktopConfig();
	config = await autoRegisterLooseBatchProjects(config);
	const result: string[] = [];
	for (const entry of config.projects) {
		const meta = await readProjectMeta(entry.path);
		if (meta?.type === "batch") result.push(entry.path);
	}
	return result;
}

export async function loadProjects(): Promise<BatchProject[]> {
	try {
		const projectDirs = await discoverBatchProjects();
		const projects: BatchProject[] = [];
		for (const projectDir of projectDirs) {
			try {
				const project = await getProject(projectDir);
				if (project) projects.push(project);
			} catch {
				log.warn(`Cannot load batch project in ${projectDir}`);
			}
		}
		return projects;
	} catch (error) {
		log.error(`loadProjects failed: ${error instanceof Error ? error.message : String(error)}`);
		return [];
	}
}

export async function createProject(
	name: string,
	prompt: string,
	modelKey: string | undefined,
	folders: string[],
	concurrency: number,
	executionMode?: ExecutionModeOverride,
	artifactPatterns?: string[],
	notifyEnabled?: boolean,
	timeoutMinutes?: number,
	skill?: BatchSkillRef,
): Promise<BatchProject> {
	const config = await readDesktopConfig();
	const projectDir = join(config.workspacePath, name);
	await mkdir(config.workspacePath, { recursive: true });
	// An exclusive mkdir also covers simultaneous submissions and existing links.
	await mkdir(projectDir);

	const now = Date.now();
	const items: BatchItemMeta[] = [];

	await appendFolders(projectDir, items, folders);

	const meta: BatchProjectMeta = {
		type: "batch",
		prompt,
		modelKey,
		concurrency,
		executionMode: normalizeExecutionModeOverride(executionMode, "full-access"),
		artifactPatterns: artifactPatterns && artifactPatterns.length > 0 ? artifactPatterns : undefined,
		notifyEnabled: notifyEnabled || undefined,
		timeoutMinutes:
			timeoutMinutes && timeoutMinutes > 0 && timeoutMinutes !== DEFAULT_BATCH_TIMEOUT_MINUTES
				? timeoutMinutes
				: undefined,
		skill,
		items,
		createdAt: now,
		updatedAt: now,
	};

	await writeProjectMeta(projectDir, meta);
	// Ensure sessions directory exists
	await mkdir(projectStatePath(projectDir, "sessions"), { recursive: true });

	// Register in desktop-config so the sidebar picks it up. Best-effort: if
	// the config write fails, the next discoverBatchProjects call will
	// auto-register it via autoRegisterLooseBatchProjects.
	try {
		await registerProjectInConfig(projectDir, name);
	} catch (error) {
		log.warn(
			`createProject: failed to register ${projectDir} in config (will auto-recover): ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	log.info(`createProject: ${projectDir}(${name}), tasks=${items.length}, concurrency=${concurrency}`);

	return assembleProject(projectDir, meta, {});
}

export const updateProject = serializeProjectOperation(
	async (
		projectDir: string,
		data: Partial<{
			name: string;
			prompt: string;
			modelKey: string;
			concurrency: number;
			executionMode: ExecutionModeOverride;
			artifactPatterns: string[];
			notifyEnabled: boolean;
			timeoutMinutes: number;
			newFolders: string[];
			skill: BatchSkillRef | null;
		}>,
	): Promise<void> => {
		const meta = await readProjectMeta(projectDir);
		if (!meta) return;

		if (data.prompt !== undefined) meta.prompt = data.prompt;
		if (data.modelKey !== undefined) meta.modelKey = data.modelKey;
		if (data.concurrency !== undefined) meta.concurrency = data.concurrency;
		if (data.executionMode !== undefined) meta.executionMode = normalizeExecutionModeOverride(data.executionMode);
		if (data.artifactPatterns !== undefined) {
			meta.artifactPatterns = data.artifactPatterns.length > 0 ? data.artifactPatterns : undefined;
		}
		if (data.notifyEnabled !== undefined) {
			meta.notifyEnabled = data.notifyEnabled || undefined;
		}
		if (data.timeoutMinutes !== undefined) {
			meta.timeoutMinutes =
				data.timeoutMinutes > 0 && data.timeoutMinutes !== DEFAULT_BATCH_TIMEOUT_MINUTES
					? data.timeoutMinutes
					: undefined;
		}
		if (data.skill !== undefined) {
			meta.skill = data.skill ?? undefined;
		}

		if (data.newFolders) await appendFolders(projectDir, meta.items, data.newFolders);

		meta.updatedAt = Date.now();
		await writeProjectMeta(projectDir, meta);
	},
);

export const deleteProject = serializeProjectOperation(async (projectDir: string): Promise<void> => {
	log.info(`deleteProject: ${projectDir}`);
	releaseProjectTaskStates(projectDir);
	// Unregister first so the sidebar drops it even if disk removal fails
	// (e.g. external file lock). On a partial failure, the user can retry.
	try {
		await unregisterProjectFromConfig(projectDir);
	} catch (error) {
		log.warn(
			`deleteProject: failed to unregister ${projectDir} from config: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	await rm(projectDir, { recursive: true, force: true });
});

export async function getProject(projectDir: string): Promise<BatchProject | undefined> {
	const meta = await readProjectMeta(projectDir);
	if (!meta) return undefined;
	if (!meta.concurrency) meta.concurrency = 1;
	const states = await loadProjectTaskStates(projectDir);
	return assembleProject(projectDir, meta, states);
}

export const addTaskToProject = serializeProjectOperation(
	async (projectDir: string, sourcePath: string): Promise<BatchTask | undefined> => {
		const meta = await readProjectMeta(projectDir);
		if (!meta) return undefined;

		const item = await createItem(projectDir, sourcePath, new Set(meta.items.map((entry) => entry.name)));
		meta.items.push(item);
		meta.updatedAt = item.createdAt;
		await writeProjectMeta(projectDir, meta);

		return {
			id: item.id,
			name: item.name,
			cwd: taskDirectory(projectDir, item.name),
			sourcePath: item.sourcePath,
			status: "pending",
			createdAt: item.createdAt,
			updatedAt: item.createdAt,
		};
	},
);

export const removeTaskFromProject = serializeProjectOperation(
	async (projectDir: string, taskId: string): Promise<void> => {
		const meta = await readProjectMeta(projectDir);
		if (!meta) return;

		const item = meta.items.find((i) => i.id === taskId);
		if (item) {
			// Remove item subdirectory
			const itemDir = taskDirectory(projectDir, item.name);
			await rm(itemDir, { recursive: true, force: true }).catch(() => {});
		}

		meta.items = meta.items.filter((i) => i.id !== taskId);
		meta.updatedAt = Date.now();
		await writeProjectMeta(projectDir, meta);
	},
);

export const resetTaskFiles = serializeProjectOperation(async (projectDir: string, taskId: string): Promise<void> => {
	const meta = await readProjectMeta(projectDir);
	if (!meta) return;
	const item = meta.items.find((i) => i.id === taskId);
	if (!item) return;
	const itemDir = taskDirectory(projectDir, item.name);
	await rm(itemDir, { recursive: true, force: true });
	await mkdir(itemDir, { recursive: true });
});

export const resetProjectFiles = serializeProjectOperation(async (projectDir: string): Promise<void> => {
	const meta = await readProjectMeta(projectDir);
	if (!meta) return;

	const directories = meta.items.map((item) => taskDirectory(projectDir, item.name));
	const entries = await readdir(projectDir, { withFileTypes: true });
	if (entries.some((entry) => isStateDirectory(entry.name) && !entry.isDirectory())) {
		throw new Error("项目配置目录异常，已停止重置");
	}
	releaseProjectTaskStates(projectDir);
	for (const entry of entries) {
		const fullPath = join(projectDir, entry.name);
		if (isStateDirectory(entry.name)) {
			for (const stateFile of await readdir(fullPath)) {
				if (stateFile === "meta.json") continue;
				await rm(join(fullPath, stateFile), { recursive: true, force: true });
			}
		} else {
			await rm(fullPath, { recursive: true, force: true });
		}
	}

	// Rebuild empty item directories and sessions directory
	for (const directory of directories) {
		await mkdir(directory, { recursive: true });
	}
	await mkdir(projectStatePath(projectDir, "sessions"), { recursive: true });
});

export function generateTaskId(): string {
	return `batch-task-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}
