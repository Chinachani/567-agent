interface SessionRequest {
	readonly requestId: string;
	readonly sessionId: string;
}

type Handler<Request, Result> = (request: Request, signal: AbortSignal) => Promise<Result>;
type Listener<Request> = (request: Request, pending: boolean) => void;

/** The first answer atomically removes the request and closes every other presenter. */
export class PendingConversationRequests<Request extends SessionRequest, Result> {
	private readonly entries = new Map<string, { request: Request; finish: (result: Result) => void }>();
	private readonly listeners = new Set<Listener<Request>>();

	constructor(private readonly cancelled: Result) {}

	list(): Request[] {
		return Array.from(this.entries.values(), (entry) => entry.request);
	}

	onChanged(listener: Listener<Request>): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	respond(request: Request, result: Result): boolean {
		const pending = this.entries.get(request.requestId);
		if (pending?.request !== request) return false;
		pending.finish(result);
		return true;
	}

	handle(request: Request, handlers: readonly Handler<Request, Result>[], signal?: AbortSignal): Promise<Result> {
		if (signal?.aborted || this.entries.has(request.requestId)) return Promise.resolve(this.cancelled);
		return new Promise<Result>((resolve, reject) => {
			const controller = new AbortController();
			const cancel = () => finish(this.cancelled);
			const finish = (result: Result, failure?: unknown) => {
				if (controller.signal.aborted) return;
				this.entries.delete(request.requestId);
				signal?.removeEventListener("abort", cancel);
				controller.abort();
				if (failure !== undefined) reject(failure);
				else resolve(result);
				for (const listener of this.listeners) listener(request, false);
			};
			this.entries.set(request.requestId, { request, finish });
			signal?.addEventListener("abort", cancel, { once: true });
			try {
				for (const handler of handlers) {
					if (controller.signal.aborted) return;
					void handler(request, controller.signal).then(finish, (error) => finish(this.cancelled, error));
				}
				if (!controller.signal.aborted) {
					for (const listener of this.listeners) listener(request, true);
				}
			} catch (error) {
				finish(this.cancelled, error);
			}
		});
	}
}
