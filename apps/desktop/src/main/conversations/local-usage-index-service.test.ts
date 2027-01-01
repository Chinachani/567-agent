import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessage } from "@567agent/ai";
import {
	FileConversationRepository,
	FileConversationRuntimeSessionFileHistoryReader,
} from "@567agent/runtime-node/conversation";
import { beforeEach, expect, it, vi } from "vitest";
import { projectLocalUsageCallDetail } from "./local-usage-detail.js";
import { collectLocalUsage } from "./local-usage-index.js";
import { createLocalUsageReader, type LocalUsageWorkerRequest } from "./local-usage-log.js";

const { listSources, resolveAccess, requests, crashSignal } = vi.hoisted(() => ({
	listSources: vi.fn(),
	resolveAccess: vi.fn(),
	requests: [] as LocalUsageWorkerRequest[],
	crashSignal: vi.fn<() => "error" | "exit" | undefined>(),
}));

vi.mock("./session-search-sources.js", () => ({ listDesktopSessionSearchSources: listSources }));
vi.mock("./desktop-conversation-service.js", () => ({ getDesktopConversationService: vi.fn() }));
vi.mock("../runtime.js", () => ({ getSharedRuntime: () => ({ resolveSessionAccess: resolveAccess }) }));
vi.mock("node:worker_threads", async () => {
	const { EventEmitter } = await import("node:events");
	return {
		Worker: class extends EventEmitter {
			constructor(_path: string, { workerData }: { workerData: LocalUsageWorkerRequest }) {
				super();
				const request = structuredClone(workerData);
				requests.push(request);
				const reader = new FileConversationRuntimeSessionFileHistoryReader();
				void Promise.resolve()
					.then(async () => {
						const signal = crashSignal();
						if (signal) {
							if (signal === "error") this.emit("error", new Error("worker failed"));
							this.emit("exit", 1);
							return;
						}
						const result =
							request.kind === "snapshot"
								? await collectLocalUsage(request.sessions, request.index, reader)
								: projectLocalUsageCallDetail(request.row, reader.read(request.path).history);
						this.emit("message", structuredClone(result));
					})
					.catch((error: unknown) => this.emit("error", error));
			}
		},
	};
});

beforeEach(() => {
	requests.length = 0;
	crashSignal.mockReset();
	listSources.mockReset();
	resolveAccess.mockReset();
});

it("refreshes in latest-session order and excludes revoked history from the worker and call detail", async () => {
	const root = await mkdtemp(join(tmpdir(), "vetta-usage-service-"));
	const repository = new FileConversationRepository({ rootDir: root });
	const timestamp = 1732900000000;
	const clock = vi.spyOn(Date, "now");
	try {
		const sessions = [];
		for (const [index, sessionId] of ["older", "newer", "private"].entries()) {
			await repository.create({ sessionId, createdAt: timestamp });
			const message = createAssistantMessage(
				{ api: "openai-completions", provider: "openai", model: "test" },
				{ timestamp },
			);
			message.content = [{ type: "text", text: sessionId }];
			await repository.append(sessionId, 0, [
				{ type: "message.appended", turnId: "turn", sessionId, timestamp, message },
			]);
			sessions.push({
				path: await realpath(repository.resolveConversationPath(sessionId)),
				name: sessionId,
				modifiedAt: index,
			});
		}
		const allowed = new Set(sessions.slice(0, 2).map(({ path }) => path));
		listSources.mockResolvedValue([{ cwd: root, sessions }]);
		resolveAccess.mockImplementation((path: string) => ({ readHistory: allowed.has(path) }));
		clock.mockReturnValue(timestamp);
		const localUsage = createLocalUsageReader();
		const first = await localUsage.list();
		expect(first.rows.map(({ sessionName }) => sessionName)).toEqual(["newer", "older"]);
		expect(await localUsage.detail(first.rows[0].id)).toMatchObject({ reply: { text: "newer" } });

		allowed.delete(sessions[1].path);
		expect(await localUsage.detail(first.rows[0].id)).toBeNull();
		expect(await localUsage.list()).toBe(first);
		const [refreshed, concurrent] = await Promise.all([localUsage.list(true), localUsage.list(true)]);
		expect(concurrent).toBe(refreshed);
		expect(refreshed.rows).toEqual([first.rows[1]]);
		const snapshots = requests.filter((request) => request.kind === "snapshot");
		expect(snapshots).toHaveLength(2);
		expect(snapshots[1].sessions.map(({ path }) => path)).toEqual([sessions[0].path]);
		expect(Array.from(snapshots[1].index?.keys() ?? [])).toEqual([sessions[0].path]);
		expect(requests.filter(({ kind }) => kind === "detail")).toHaveLength(1);
	} finally {
		clock.mockRestore();
		await repository.close();
		await rm(root, { recursive: true, force: true });
	}
});

it("rechecks access before replacing an exited usage worker and releases failed reads for retry", async () => {
	const sessions = [{ path: "/test/usage.jsonl", name: "test", modifiedAt: 0 }];
	listSources.mockResolvedValue([{ cwd: "/test", sessions }]);
	let allowed = true;
	resolveAccess.mockImplementation(() => ({ readHistory: allowed }));
	crashSignal.mockImplementationOnce(() => {
		allowed = false;
		return "error";
	});
	await expect(createLocalUsageReader().list()).resolves.toEqual({ rows: [], partial: false });
	expect(listSources).toHaveBeenCalledTimes(2);
	expect(requests).toHaveLength(1);

	allowed = true;
	crashSignal.mockReturnValue("exit");
	const usage = createLocalUsageReader();
	const beforeFailures = requests.length;
	await expect(usage.list()).rejects.toThrow("Usage reader stopped");
	expect(requests).toHaveLength(beforeFailures + 2);
	allowed = false;
	await expect(usage.list()).resolves.toEqual({ rows: [], partial: false });
});
