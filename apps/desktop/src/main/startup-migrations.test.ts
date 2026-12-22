import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	runStartupMigrations,
	type StartupMigrationProgress,
	type StartupMigrationTask,
} from "./startup-migrations.js";

const roots: string[] = [];

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createRoot(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "agent567-startup-migrations-"));
	roots.push(root);
	return root;
}

function tasks(runFirst: () => Promise<void>, runSecond: () => Promise<void>): StartupMigrationTask[] {
	return [
		{ id: "first", label: "第一步", run: runFirst },
		{ id: "second", label: "第二步", run: runSecond },
	];
}

describe("startup migrations", () => {
	it("runs once per app version and records an atomic completion state", async () => {
		const root = await createRoot();
		const first = vi.fn(async () => {});
		const second = vi.fn(async () => {});
		const progress: StartupMigrationProgress[] = [];

		await expect(
			runStartupMigrations({
				appVersion: "2.0.0",
				root,
				tasks: tasks(first, second),
				onProgress: (value) => progress.push(value),
			}),
		).resolves.toEqual({ applied: ["first", "second"], skipped: false });
		await expect(runStartupMigrations({ appVersion: "2.0.0", root, tasks: tasks(first, second) })).resolves.toEqual({
			applied: [],
			skipped: true,
		});

		expect(first).toHaveBeenCalledOnce();
		expect(second).toHaveBeenCalledOnce();
		expect(progress.at(-1)).toEqual({ phase: "completed", current: 2, total: 2 });
		expect(JSON.parse(await readFile(join(root, "startup", "migration-state.json"), "utf8"))).toMatchObject({
			appVersion: "2.0.0",
			status: "completed",
			completedStages: ["first", "second"],
		});
	});

	it("resumes after a failed stage without rerunning completed stages", async () => {
		const root = await createRoot();
		const first = vi.fn(async () => {});
		const second = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("temporary failure"))
			.mockResolvedValue(undefined);

		await expect(runStartupMigrations({ appVersion: "2.0.0", root, tasks: tasks(first, second) })).rejects.toThrow(
			"temporary failure",
		);
		await expect(runStartupMigrations({ appVersion: "2.0.0", root, tasks: tasks(first, second) })).resolves.toEqual({
			applied: ["second"],
			skipped: false,
		});

		expect(first).toHaveBeenCalledOnce();
		expect(second).toHaveBeenCalledTimes(2);
	});

	it("runs only a newly added stage after the same app version was completed", async () => {
		const root = await createRoot();
		const first = vi.fn(async () => {});
		const second = vi.fn(async () => {});
		const third = vi.fn(async () => {});

		await runStartupMigrations({
			appVersion: "2.0.0",
			root,
			tasks: tasks(first, second),
		});
		await runStartupMigrations({
			appVersion: "2.0.0",
			root,
			tasks: [
				{ id: "first", label: "第一步", run: first },
				{ id: "second", label: "第二步", run: second },
				{ id: "third", label: "第三步", run: third },
			],
		});

		expect(first).toHaveBeenCalledOnce();
		expect(second).toHaveBeenCalledOnce();
		expect(third).toHaveBeenCalledOnce();
	});
});
