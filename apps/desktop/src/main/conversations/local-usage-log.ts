import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { LocalUsageCallDetail, LocalUsageRow, LocalUsageSnapshot } from "../../shared/local-usage-log.js";
import { getSharedRuntime } from "../runtime.js";
import { getDesktopConversationService } from "./desktop-conversation-service.js";
import type { LocalUsageIndex, LocalUsageIndexedSnapshot } from "./local-usage-index.js";
import { listDesktopSessionSearchSources } from "./session-search-sources.js";

export type LocalUsageWorkerRequest =
	| { kind: "snapshot"; sessions: readonly { path: string; name: string }[]; index: LocalUsageIndex | undefined }
	| { kind: "detail"; path: string; row: LocalUsageRow };

class UsageWorkerExited extends Error {}

function readInWorker<T>(request: LocalUsageWorkerRequest, timeoutMs: number): Promise<T> {
	return new Promise<T>((done, reject) => {
		const worker = new Worker(join(dirname(fileURLToPath(import.meta.url)), "local-usage-worker.js"), {
			workerData: request,
			resourceLimits: { maxOldGenerationSizeMb: 384 },
		});
		const timeout = setTimeout(() => {
			void worker.terminate();
			reject(new Error("Usage log read timed out"));
		}, timeoutMs);
		worker.once("message", (result: T) => {
			clearTimeout(timeout);
			done(result);
		});
		worker.once("error", (error) => {
			clearTimeout(timeout);
			reject(new UsageWorkerExited("Usage reader stopped before returning a result", { cause: error }));
		});
		worker.once("exit", () => {
			clearTimeout(timeout);
			reject(new UsageWorkerExited("Usage reader stopped before returning a result"));
		});
	});
}

async function readVisibleHistory(index: LocalUsageIndex | undefined): Promise<LocalUsageIndexedSnapshot> {
	const sessions = new Map<string, { path: string; name: string; modified: number }>();
	let partial = false;
	for (const source of await listDesktopSessionSearchSources()) {
		try {
			const items =
				source.sessions ?? (await getDesktopConversationService().listSessions(source.cwd, source.sessionDir));
			for (const item of items) {
				const access = source.sessions ? await getSharedRuntime().resolveSessionAccess(item.path) : item.access;
				if (access?.readHistory)
					sessions.set(item.path, { path: item.path, name: item.name || "", modified: item.modifiedAt });
			}
		} catch {
			partial = true;
		}
	}
	if (!sessions.size) return { snapshot: { rows: [], partial }, index: new Map() };
	const latest = [...sessions.values()].sort((left, right) => right.modified - left.modified).slice(0, 250);
	const visibleIndex =
		index &&
		new Map(
			latest.flatMap(({ path }) => {
				const cached = index.get(path);
				return cached ? [[path, cached] as const] : [];
			}),
		);
	const result = await readInWorker<LocalUsageIndexedSnapshot>(
		{ kind: "snapshot", sessions: latest, index: visibleIndex },
		60_000,
	);
	return {
		index: result.index,
		snapshot: {
			...result.snapshot,
			annualPartial:
				(result.snapshot.annualPartial ?? result.snapshot.partial) || partial || latest.length < sessions.size,
			partial: result.snapshot.partial || partial || latest.length < sessions.size,
		},
	};
}

async function readCallDetail(row: LocalUsageRow): Promise<LocalUsageCallDetail | null> {
	const path = await realpath(row.sessionId).catch((error: unknown) => {
		if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return null;
		throw error;
	});
	if (!path || !(await getSharedRuntime().resolveSessionAccess(path))?.readHistory) return null;
	return readInWorker<LocalUsageCallDetail | null>({ kind: "detail", path, row }, 15_000);
}

async function retryInterruptedRead<T>(read: () => Promise<T>): Promise<T> {
	try {
		return await read();
	} catch (error) {
		if (!(error instanceof UsageWorkerExited)) throw error;
		await delay(250);
		// Re-enter the reader so paths and current history access are checked again.
		return read();
	}
}

export function createLocalUsageReader() {
	let inFlight: Promise<LocalUsageSnapshot> | undefined;
	let lastRead = 0;
	// Carry the bounded, rebuildable index across the existing short-lived snapshot workers.
	let index: LocalUsageIndex | undefined;
	const detailRequests = new Map<string, Promise<LocalUsageCallDetail | null>>();
	return {
		list(refresh = false) {
			if (!inFlight || (refresh && lastRead !== Infinity) || Date.now() - lastRead > 30_000) {
				lastRead = Infinity;
				inFlight = retryInterruptedRead(() => readVisibleHistory(index))
					.then((result) => {
						index = result.index;
						lastRead = Date.now();
						return result.snapshot;
					})
					.catch((error: unknown) => {
						inFlight = undefined;
						throw error;
					});
			}
			return inFlight;
		},
		async detail(id: string) {
			const row = (await inFlight)?.rows.find((item) => item.id === id);
			if (!row) return null;
			const pending = detailRequests.get(id);
			if (pending) return pending;
			if (detailRequests.size >= 4) throw new Error("Too many usage detail requests");
			const request = retryInterruptedRead(() => readCallDetail(row)).finally(() => detailRequests.delete(id));
			detailRequests.set(id, request);
			return request;
		},
	};
}
