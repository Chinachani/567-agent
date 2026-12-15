import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopRuntimeSessionCatalog } from "@567agent/runtime-desktop";
import { FileConversationRepository } from "@567agent/runtime-node/conversation";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	root: "",
	config: { workspacePath: "", projects: [] as { path: string; name?: string }[], archivedProjects: [] },
}));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }));
vi.mock("../app-monitor/app-monitor-service.js", () => ({ recordBatchProjectCreated: vi.fn() }));
vi.mock("../batch-tasks/batch-task-executor.js", () => ({}));
vi.mock("./desktop-config-store.js", () => ({
	get DEFAULT_CONVERSATION_CWD() {
		return join(state.root, "conversation");
	},
	get DEFAULT_CONVERSATION_SESSION_DIR() {
		return join(state.root, "conversation/.567agent/sessions");
	},
	get DEFAULT_IM_CONVERSATION_CWD() {
		return join(state.root, "im");
	},
	get DEFAULT_IM_CONVERSATION_SESSION_DIR() {
		return join(state.root, "im/.567agent/sessions");
	},
	get KB_PROCESSING_CWD() {
		return join(state.root, "kb");
	},
	get KB_PROCESSING_SESSION_DIR() {
		return join(state.root, "kb/.567agent/sessions");
	},
	readConfigSync: () => state.config,
	readDesktopConfig: async () => state.config,
	updateDesktopConfig: async (change: (config: typeof state.config) => typeof state.config) => {
		state.config = change(state.config);
		return state.config;
	},
}));

import { BatchTaskService } from "../batch-tasks/batch-task-service.js";
import { loadProjectTaskStates, recoverRunningTasks, saveTaskState } from "../batch-tasks/batch-task-state.js";
import {
	createProject,
	getProject,
	loadProjects,
	resetProjectFiles,
	updateProject,
} from "../batch-tasks/batch-task-storage.js";
import { resolveDesktopRuntimeSessionRoots } from "../conversations/session-catalog-roots.js";
import { existingProjectStatePath } from "./project-state-paths.js";

beforeEach(async () => {
	state.root = await mkdtemp(join(tmpdir(), "agent567-state-migration-"));
	state.config = { workspacePath: state.root, projects: [], archivedProjects: [] };
});
afterEach(async () => {
	await rm(state.root, { recursive: true, force: true });
});

it("reads legacy batch state, writes canonical metadata and keeps reset projects discoverable", async () => {
	const project = await createProject("Batch", "first", undefined, [], 1);
	const canonical = join(project.id, ".567agent");
	await expect(stat(join(canonical, "sessions"))).resolves.toBeDefined();
	await expect(stat(join(project.id, ".vetta"))).rejects.toMatchObject({ code: "ENOENT" });
	const meta = await readFile(join(canonical, "meta.json"), "utf8");
	await mkdir(join(project.id, ".vetta"));
	await writeFile(join(project.id, ".vetta/meta.json"), meta);
	await rm(canonical, { recursive: true });
	await writeFile(
		join(project.id, ".vetta/task-states.json"),
		JSON.stringify({ old: { taskId: "old", status: "completed", lastModified: 1 } }),
	);
	expect((await loadProjectTaskStates(project.id)).old.status).toBe("completed");
	await updateProject(project.id, { prompt: "current" });
	expect((await getProject(project.id))?.prompt).toBe("current");
	expect(await readFile(join(project.id, ".vetta/meta.json"), "utf8")).toBe(meta);
	await saveTaskState(project.id, "new", { taskId: "new", status: "completed", lastModified: 2 });
	expect(JSON.parse(await readFile(join(canonical, "task-states.json"), "utf8")).new.status).toBe("completed");
	await resetProjectFiles(project.id);
	expect((await getProject(project.id))?.prompt).toBe("current");
});

it("persists every session after concurrent cold starts and clears them before returning from reset", async () => {
	const project = await createProject("Parallel", "work", undefined, ["one", "two", "three"], 3);
	const path = join(project.id, ".567agent/task-states.json");
	await Promise.all(
		project.tasks.map(({ id }) =>
			saveTaskState(project.id, id, { taskId: id, sessionId: `session-${id}`, status: "running", lastModified: 1 }),
		),
	);
	const saved = JSON.parse(await readFile(path, "utf8"));
	for (const task of project.tasks) expect(saved[task.id].sessionId).toBe(`session-${task.id}`);
	await resetProjectFiles(project.id);
	await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
	expect(await loadProjectTaskStates(project.id)).toEqual({});
});

it("isolates damaged state and recovers the next group without losing its session", async () => {
	const broken = await createProject("Broken", "work", undefined, [], 1);
	const healthy = await createProject("Healthy", "work", undefined, ["one"], 1);
	const brokenPath = join(broken.id, ".567agent/task-states.json");
	await writeFile(brokenPath, "invalid");
	const taskId = healthy.tasks[0].id;
	await saveTaskState(healthy.id, taskId, { taskId, status: "running", sessionId: "saved", lastModified: 1 });
	await recoverRunningTasks();
	const projects = await loadProjects();
	expect(projects.map((project) => project.id)).toEqual([healthy.id]);
	expect(projects[0].tasks[0]).toMatchObject({ status: "failed", sessionId: "saved" });
	expect(await readFile(brokenPath, "utf8")).toBe("invalid");
	await writeFile(brokenPath, "{}");
	expect(await loadProjects()).toHaveLength(2);
});

it("keeps task folders separate from current and legacy project state", async () => {
	const project = await createProject("Reserved", "work", undefined, [".567agent", ".vetta"], 1);
	expect(project.tasks.map((task) => task.name)).toEqual([".567agent-2", ".vetta-2"]);
});

it("keeps concurrent batch additions distinct across reset and deduplicates repeated sources", async () => {
	const project = await createProject("Growing", "initial", undefined, [], 1);
	const first = join(state.root, "first", "input");
	const second = join(state.root, "second", "input");
	await Promise.all([
		updateProject(project.id, { prompt: "revised", newFolders: [first, first] }),
		resetProjectFiles(project.id),
		updateProject(project.id, { concurrency: 3, newFolders: [second, first] }),
	]);
	const restored = await getProject(project.id);
	if (!restored) throw new Error("Batch project missing after simultaneous updates");
	expect(restored).toMatchObject({ prompt: "revised", concurrency: 3 });
	expect(restored.tasks.map((task) => task.sourcePath)).toEqual([first, second]);
	expect(restored.tasks.map((task) => task.name)).toEqual(["input", "input-2"]);
	for (const task of restored.tasks) expect((await stat(task.cwd)).isDirectory()).toBe(true);
});

it("reserves task names from metadata even if their directories were moved", async () => {
	const source = join(state.root, "one", "input");
	const project = await createProject("Moved", "work", undefined, [source, source], 1);
	expect(project.tasks).toHaveLength(1);
	await rm(project.tasks[0].cwd, { recursive: true });
	await mkdir(join(project.id, "input-2"));
	await updateProject(project.id, { newFolders: [join(state.root, "two", "input")] });
	expect((await getProject(project.id))?.tasks.map((task) => task.name)).toEqual(["input", "input-3"]);
});

it("creates a batch project only once when two requests use the same name", async () => {
	const service = new BatchTaskService(() => {
		throw new Error("Creating a project should not start the runtime");
	});
	const first = join(state.root, "first");
	const second = join(state.root, "second");
	await Promise.all([mkdir(first), mkdir(second)]);
	const results = await Promise.allSettled([
		service.createProject({ name: "Unique", prompt: "one", folders: [first], concurrency: 1 }),
		service.createProject({ name: "Unique", prompt: "two", folders: [second], concurrency: 1 }),
	]);
	const successes = results.filter((result) => result.status === "fulfilled");
	expect(successes).toHaveLength(1);
	expect(results.find((result) => result.status === "rejected")?.reason).toMatchObject({
		code: "BATCH_PROJECT_ALREADY_EXISTS",
		details: { projectId: join(state.root, "Unique") },
	});
	const created = successes[0].value;
	expect((await getProject(created.id))?.tasks).toEqual(created.tasks);
});

it("refuses a reset before touching any files when a state directory is a link", async () => {
	const project = await createProject("Linked", "work", undefined, [], 1);
	const outside = join(state.root, "other-project");
	await mkdir(outside);
	await writeFile(join(outside, "notes.txt"), "other");
	await writeFile(join(project.id, "output.txt"), "local");
	await symlink(outside, join(project.id, ".vetta"), "junction");
	await expect(resetProjectFiles(project.id)).rejects.toThrow();
	await updateProject(project.id, { prompt: "still editable" });
	expect((await getProject(project.id))?.prompt).toBe("still editable");
	expect(await readFile(join(outside, "notes.txt"), "utf8")).toBe("other");
	expect(await readFile(join(project.id, "output.txt"), "utf8")).toBe("local");
});
it("lists both legacy and canonical default and project conversations without moving files", async () => {
	const project = join(state.root, "Project");
	state.config.projects.push({ path: project });
	const roots = resolveDesktopRuntimeSessionRoots().filter((root) => root.sessionDir.startsWith(state.root));
	for (const [index, directory] of [join(project, ".vetta/sessions"), join(project, ".567agent/sessions")].entries()) {
		const repository = new FileConversationRepository({ rootDir: directory });
		await repository.create({ sessionId: `history-${index}`, createdAt: 1, cwd: project });
		await repository.close();
	}
	const catalog = new DesktopRuntimeSessionCatalog({ resolveRoots: () => roots });
	expect((await catalog.listSessions(project)).map((s) => s.id).sort()).toEqual(["history-0", "history-1"]);
	expect(roots.some((root) => root.sessionDir === join(state.root, "im/.vetta/sessions"))).toBe(true);
	expect(roots.some((root) => root.sessionDir === join(state.root, "im/.567agent/sessions"))).toBe(true);
});
it("does not fall back to stale legacy metadata when the canonical file is corrupt", async () => {
	const project = await createProject("Broken", "first", undefined, [], 1);
	await mkdir(join(project.id, ".vetta"));
	await writeFile(join(project.id, ".vetta/meta.json"), await readFile(join(project.id, ".567agent/meta.json")));
	await writeFile(join(project.id, ".567agent/meta.json"), "invalid json");
	expect(existingProjectStatePath(project.id, "meta.json")).toBe(join(project.id, ".567agent/meta.json"));
	expect(await getProject(project.id)).toBeUndefined();
});
