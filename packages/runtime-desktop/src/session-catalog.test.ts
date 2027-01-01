import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectInfo, RuntimeSessionCatalog, SessionHistoryInfo } from "@567agent/runtime-core";
import { FileConversationRepository } from "@567agent/runtime-node/conversation";
import { describe, expect, it, vi } from "vitest";
import {
	DesktopRuntimeSessionCatalog,
	isSessionPathInDirectory,
	PathFilteredRuntimeSessionCatalog,
} from "./session-catalog.js";

it("merges current and historical roots and keeps remote projects distinct across catalog refreshes", async () => {
	const root = await mkdtemp(join(tmpdir(), "desktop-session-catalog-"));
	try {
		const cwd = "ssh://worker/srv/app";
		const summaryCacheDirectory = join(root, "cache");
		const shard = join(root, "shard");
		const roots = [{ cwd, sessionDir: shard }];
		const catalog = new DesktopRuntimeSessionCatalog({ summaryCacheDirectory, resolveRoots: () => roots });
		async function create(sessionDir: string, sessionId: string) {
			const repository = new FileConversationRepository({ rootDir: sessionDir });
			await repository.create({ sessionId, createdAt: 1 });
			await repository.close();
			return repository.resolveConversationPath(sessionId);
		}
		const remote = await create(shard, "remote");
		expect(await catalog.listSessions(cwd)).toMatchObject([{ path: remote, cwd }]);
		const local = join(root, "local");
		for (const dir of ["shard", ".567agent", ".vetta"]) {
			const sessionDir = join(local, dir, "sessions");
			await create(sessionDir, dir);
			roots.push({ cwd: local, sessionDir });
		}
		expect((await catalog.listSessions(local)).map((item) => item.id).sort()).toEqual([
			".567agent",
			".vetta",
			"shard",
		]);
		expect(await readdir(summaryCacheDirectory)).toHaveLength(4);
		await catalog.renameSession(remote, "new title");
		expect(await catalog.listSessions(cwd)).toMatchObject([{ path: remote, name: "new title" }]);
		await catalog.deleteSessionArtifacts(remote);
		expect(await readdir(summaryCacheDirectory)).toHaveLength(3);
		expect(await catalog.listProjects()).toEqual([{ cwd: local, sessionCount: 3 }]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

describe("PathFilteredRuntimeSessionCatalog", () => {
	it("keeps IM ownership separate from Desktop Runtime ownership", async () => {
		const catalog = alwaysOwnedCatalog();
		const sessionDir = join(process.cwd(), "vetta", "im", ".vetta", "sessions");
		const imCatalog = new PathFilteredRuntimeSessionCatalog(catalog, (path) =>
			isSessionPathInDirectory(path, sessionDir),
		);
		const desktopCatalog = new PathFilteredRuntimeSessionCatalog(
			catalog,
			(path) => !isSessionPathInDirectory(path, sessionDir),
		);
		const imSession = join(sessionDir, "im.conversation.jsonl");
		const projectSession = join(process.cwd(), "project", ".vetta", "sessions", "project.conversation.jsonl");

		await expect(imCatalog.ownsSession(imSession)).resolves.toBe(true);
		await expect(desktopCatalog.ownsSession(imSession)).resolves.toBe(false);
		await expect(imCatalog.ownsSession(projectSession)).resolves.toBe(false);
		await expect(desktopCatalog.ownsSession(projectSession)).resolves.toBe(true);
	});
});

function alwaysOwnedCatalog(): RuntimeSessionCatalog {
	return {
		ownsSession: vi.fn(async () => true),
		listProjects: vi.fn(async (): Promise<ProjectInfo[]> => []),
		listSessions: vi.fn(async (): Promise<SessionHistoryInfo[]> => []),
		renameSession: vi.fn(async () => {}),
		deleteSessionArtifacts: vi.fn(async () => {}),
	};
}
