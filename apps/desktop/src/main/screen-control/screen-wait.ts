import type { ScreenLocateRequest } from "./screen-control-tools.js";
import type { ElementSnapshot } from "./screen-elements.js";

export type Lookup = Pick<ScreenLocateRequest, "query" | "waitFor" | "timeoutMs">;
type LookupResult = { status: "matched"; snapshot: ElementSnapshot } | { status: "timeout" | "unavailable" | "stale" };

export function matchesCondition(snapshot: ElementSnapshot, waitFor: Lookup["waitFor"]) {
	if (!waitFor) return true;
	return waitFor === "visible" ? snapshot.elements.length > 0 : snapshot.complete && snapshot.elements.length === 0;
}

function pause(signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(finish, 250);
		function finish() {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		}
		signal.addEventListener("abort", finish, { once: true });
	});
}

// The timeout includes helper startup and the final probe. Never poll across observations.
export async function lookupControls(
	lookup: Lookup,
	expiresAt: number,
	signal: AbortSignal,
	valid: () => boolean,
	read: (query: string | undefined, signal: AbortSignal) => Promise<ElementSnapshot | undefined>,
): Promise<LookupResult> {
	const deadline = Math.min(expiresAt, performance.now() + (lookup.timeoutMs ?? 3000));
	const timeout = new AbortController();
	const timer = setTimeout(() => timeout.abort(), Math.max(0, Math.ceil(deadline - performance.now())));
	const pending = AbortSignal.any([signal, timeout.signal]);
	function failure() {
		signal.throwIfAborted();
		if (!valid() || performance.now() >= expiresAt) return "stale";
		if (timeout.signal.aborted || performance.now() >= deadline) return "timeout";
	}
	try {
		while (true) {
			const before = failure();
			if (before) return { status: before };
			const snapshot = await read(lookup.query?.trim(), pending).catch((error: unknown) => {
				if (!pending.aborted) throw error;
				return undefined;
			});
			const after = failure();
			if (after) return { status: after };
			if (!snapshot) return { status: "unavailable" };
			if (matchesCondition(snapshot, lookup.waitFor)) return { status: "matched", snapshot };
			await pause(pending);
		}
	} finally {
		clearTimeout(timer);
	}
}
