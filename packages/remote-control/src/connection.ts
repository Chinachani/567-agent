import { decodeRemoteFrame } from "./protocol.js";
import type {
	RemoteConnectionEvent,
	RemoteConnectionOptions,
	RemoteConnectionSnapshot,
	RemoteConnectionState,
	RemoteDiagnostics,
	RemoteError,
	RemoteEvent,
	RemoteEventName,
	RemoteFrame,
	RemoteHelloAck,
	RemoteRequest,
	RemoteResponse,
	RemoteTransport,
} from "./types.js";
import { NOOP_REMOTE_LOGGER, REMOTE_PROTOCOL_VERSION } from "./types.js";

interface PendingRequest {
	readonly request: RemoteRequest;
	readonly resolve: (payload: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly startedAt: number;
	readonly timeout: ReturnType<typeof setTimeout>;
}

export class RemoteConnection {
	private state: RemoteConnectionState = "idle";
	private activeAttempt?: symbol;
	private readonly connectionId: string;
	private readonly logger;
	private readonly now: () => number;
	private readonly requestTimeoutMs: number;
	private readonly pending = new Map<string, PendingRequest>();
	private readonly listeners = new Set<(event: RemoteConnectionEvent) => void>();
	private peerDeviceId: string | undefined;
	private eventPublisherId: string | undefined;
	private lastEventSequence = 0;
	private lastAckSequence = 0;
	private reconnectCount = 0;
	private lastRttMs: number | undefined;
	private lastErrorCode: RemoteError["code"] | undefined;
	private requestCounter = 0;
	private outboundEventSequence = 0;
	private readonly outboundEvents = new Map<number, RemoteEvent>();

	constructor(
		private readonly transport: RemoteTransport,
		private readonly options: RemoteConnectionOptions,
	) {
		this.connectionId = options.connectionId ?? `conn-${options.deviceId}-${Math.random().toString(36).slice(2, 10)}`;
		this.logger = options.logger ?? NOOP_REMOTE_LOGGER;
		this.now = options.now ?? Date.now;
		this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
	}

	onEvent(listener: (event: RemoteConnectionEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	getSnapshot(): RemoteConnectionSnapshot {
		return {
			state: this.state,
			deviceId: this.options.deviceId,
			connectionId: this.connectionId,
			peerDeviceId: this.peerDeviceId,
			lastEventSequence: this.lastEventSequence,
			lastAckSequence: this.lastAckSequence,
			pendingRequestCount: this.pending.size,
			reconnectCount: this.reconnectCount,
			lastRttMs: this.lastRttMs,
			lastErrorCode: this.lastErrorCode,
		};
	}

	async connect(): Promise<void> {
		if (this.activeAttempt) return;
		// A logical connection (and its event cursor) can outlive multiple transports.
		const attempt = Symbol();
		this.activeAttempt = attempt;
		this.setState(this.state === "idle" ? "connecting" : "reconnecting");
		try {
			await this.transport.connect({
				onFrame: (frame) => {
					if (this.activeAttempt === attempt) this.handleFrame(frame);
				},
				onClose: (reason) => {
					if (this.activeAttempt === attempt) this.handleClose(reason);
				},
			});
			if (this.activeAttempt !== attempt) return;
			await this.transport.send({
				type: "hello",
				protocolVersion: REMOTE_PROTOCOL_VERSION,
				role: this.options.role,
				deviceId: this.options.deviceId,
				deviceName: this.options.deviceName,
				capabilities: this.options.capabilities,
				connectionId: this.connectionId,
			});
		} catch (error) {
			if (this.activeAttempt === attempt) {
				// A failed hello can leave an open socket. Release it before listeners retry.
				await this.transport.close().catch(() => this.logger.debug("remote handshake cleanup failed"));
				if (this.activeAttempt === attempt) {
					this.activeAttempt = undefined;
					this.setState("failed");
				}
			}
			throw error;
		}
		if (this.activeAttempt !== attempt) return;
		this.logger.info("remote connection handshake sent", {
			deviceId: this.options.deviceId,
			connectionId: this.connectionId,
		});
	}

	async close(): Promise<void> {
		if (this.state === "closed") return;
		this.activeAttempt = undefined;
		this.peerDeviceId = undefined;
		this.rejectPending("remote connection closed");
		this.setState("closed");
		await this.transport.close();
	}

	async request(method: RemoteRequest["method"], payload?: unknown, sessionId?: string): Promise<unknown> {
		if (this.state !== "online") throw new Error(`remote connection is ${this.state}`);
		const request: RemoteRequest = {
			type: "request",
			requestId: `${this.connectionId}-${this.now()}-${this.requestCounter++}`,
			method,
			sessionId,
			payload,
		};
		return await new Promise((resolve, reject) => {
			const timeout = setTimeout(() => {
				this.pending.delete(request.requestId);
				const error = new Error(`remote request timed out: ${method}`);
				this.lastErrorCode = "request_timeout";
				this.emit({ type: "error", error: { code: "request_timeout", message: error.message, retryable: true } });
				reject(error);
			}, this.requestTimeoutMs);
			this.pending.set(request.requestId, { request, resolve, reject, startedAt: this.now(), timeout });
			void this.transport.send(request).catch((error: unknown) => {
				clearTimeout(timeout);
				this.pending.delete(request.requestId);
				reject(error instanceof Error ? error : new Error(String(error)));
			});
		});
	}

	async respond(
		requestId: string,
		response: { success: true; payload?: unknown } | { success: false; error: RemoteError },
	): Promise<void> {
		if (this.state !== "online") throw new Error(`remote connection is ${this.state}`);
		await this.transport.send({ type: "response", requestId, ...response });
	}

	async emitEvent(name: RemoteEventName, payload?: unknown, sessionId?: string): Promise<RemoteEvent> {
		if (this.state !== "online") throw new Error(`remote connection is ${this.state}`);
		const event =
			this.options.eventJournal?.append({ name, payload, sessionId }) ??
			this.appendLocalEvent(name, payload, sessionId);
		await this.transport.send(event);
		return event;
	}

	getOutboundEventCursor(): { publisherId: string; sequence: number } {
		return {
			publisherId: this.options.eventJournal?.publisherId ?? this.connectionId,
			sequence: this.options.eventJournal?.sequence ?? this.outboundEventSequence,
		};
	}

	private appendLocalEvent(name: RemoteEventName, payload?: unknown, sessionId?: string): RemoteEvent {
		const sequence = ++this.outboundEventSequence;
		const event: RemoteEvent = {
			type: "event",
			eventId: `${this.connectionId}-event-${sequence}`,
			sequence,
			name,
			sessionId,
			payload,
		};
		this.outboundEvents.set(sequence, event);
		while (this.outboundEvents.size > 256) {
			const oldest = this.outboundEvents.keys().next().value;
			if (oldest === undefined) break;
			this.outboundEvents.delete(oldest);
		}
		return event;
	}

	private handleFrame(frame: RemoteFrame): void {
		const safeFrame = decodeRemoteFrame(frame);
		if (safeFrame.type === "hello_ack") {
			this.handleHelloAck(safeFrame);
			return;
		}
		if (safeFrame.type === "request") {
			if (this.state !== "online") return;
			this.emit({ type: "remote-request", request: safeFrame });
			return;
		}
		if (safeFrame.type === "response") {
			this.handleResponse(safeFrame);
			return;
		}
		if (safeFrame.type === "event") {
			this.handleEvent(safeFrame);
			return;
		}
		if (safeFrame.type === "ack") {
			if (safeFrame.sequence > this.getOutboundEventCursor().sequence) return;
			this.lastAckSequence = Math.max(this.lastAckSequence, safeFrame.sequence);
			if (this.options.eventJournal) this.options.eventJournal.acknowledge(safeFrame.sequence);
			else {
				for (const sequence of this.outboundEvents.keys()) {
					if (sequence <= safeFrame.sequence) this.outboundEvents.delete(sequence);
				}
			}
			return;
		}
		if (safeFrame.type === "resume") {
			const journal = this.options.eventJournal;
			if (journal && !journal.canReplayFrom(safeFrame.lastEventSequence)) {
				// A fresh stream lets existing peers reconnect and use the canonical turn snapshot.
				if (this.state === "online") {
					journal.reset();
					const attempt = this.activeAttempt;
					void this.transport.close().catch(() => this.logger.debug("remote event recovery close failed"));
					if (this.activeAttempt === attempt) this.handleClose("remote event replay window expired");
				}
				return;
			}
			const events =
				journal?.after(safeFrame.lastEventSequence) ??
				[...this.outboundEvents]
					.filter(([sequence]) => sequence > safeFrame.lastEventSequence)
					.map(([, event]) => event);
			this.replayEvents(events);
			return;
		}
		if (safeFrame.type === "hello") {
			this.logger.debug("remote frame is not handled by client connection", { type: safeFrame.type });
		}
	}

	private handleHelloAck(frame: RemoteHelloAck): void {
		// A relay can have more than one connection attempt in flight while a
		// client is recovering.  Only accept the acknowledgement for this
		// connection; a stale acknowledgement must not make the new transport
		// appear online.
		if (frame.connectionId !== this.connectionId) {
			this.logger.warn("remote hello acknowledgement belongs to another connection", {
				connectionId: this.connectionId,
				ackConnectionId: frame.connectionId,
			});
			return;
		}
		this.peerDeviceId = frame.peerDeviceId;
		this.setState("online");
		// A desktop reconnect creates a new transport connection. Replay the
		// shared journal after the handshake so events that were sent while the
		// previous socket was closing are delivered without requiring the phone
		// to issue a second request. ACKs remove entries from the journal.
		const replay = this.options.eventJournal?.after(0) ?? [];
		this.replayEvents(replay);
		this.logger.info("remote connection online", {
			deviceId: this.options.deviceId,
			peerDeviceId: frame.peerDeviceId,
			connectionId: this.connectionId,
		});
	}

	private replayEvents(events: readonly RemoteEvent[]): void {
		for (const event of events) {
			void this.transport.send(event).catch(() => {
				this.logger.debug("remote event replay interrupted", { sequence: event.sequence });
			});
		}
	}

	private handleResponse(frame: RemoteResponse): void {
		const pending = this.pending.get(frame.requestId);
		if (!pending) {
			this.logger.warn("remote response has no pending request", { requestId: frame.requestId });
			return;
		}
		this.pending.delete(frame.requestId);
		clearTimeout(pending.timeout);
		this.lastRttMs = Math.max(0, this.now() - pending.startedAt);
		if (frame.success) pending.resolve(frame.payload);
		else {
			this.lastErrorCode = frame.error?.code ?? "internal_error";
			const error = new Error(frame.error?.message ?? "remote request failed");
			this.emit({
				type: "error",
				error: frame.error ?? { code: "internal_error", message: error.message, retryable: false },
			});
			pending.reject(error);
		}
	}

	private handleEvent(event: RemoteEvent): void {
		const suffix = `-event-${event.sequence}`;
		const publisherId = event.eventId.endsWith(suffix) ? event.eventId.slice(0, -suffix.length) : undefined;
		if (publisherId && publisherId !== this.eventPublisherId) {
			this.eventPublisherId = publisherId;
			this.lastEventSequence = event.sequence - 1;
		}
		if (event.sequence <= this.lastEventSequence) {
			this.logger.debug("duplicate remote event ignored", { sequence: event.sequence, eventId: event.eventId });
			return;
		}
		if (event.sequence !== this.lastEventSequence + 1) {
			this.lastErrorCode = "transport_closed";
			this.logger.warn("remote event sequence gap", {
				expected: this.lastEventSequence + 1,
				received: event.sequence,
			});
			this.setState("recovering");
			void this.transport
				.send({ type: "resume", lastEventSequence: this.lastEventSequence })
				.catch((error: unknown) => {
					this.logger.warn("remote event recovery request failed", {
						error: error instanceof Error ? error.message : String(error),
					});
				});
			return;
		}
		this.lastEventSequence = event.sequence;
		if (this.state === "recovering") this.setState("online");
		this.emit({ type: "remote-event", event });
		void this.transport.send({ type: "ack", sequence: event.sequence }).catch((error: unknown) => {
			this.logger.warn("remote event ack failed", {
				sequence: event.sequence,
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	private handleClose(reason?: string): void {
		if (!this.activeAttempt) return;
		this.activeAttempt = undefined;
		this.peerDeviceId = undefined;
		this.reconnectCount += 1;
		this.rejectPending("remote transport closed");
		this.logger.warn("remote transport closed", {
			deviceId: this.options.deviceId,
			connectionId: this.connectionId,
			reason,
			reconnectCount: this.reconnectCount,
		});
		this.setState("reconnecting");
	}

	private rejectPending(message: string): void {
		this.lastErrorCode = "transport_closed";
		for (const pending of this.pending.values()) {
			clearTimeout(pending.timeout);
			pending.reject(new Error(message));
		}
		this.pending.clear();
	}

	private setState(state: RemoteConnectionState): void {
		if (this.state === state) return;
		this.state = state;
		this.emit({ type: "state", state });
	}

	private emit(event: RemoteConnectionEvent): void {
		for (const listener of this.listeners) listener(event);
	}
}

export function diagnosticsFromSnapshot(snapshot: RemoteConnectionSnapshot): RemoteDiagnostics {
	return snapshot;
}
