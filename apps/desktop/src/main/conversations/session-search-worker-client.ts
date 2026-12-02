import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { Worker } from "node:worker_threads";
import type { DesktopSessionSearchEvent } from "../../shared/session-search.js";
import { getApplicationCacheService } from "../cache/application-cache-service.js";
import type { SessionSearchWorkerRequest } from "./session-search-worker-protocol.js";

const HOST_DIR = dirname(fileURLToPath(import.meta.url));
const CRASH_RETRY_DELAY_MS = 250;

type StartRequest = Extract<SessionSearchWorkerRequest, { type: "start" }>;

interface PendingSearch {
	readonly request: StartRequest;
	readonly onEvent: (event: DesktopSessionSearchEvent) => void;
	worker: Worker;
	canRetry: boolean;
}

/** One lazily-created worker; completed queries share a bounded index until the idle timeout. */
export class SessionSearchWorkerClient {
	private worker?: Worker;
	private idleTimer?: ReturnType<typeof setTimeout>;
	private nextRequestId = 0;
	private readonly pending = new Map<string, PendingSearch>();

	constructor(
		private readonly spawn = () =>
			new Worker(join(HOST_DIR, "session-search-worker.js"), {
				resourceLimits: { maxOldGenerationSizeMb: 512 },
				workerData: getApplicationCacheService().namespace("session-search").rootDir,
			}),
	) {}

	start(request: StartRequest, onEvent: (event: DesktopSessionSearchEvent) => void): () => void {
		const publicId = request.requestId;
		// A caller can reuse its ID after cancellation. Keep late replies tied to the original search.
		const requestId = String(++this.nextRequestId);
		const snapshot = structuredClone({ ...request, requestId });
		const worker = this.getWorker();
		clearTimeout(this.idleTimer);
		const search: PendingSearch = {
			request: snapshot,
			onEvent: (event) => onEvent({ ...event, requestId: publicId }),
			worker,
			canRetry: true,
		};
		this.pending.set(requestId, search);
		try {
			worker.postMessage(snapshot);
		} catch (error) {
			this.pending.delete(requestId);
			this.scheduleIdleStop();
			throw error;
		}
		// Starts replace the worker's shared catalog roots. A prior scope must not be replayed after that change.
		for (const active of this.pending.values()) {
			if (active !== search && active.canRetry && !isDeepStrictEqual(active.request.roots, snapshot.roots))
				active.canRetry = false;
		}
		return () => {
			if (!this.pending.delete(requestId)) return;
			try {
				if (this.worker === search.worker)
					search.worker.postMessage({ type: "cancel", requestId } satisfies SessionSearchWorkerRequest);
			} catch {
				// Cancellation has already detached the listener, even if the worker is exiting.
			}
			this.scheduleIdleStop();
		};
	}

	invalidate(): void {
		// The original source snapshot may no longer describe the current catalog.
		for (const search of this.pending.values()) search.canRetry = false;
		this.worker?.postMessage({ type: "invalidate" } satisfies SessionSearchWorkerRequest);
	}

	private getWorker(): Worker {
		if (this.worker) return this.worker;
		const worker = this.spawn();
		this.worker = worker;
		worker.on("message", (event: DesktopSessionSearchEvent) => {
			if (this.worker !== worker) return;
			const search = this.pending.get(event.requestId);
			if (search?.worker !== worker) return;
			// A non-empty batch may already be queued for the caller's live access checks.
			if (event.results?.length) search.canRetry = false;
			if (event.done) this.pending.delete(event.requestId);
			search.onEvent(event);
			this.scheduleIdleStop();
		});
		const failed = () => {
			if (this.worker !== worker) return;
			this.worker = undefined;
			clearTimeout(this.idleTimer);
			const interrupted = [...this.pending.values()].filter((search) => search.worker === worker);
			const lastRequestId = this.nextRequestId;
			// Back off once before replacing the worker. Cancellation, catalog changes and
			// a newer search can supersede the interrupted reads while it is down.
			if (interrupted.length)
				setTimeout(() => this.recover(interrupted, lastRequestId), CRASH_RETRY_DELAY_MS).unref();
		};
		worker.on("error", failed);
		worker.on("exit", failed);
		worker.unref();
		return worker;
	}

	private recover(interrupted: PendingSearch[], lastRequestId: number): void {
		let replacement: Worker | undefined;
		// The worker's catalog roots are shared. A fresh start takes precedence over replaying old scopes.
		if (
			this.nextRequestId === lastRequestId &&
			interrupted.some((search) => search.canRetry && this.pending.has(search.request.requestId))
		) {
			try {
				replacement = this.getWorker();
			} catch {
				// A single replacement attempt serves all requests interrupted by this crash.
			}
		}
		for (const search of interrupted) {
			const { requestId } = search.request;
			if (!this.pending.has(requestId)) continue;
			if (search.canRetry && replacement && this.worker === replacement && this.nextRequestId === lastRequestId) {
				search.canRetry = false;
				search.worker = replacement;
				try {
					replacement.postMessage(search.request);
					continue;
				} catch {
					// A failed dispatch uses the same terminal event as an exhausted retry.
				}
			}
			this.pending.delete(requestId);
			search.onEvent({ requestId, done: true, error: "search-failed" });
		}
		this.scheduleIdleStop();
	}

	private scheduleIdleStop(): void {
		const worker = this.worker;
		if (!worker || this.pending.size > 0) return;
		clearTimeout(this.idleTimer);
		this.idleTimer = setTimeout(() => {
			this.worker = undefined;
			void worker.terminate();
		}, 60_000);
		this.idleTimer.unref();
	}
}
