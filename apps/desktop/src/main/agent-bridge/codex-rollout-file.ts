import type { CodexRolloutReader } from "@567agent/agent-bridge";
import type { SessionFiles } from "./session-files.js";

const HEADER_BYTES = 64 * 1024;
const THREAD_BYTES = 2 * 1024 * 1024;
const SESSION_BYTES = 8 * THREAD_BYTES;

export function createCodexRolloutReader(files: SessionFiles): CodexRolloutReader | undefined {
	const contains = files.containsPath;
	if (!contains) return;
	let roots: Promise<(string | undefined)[]> | undefined;
	let remaining = SESSION_BYTES;
	return async ({ path, threadId }) => {
		if (
			!files.isAbsolute(path) ||
			!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(threadId) ||
			remaining < HEADER_BYTES
		)
			return;
		if (!path.toLowerCase().endsWith(`${threadId.toLowerCase()}.jsonl`)) return;
		roots ??= (async () => {
			const preferred = (await files.codexRoot?.()) ?? files.join(await files.home(), ".codex");
			if (!files.isAbsolute(preferred)) return [];
			const home = await files.realPath(preferred);
			return Promise.all(
				["sessions", "archived_sessions"].map(async (dir) => {
					const canonical = await files.realPath(files.join(home, dir)).catch(() => undefined);
					return canonical && contains(home, canonical) ? canonical : undefined;
				}),
			);
		})();
		const [directories, canonical] = await Promise.all([roots, files.realPath(path)]);
		if (!directories.some((root) => root !== undefined && contains(root, canonical))) return;
		const head = await files.head(canonical, HEADER_BYTES);
		if (!head) return;
		remaining -= head.length;
		if (head.length < HEADER_BYTES) return { jsonl: head.toString("utf8"), complete: true };
		const newline = head.indexOf(0x0a);
		if (newline < 0 || remaining === 0) return;
		const bytes = Math.min(THREAD_BYTES, remaining);
		const payload = await (files.tail ?? files.head)(canonical, bytes);
		if (!payload) return;
		remaining -= payload.length;
		if (payload.length < bytes) return { jsonl: payload.toString("utf8"), complete: true };
		const boundary = payload.indexOf(0x0a);
		if (boundary < 0) return;
		const jsonl = files.tail
			? `${head.subarray(0, newline).toString("utf8")}\n${payload.subarray(boundary + 1).toString("utf8")}`
			: payload.toString("utf8");
		return { jsonl, complete: false };
	};
}
