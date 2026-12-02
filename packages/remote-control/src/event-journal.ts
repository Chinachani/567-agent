import type { RemoteEvent, RemoteEventName } from "./types.js";

export interface RemoteEventInput {
	readonly name: RemoteEventName;
	readonly sessionId?: string;
	readonly payload?: unknown;
}

/**
 * Keeps the small, in-memory replay window shared by successive transport
 * connections for one paired desktop target. The journal deliberately holds
 * protocol payloads only; conversation history remains the durable source of
 * truth and is read through session.history/session.turn.read.
 */
export class RemoteEventJournal {
	private nextSequence = 0;
	private epoch = 0;
	private bytes = 0;
	private readonly encoder = new TextEncoder();
	private readonly events = new Map<number, { frame: RemoteEvent; bytes: number }>();

	constructor(
		private readonly initialPublisherId: string,
		private readonly maxEvents = 256,
		private readonly maxBytes = 2 * 1024 * 1024,
	) {
		if (!/^[A-Za-z0-9._:-]{1,256}$/.test(initialPublisherId)) throw new Error("Invalid remote event publisher id");
		if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > 4096) {
			throw new Error("Invalid remote event journal size");
		}
		if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Invalid remote event journal byte budget");
	}

	get sequence(): number {
		return this.nextSequence;
	}

	get publisherId(): string {
		return this.epoch === 0 ? this.initialPublisherId : `${this.initialPublisherId.slice(0, 236)}-r${this.epoch}`;
	}

	canReplayFrom(sequence: number): boolean {
		const first = this.events.keys().next().value ?? this.nextSequence + 1;
		return Number.isSafeInteger(sequence) && sequence >= first - 1 && sequence <= this.nextSequence;
	}

	/** Invoked when the peer must recover from the authoritative conversation instead of replay. */
	reset(): void {
		this.epoch += 1;
		this.nextSequence = 0;
		this.bytes = 0;
		this.events.clear();
	}

	append(input: RemoteEventInput): RemoteEvent {
		const sequence = this.nextSequence + 1;
		const event: RemoteEvent = {
			type: "event",
			eventId: `${this.publisherId}-event-${sequence}`,
			sequence,
			name: input.name,
			...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
			...(input.payload === undefined ? {} : { payload: input.payload }),
		};
		const bytes = this.encoder.encode(JSON.stringify(event)).byteLength;
		this.nextSequence = sequence;
		this.events.set(sequence, { frame: event, bytes });
		this.bytes += bytes;
		for (const [candidate, entry] of this.events) {
			if (this.events.size <= this.maxEvents && this.bytes <= this.maxBytes) break;
			this.events.delete(candidate);
			this.bytes -= entry.bytes;
		}
		return event;
	}

	after(sequence: number): readonly RemoteEvent[] {
		if (!Number.isSafeInteger(sequence) || sequence < 0) return [];
		return [...this.events].filter(([candidate]) => candidate > sequence).map(([, event]) => event.frame);
	}

	acknowledge(sequence: number): void {
		if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > this.nextSequence) return;
		for (const [candidate, entry] of this.events) {
			if (candidate > sequence) break;
			this.events.delete(candidate);
			this.bytes -= entry.bytes;
		}
	}
}
