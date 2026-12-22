import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgent567HomePath } from "@567agent/action-rpc";
import { atomicWriteJSONAsync } from "@567agent/toolkit/atomic-write";
import { runAppMonitorFileMigrations } from "./app-monitor/migrations/index.js";
import { normalizeDesktopConfigStorage } from "./config/desktop-config-store.js";
import { ensureMcpFileMigrations } from "./mcp/migrations/index.js";
import { migrateLegacyPluginSettings } from "./plugins/plugin-legacy-settings-migration.js";
import { runThemeStorageFileMigrations } from "./themes/migrations/index.js";

const STARTUP_MIGRATION_SCHEMA_VERSION = 1;
const STARTUP_MIGRATION_STATE_FILE = join("startup", "migration-state.json");

export type StartupMigrationPhase = "idle" | "running" | "completed" | "failed";

export interface StartupMigrationProgress {
	phase: StartupMigrationPhase;
	current: number;
	total: number;
	label?: string;
	error?: string;
}

interface StartupMigrationState {
	schemaVersion: number;
	appVersion: string;
	status: "in-progress" | "completed" | "failed";
	completedStages: string[];
	startedAt: string;
	updatedAt: string;
	completedAt?: string;
}

export interface StartupMigrationLogger {
	info?: (...args: unknown[]) => void;
	warn?: (...args: unknown[]) => void;
	error?: (...args: unknown[]) => void;
}

export interface StartupMigrationTask {
	readonly id: string;
	readonly label: string;
	readonly run: () => Promise<void>;
}

export interface RunStartupMigrationsOptions {
	readonly appVersion: string;
	readonly root?: string;
	readonly logger?: StartupMigrationLogger;
	readonly onProgress?: (progress: StartupMigrationProgress) => void;
	readonly tasks?: readonly StartupMigrationTask[];
}

export interface RunStartupMigrationsResult {
	readonly skipped: boolean;
	readonly applied: readonly string[];
}

function statePath(root: string): string {
	return join(root, STARTUP_MIGRATION_STATE_FILE);
}

function isState(value: unknown): value is StartupMigrationState {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	return (
		record.schemaVersion === STARTUP_MIGRATION_SCHEMA_VERSION &&
		typeof record.appVersion === "string" &&
		(record.status === "in-progress" || record.status === "completed" || record.status === "failed") &&
		Array.isArray(record.completedStages) &&
		record.completedStages.every((stage) => typeof stage === "string") &&
		typeof record.startedAt === "string" &&
		typeof record.updatedAt === "string"
	);
}

async function readMigrationState(path: string): Promise<StartupMigrationState | null> {
	try {
		const value: unknown = JSON.parse(await readFile(path, "utf8"));
		return isState(value) ? value : null;
	} catch {
		return null;
	}
}

async function writeMigrationState(path: string, state: StartupMigrationState): Promise<void> {
	await atomicWriteJSONAsync(path, state);
}

function emitProgress(options: RunStartupMigrationsOptions, progress: StartupMigrationProgress): void {
	try {
		options.onProgress?.(progress);
	} catch {
		// Progress delivery must not interrupt a data migration.
	}
}

function createDefaultTasks(logger: StartupMigrationLogger): readonly StartupMigrationTask[] {
	return [
		{
			id: "desktop-config",
			label: "整理本地设置",
			run: async () => {
				await normalizeDesktopConfigStorage();
			},
		},
		{
			id: "plugin-settings",
			label: "迁移插件配置",
			run: async () => {
				await migrateLegacyPluginSettings({
					info: (message, data) => logger.info?.(message, data),
					warn: (message, error) => logger.warn?.(message, error),
				});
			},
		},
		{
			id: "mcp-settings",
			label: "整理 MCP 配置",
			run: async () => {
				await ensureMcpFileMigrations();
			},
		},
		{
			id: "app-monitor-files",
			label: "整理使用日志",
			run: async () => {
				await runAppMonitorFileMigrations(logger);
			},
		},
		{
			id: "theme-storage",
			label: "整理界面数据",
			run: async () => {
				const themesRoot = join(getAgent567HomePath(), "desktop-app", "themes");
				if (!existsSync(themesRoot)) return;
				const entries = await readdir(themesRoot, { withFileTypes: true });
				for (const entry of entries) {
					if (!entry.isDirectory()) continue;
					await runThemeStorageFileMigrations(join(themesRoot, entry.name), logger);
				}
			},
		},
	] as const;
}

export async function runStartupMigrations(options: RunStartupMigrationsOptions): Promise<RunStartupMigrationsResult> {
	const root = options.root ?? getAgent567HomePath();
	const path = statePath(root);
	const tasks = options.tasks ?? createDefaultTasks(options.logger ?? {});
	const previous = await readMigrationState(path);

	if (
		previous?.appVersion === options.appVersion &&
		previous.status === "completed" &&
		tasks.every((task) => previous.completedStages.includes(task.id))
	) {
		emitProgress(options, { phase: "idle", current: tasks.length, total: tasks.length });
		return { applied: [], skipped: true };
	}

	const now = new Date().toISOString();
	const taskIds = new Set(tasks.map((task) => task.id));
	const completedStages =
		previous?.appVersion === options.appVersion
			? [...new Set(previous.completedStages.filter((stage) => taskIds.has(stage)))]
			: [];
	const state: StartupMigrationState = {
		schemaVersion: STARTUP_MIGRATION_SCHEMA_VERSION,
		appVersion: options.appVersion,
		status: "in-progress",
		completedStages,
		startedAt: previous?.startedAt ?? now,
		updatedAt: now,
	};

	const applied: string[] = [];
	try {
		await writeMigrationState(path, state);
		emitProgress(options, { phase: "running", current: completedStages.length, total: tasks.length });
		for (const [index, task] of tasks.entries()) {
			if (completedStages.includes(task.id)) continue;
			emitProgress(options, {
				phase: "running",
				current: completedStages.length,
				total: tasks.length,
				label: task.label,
			});
			options.logger?.info?.("running startup migration", {
				id: task.id,
				version: options.appVersion,
				position: index + 1,
			});
			await task.run();
			completedStages.push(task.id);
			applied.push(task.id);
			state.completedStages = [...completedStages];
			state.updatedAt = new Date().toISOString();
			await writeMigrationState(path, state);
			emitProgress(options, {
				phase: "running",
				current: completedStages.length,
				total: tasks.length,
				label: task.label,
			});
		}

		state.status = "completed";
		state.completedAt = new Date().toISOString();
		state.updatedAt = state.completedAt;
		await writeMigrationState(path, state);
		emitProgress(options, { phase: "completed", current: tasks.length, total: tasks.length });
		return { applied, skipped: false };
	} catch (error) {
		state.status = "failed";
		state.updatedAt = new Date().toISOString();
		await writeMigrationState(path, state).catch((writeError) => {
			options.logger?.warn?.("failed to save startup migration state", writeError);
		});
		options.logger?.error?.("startup migration failed", error);
		emitProgress(options, {
			phase: "failed",
			current: completedStages.length,
			total: tasks.length,
			error: "本地数据整理失败，请重试。",
		});
		throw error;
	}
}
