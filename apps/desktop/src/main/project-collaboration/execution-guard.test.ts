import { expect, it } from "vitest";
import {
	authorizeCollaborationTool,
	registerCollaborationSession,
	unregisterCollaborationSession,
	withExternalCollaborationWriter,
} from "./execution-guard.js";

it("holds the shared writer until an aborted external process has actually settled", async () => {
	const signal = new AbortController();
	let entered!: () => void;
	const started = new Promise<void>((resolve) => {
		entered = resolve;
	});
	let exit!: () => void;
	const stopped = new Promise<void>((resolve) => {
		exit = resolve;
	});
	registerCollaborationSession("native", "/shared", () => true);
	const external = withExternalCollaborationWriter("/shared", "external", signal.signal, async () => {
		entered();
		await stopped;
	});
	let acquired = false;
	try {
		await started;
		const native = authorizeCollaborationTool(
			{ sessionId: "native", turnId: "turn", toolName: "write", input: {} },
			new AbortController().signal,
		).then(() => {
			acquired = true;
		});
		signal.abort();
		await Promise.resolve();
		expect(acquired).toBe(false);
		exit();
		await external;
		await native;
		expect(acquired).toBe(true);
	} finally {
		exit();
		await external;
		unregisterCollaborationSession("native");
	}
});
