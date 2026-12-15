import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { isSshProjectUri } from "@567agent/ssh-transport";
import { dialog, ipcMain } from "electron";
import { readDesktopConfig, updateDesktopConfig } from "../config/desktop-config-store.js";
import {
	existingProjectStatePath,
	LEGACY_PROJECT_STATE_DIRECTORY,
	PROJECT_STATE_DIRECTORY,
} from "../config/project-state-paths.js";
import { listSessionHistory } from "../conversations/session-query-service.js";
import { mainT } from "../i18n/index.js";
import { getAppLogger } from "../logger.js";
import { getProjectCollaborationService } from "../project-collaboration/service.js";
import { createCollaborationStore } from "../project-collaboration/store.js";
import {
	createProjectCollaborationTransfer,
	mergeImportedProjectCollaboration,
	remapProjectCollaborationTransfer,
} from "../project-collaboration/transfer.js";
import {
	ProjectExportError,
	projectExtractionEntries,
	readProjectArchive,
	type SupportedProjectType,
	writeProjectArchive,
} from "../projects/project-archive.js";
import { allowProjectRoot } from "./fs.js";

const log = getAppLogger("project-export");

// ─── Channels ───

export const PROJECT_EXPORT_CHANNELS = {
	EXPORT: "vetta:project:export",
	IMPORT: "vetta:project:import",
	READ_META: "vetta:project:read-meta",
} as const;

export { ProjectExportError };

// ─── Result types (shape mirrored in preload api.ts) ───

export interface ExportProjectResult {
	/** False when the user cancelled the native save dialog. */
	saved: boolean;
	zipPath?: string;
}

export interface ImportProjectResult {
	path: string;
	name: string;
	type: SupportedProjectType;
	/** For batch projects: items[].sourcePath that no longer exist on disk. */
	missingSources?: string[];
}

// ─── Helpers ───

function detectSupportedType(projectDir: string): SupportedProjectType | "unsupported" {
	const metaPath = existingProjectStatePath(projectDir, "meta.json");
	if (!existsSync(metaPath)) return "normal";
	try {
		const parsed = JSON.parse(readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
		if (parsed.type === "batch") return "batch";
		if (parsed.type === "flowing") return "unsupported";
		return "normal";
	} catch {
		return "normal";
	}
}

/**
 * Resolve a unique target directory under workspace by appending `-2`, `-3`...
 * if a name collision exists either on disk or in the desktop-config registry.
 */
async function resolveUniqueProjectDir(
	workspacePath: string,
	baseName: string,
	knownPaths: Set<string>,
): Promise<{ projectDir: string; name: string }> {
	let candidateName = baseName;
	let counter = 2;
	while (true) {
		const projectDir = join(workspacePath, candidateName);
		const taken = existsSync(projectDir) || knownPaths.has(projectDir);
		if (!taken) return { projectDir, name: candidateName };
		candidateName = `${baseName}-${counter}`;
		counter += 1;
	}
}

// ─── Cross-machine path rewriting ───
//
// When a project is imported on a different host (or even just a different
// workspace path on the same host), every absolute path stored inside the
// project that points back to the OLD project root needs to be rewritten to
// point at the NEW one. Two known places store such paths:
//   1. `task-states.json` — `sessionPath` of each batch task
//   2. `sessions/*.jsonl` — `cwd` in the session header line, plus
//      file paths inside tool_call args/results
//
// We deliberately limit rewriting to strings that *exactly* start with the
// old project root (followed by a separator or end-of-string). External
// paths (sourcePath of batch items, references to system / home files)
// stay untouched: they would be stale on a new machine but rewriting them
// would silently corrupt unrelated data.

/** Rewrite a single string if it's an absolute path under `oldRoot`. */
function rewriteSingleAbsolutePath(value: string, oldRoot: string, newRoot: string): string {
	// Normalize separators so a path stored with `/` matches an oldRoot stored
	// with `\` (cross-platform export → import).
	const oldNorm = oldRoot.replace(/\\/g, "/").replace(/\/+$/, "");
	const valueNorm = value.replace(/\\/g, "/");
	if (valueNorm === oldNorm) return newRoot;
	if (valueNorm.startsWith(`${oldNorm}/`)) {
		const tail = valueNorm.slice(oldNorm.length + 1);
		const parts = tail.split("/").filter(Boolean);
		return join(newRoot, ...parts);
	}
	return value;
}

/** Recursively walk a parsed JSON value and rewrite any qualifying absolute path. */
function rewritePathsInValue(value: unknown, oldRoot: string, newRoot: string): unknown {
	if (typeof value === "string") {
		return rewriteSingleAbsolutePath(value, oldRoot, newRoot);
	}
	if (Array.isArray(value)) {
		return value.map((v) => rewritePathsInValue(v, oldRoot, newRoot));
	}
	if (value && typeof value === "object") {
		const result: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			result[k] = rewritePathsInValue(v, oldRoot, newRoot);
		}
		return result;
	}
	return value;
}

function rewriteJsonFile(path: string, oldRoot: string, newRoot: string): void {
	if (!existsSync(path)) return;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		log.warn(`skipped JSON rewrite for ${path}: ${(error as Error).message}`);
		return;
	}
	const rewritten = rewritePathsInValue(parsed, oldRoot, newRoot);
	writeFileSync(path, `${JSON.stringify(rewritten, null, 2)}\n`, "utf-8");
}

function rewriteJsonlFile(path: string, oldRoot: string, newRoot: string): void {
	let raw: string;
	try {
		raw = readFileSync(path, "utf-8");
	} catch {
		return;
	}
	const lines = raw.split("\n");
	const out: string[] = [];
	for (const line of lines) {
		if (!line) {
			out.push(line);
			continue;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			// Not a JSON line (e.g. truncated tail); leave verbatim.
			out.push(line);
			continue;
		}
		out.push(JSON.stringify(rewritePathsInValue(parsed, oldRoot, newRoot)));
	}
	writeFileSync(path, out.join("\n"), "utf-8");
}

/**
 * Rewrite all known absolute-path-bearing files under `newRoot` so paths that
 * pointed at `oldRoot` now point at `newRoot`. Called after extraction. Tolerant
 * of missing files / parse errors — best-effort migration of historical state.
 */
function rewriteAbsolutePathsAfterImport(newRoot: string, oldRoot: string): void {
	if (!oldRoot) return;
	for (const directory of [PROJECT_STATE_DIRECTORY, LEGACY_PROJECT_STATE_DIRECTORY]) {
		rewriteJsonFile(join(newRoot, directory, "task-states.json"), oldRoot, newRoot);
		const sessionsDir = join(newRoot, directory, "sessions");
		if (!existsSync(sessionsDir)) continue;
		for (const entry of readdirSync(sessionsDir, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
			rewriteJsonlFile(join(sessionsDir, entry.name), oldRoot, newRoot);
		}
	}
}

/**
 * After a batch project lands on disk, walk its `meta.json:items[].sourcePath`
 * and report which absolute paths don't exist on this machine. The UI uses
 * this to surface a "源路径缺失" warning. We deliberately don't mutate
 * meta.json — keeping the original path lets the user re-link later.
 */
function collectMissingBatchSources(projectDir: string): string[] {
	const metaPath = existingProjectStatePath(projectDir, "meta.json");
	if (!existsSync(metaPath)) return [];
	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
	} catch {
		return [];
	}
	if (parsed.type !== "batch" || !Array.isArray(parsed.items)) return [];
	const missing: string[] = [];
	for (const item of parsed.items as Array<Record<string, unknown>>) {
		const sourcePath = item.sourcePath;
		if (typeof sourcePath !== "string" || !sourcePath) continue;
		if (!existsSync(sourcePath)) missing.push(sourcePath);
	}
	return missing;
}

// ─── Export ───

async function handleExport(projectDir: string): Promise<ExportProjectResult> {
	if (!existsSync(projectDir)) {
		throw new ProjectExportError("invalid-zip", `项目目录不存在：${projectDir}`);
	}
	const type = detectSupportedType(projectDir);
	if (type === "unsupported") {
		throw new ProjectExportError("unsupported-type", "当前仅支持普通项目和批量项目的导出");
	}

	const projectName = basename(projectDir);
	const saveResult = await dialog.showSaveDialog({
		title: mainT("project:exportDialog.title"),
		defaultPath: `${projectName}.567.zip`,
		filters: [{ name: mainT("projectExportFileType"), extensions: ["zip"] }],
	});
	if (saveResult.canceled || !saveResult.filePath) {
		return { saved: false };
	}

	const sessions = await listSessionHistory(projectDir);
	const collaborationDocument = await createCollaborationStore(projectDir).read();
	const collaboration = createProjectCollaborationTransfer(
		collaborationDocument,
		new Set(sessions.map((session) => session.id)),
	);
	writeProjectArchive(saveResult.filePath, {
		type,
		name: projectName,
		originalPath: projectDir,
		rootDir: projectName,
		collaboration,
	});

	log.info(`exported ${type} project ${projectName} → ${saveResult.filePath}`);
	return { saved: true, zipPath: saveResult.filePath };
}

// ─── Import ───

async function handleImport(): Promise<ImportProjectResult | null> {
	const open = await dialog.showOpenDialog({
		title: mainT("project:actions.importProject"),
		properties: ["openFile"],
		filters: [{ name: mainT("projectExportFileType"), extensions: ["zip"] }],
	});
	if (open.canceled || open.filePaths.length === 0) return null;
	const zipPath = open.filePaths[0];

	const { manifest, entries } = readProjectArchive(zipPath);

	const config = await readDesktopConfig();
	const knownPaths = new Set<string>();
	for (const p of config.projects) knownPaths.add(p.path);
	for (const p of config.archivedProjects) knownPaths.add(p.path);

	const { projectDir, name } = await resolveUniqueProjectDir(config.workspacePath, manifest.name, knownPaths);
	const payload = projectExtractionEntries(entries, manifest.rootDir, projectDir);
	await mkdir(config.workspacePath, { recursive: true });
	// Only roll back a directory this import created, even when imports race.
	await mkdir(projectDir);

	try {
		for (const { entry, dest } of payload) {
			if (entry.isDirectory) {
				await mkdir(dest, { recursive: true });
				continue;
			}
			await mkdir(join(dest, ".."), { recursive: true });
			writeFileSync(dest, entry.getData());
		}
		if (manifest.collaboration) {
			allowProjectRoot(projectDir);
			const sessions = await listSessionHistory(projectDir);
			const mapping = new Map(
				sessions
					.filter((session) => session.access.readHistory && session.access.resume)
					.map((session) => [session.id, session.id]),
			);
			const imported = remapProjectCollaborationTransfer(manifest.collaboration, mapping);
			if (imported.config.members.length || imported.tasks.length) {
				const store = createCollaborationStore(projectDir);
				const beforeImport = await store.read();
				await store.update((current) => mergeImportedProjectCollaboration(current, imported));
				try {
					await getProjectCollaborationService().refreshStoredProject(projectDir);
				} catch (error) {
					await store.update(() => beforeImport);
					await getProjectCollaborationService()
						.refreshStoredProject(projectDir)
						.catch(() => undefined);
					throw error;
				}
			}
		}
	} catch (error) {
		// Rollback: drop the half-extracted project dir so the user can retry cleanly.
		await rm(projectDir, { recursive: true, force: true }).catch(() => {});
		const message = error instanceof Error ? error.message : String(error);
		throw new ProjectExportError("extract-failed", `解压失败：${message}`);
	}

	// Rewrite any absolute path inside extracted state files that still points
	// at the source-machine project root. Without this, batch task-states.json
	// keeps pointing at e.g. `/Users/m4/.../<project>/.567agent/sessions/foo.jsonl`
	// on a Windows host, which then crashes session open with EPERM.
	rewriteAbsolutePathsAfterImport(projectDir, manifest.originalPath);

	// Authorize the new root for fs IPC operations and register in config.
	allowProjectRoot(projectDir);
	await updateDesktopConfig((config) =>
		config.projects.some((p) => p.path === projectDir)
			? config
			: { ...config, projects: [...config.projects, { path: projectDir, name }] },
	);

	const missingSources = manifest.type === "batch" ? collectMissingBatchSources(projectDir) : undefined;

	log.info(
		`imported ${manifest.type} project from ${zipPath} → ${projectDir} (missing-sources=${missingSources?.length ?? 0})`,
	);
	return {
		path: projectDir,
		name,
		type: manifest.type,
		missingSources: missingSources && missingSources.length > 0 ? missingSources : undefined,
	};
}

// ─── Registration ───

interface IpcErrorPayload {
	error: { code: ProjectExportError["code"]; message: string };
}

function toErrorPayload(error: unknown): IpcErrorPayload {
	if (error instanceof ProjectExportError) {
		return { error: { code: error.code, message: error.message } };
	}
	const message = error instanceof Error ? error.message : String(error);
	return { error: { code: "extract-failed", message } };
}

/** 读取项目 `meta.json`（用于识别 batch 等项目类型）；不存在或解析失败返回 null。 */
function readProjectMeta(projectDir: string): Record<string, unknown> | null {
	if (isSshProjectUri(projectDir)) return null;
	const metaPath = existingProjectStatePath(projectDir, "meta.json");
	if (!existsSync(metaPath)) return null;
	try {
		return JSON.parse(readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
	} catch {
		return null;
	}
}

export function registerProjectExportIpc(): () => void {
	ipcMain.handle(PROJECT_EXPORT_CHANNELS.READ_META, async (_event, projectDir: string) => {
		if (typeof projectDir !== "string" || !projectDir) return null;
		return readProjectMeta(projectDir);
	});

	ipcMain.handle(PROJECT_EXPORT_CHANNELS.EXPORT, async (_event, projectDir: string) => {
		if (typeof projectDir !== "string" || !projectDir) {
			return toErrorPayload(new ProjectExportError("invalid-zip", "项目路径不合法"));
		}
		try {
			// Read-only sanity check — refuse if the project directory disappears.
			statSync(projectDir);
			return await handleExport(projectDir);
		} catch (error) {
			return toErrorPayload(error);
		}
	});

	ipcMain.handle(PROJECT_EXPORT_CHANNELS.IMPORT, async () => {
		try {
			return await handleImport();
		} catch (error) {
			return toErrorPayload(error);
		}
	});

	return () => {
		ipcMain.removeHandler(PROJECT_EXPORT_CHANNELS.READ_META);
		ipcMain.removeHandler(PROJECT_EXPORT_CHANNELS.EXPORT);
		ipcMain.removeHandler(PROJECT_EXPORT_CHANNELS.IMPORT);
	};
}
