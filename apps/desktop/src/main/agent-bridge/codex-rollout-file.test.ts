import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createCodexRolloutReader } from "./codex-rollout-file.js";
import { localSessionFiles } from "./session-files.js";

const THREAD = "aa729b39-879a-4dfc-8387-90435fab08c8";

it("reads only a Codex rollout below the selected canonical store", async () => {
	const directory = await mkdtemp(join(tmpdir(), "567-codex-rollout-test-"));
	try {
		const home = join(directory, "codex");
		const sessions = join(home, "sessions");
		await mkdir(sessions, { recursive: true });
		const owned = join(sessions, `rollout-${THREAD}.jsonl`);
		const outside = join(directory, `outside-${THREAD}.jsonl`);
		await Promise.all([writeFile(owned, "verified\n"), writeFile(outside, "outside\n")]);
		const head = vi.fn(localSessionFiles.head);
		const read = createCodexRolloutReader({ ...localSessionFiles, head, codexRoot: async () => home })!;
		await expect(read({ path: owned, threadId: THREAD })).resolves.toEqual({ jsonl: "verified\n", complete: true });
		await expect(read({ path: owned, threadId: "invalid" })).resolves.toBeUndefined();
		await expect(read({ path: outside, threadId: THREAD })).resolves.toBeUndefined();
		if (process.platform !== "win32") {
			const link = join(sessions, `symlink-${THREAD}.jsonl`);
			await symlink(outside, link);
			await expect(read({ path: link, threadId: THREAD })).resolves.toBeUndefined();
		}
		expect(head).toHaveBeenCalledTimes(1);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
