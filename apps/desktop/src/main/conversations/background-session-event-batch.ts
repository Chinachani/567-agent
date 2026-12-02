import type { SessionEvent } from "@567agent/runtime-core";

type StreamDelta = Extract<
	SessionEvent,
	{ type: "message.delta" | "thinking.delta" | "text_delta" | "thinking_delta" }
>;

function isStreamDelta(event: SessionEvent): event is StreamDelta {
	return (
		event.type === "message.delta" ||
		event.type === "thinking.delta" ||
		event.type === "text_delta" ||
		event.type === "thinking_delta"
	);
}

function sameStream(left: StreamDelta, right: StreamDelta): boolean {
	if (left.type !== right.type || left.source !== right.source || left.sessionId !== right.sessionId) return false;
	if (left.channel !== "assistant" || right.channel !== "assistant") return left.channel === right.channel;
	return (
		left.turnId === right.turnId &&
		left.modelCallIndex === right.modelCallIndex &&
		left.contentIndex === right.contentIndex
	);
}

/** Batches adjacent background text only. Other events flush first and are sent synchronously. */
export class BackgroundSessionEventBatch {
	private pending: StreamDelta | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly send: (event: SessionEvent) => void) {}

	push(event: SessionEvent, background: boolean): void {
		if (!background || !isStreamDelta(event) || event.delta.length >= 16_384) {
			this.flush();
			this.send(event);
			return;
		}
		if (this.pending && sameStream(this.pending, event) && this.pending.delta.length + event.delta.length <= 16_384) {
			this.pending = { ...event, delta: this.pending.delta + event.delta };
			return;
		}
		this.flush();
		this.pending = event;
		this.timer = setTimeout(() => this.flush(), 80);
		this.timer.unref?.();
	}

	dispose(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
		this.pending = undefined;
	}

	private flush(): void {
		const pending = this.pending;
		this.dispose();
		if (pending) this.send(pending);
	}
}
