import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActionRpcEndpointFilePath, getAgent567HomePath } from "../src/endpoint-file.js";

vi.mock("node:os", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:os")>()),
	homedir: vi.fn(),
}));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

describe("567 Agent profile upgrade", () => {
	let root: string;
	let legacy: string;
	let current: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "agent567-upgrade-"));
		legacy = join(root, ".vetta");
		current = join(root, ".567agent");
		vi.mocked(homedir).mockReturnValue(root);
		vi.stubEnv("AGENT567_HOME", undefined);
		vi.stubEnv("AGENT567_CONFIG_DIR", undefined);
		vi.stubEnv("AGENT567_ACTION_RPC_ENDPOINT_FILE", undefined);
		mkdirSync(legacy);
		writeFileSync(join(legacy, "history.jsonl"), "saved conversation");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		rmSync(root, { recursive: true, force: true });
	});

	it("moves an old profile together and resolves later endpoint lookups in the new profile", () => {
		expect(getAgent567HomePath()).toBe(current);
		expect(readFileSync(join(current, "history.jsonl"), "utf8")).toBe("saved conversation");
		expect(getActionRpcEndpointFilePath()).toBe(join(current, "action-server.json"));
		expect(existsSync(legacy)).toBe(false);
	});

	it("leaves the old profile alone when using an explicit home or an isolated config directory", () => {
		vi.stubEnv("AGENT567_CONFIG_DIR", ".test-agent");
		expect(getAgent567HomePath()).toBe(join(root, ".test-agent"));
		vi.stubEnv("AGENT567_HOME", "~/explicit");
		expect(getAgent567HomePath()).toBe(join(root, "explicit"));
		expect(existsSync(legacy)).toBe(true);
		expect(existsSync(current)).toBe(false);
	});

	it("keeps using a locked profile without creating a partial copy or deleting the original", () => {
		vi.mocked(renameSync).mockImplementationOnce(() => {
			throw Object.assign(new Error("in use"), { code: "EBUSY" });
		});
		expect(getAgent567HomePath()).toBe(legacy);
		expect(getActionRpcEndpointFilePath()).toBe(join(legacy, "action-server.json"));
		expect(readFileSync(join(legacy, "history.jsonl"), "utf8")).toBe("saved conversation");
		expect(existsSync(current)).toBe(false);
	});

	it("never overwrites a profile created by another process during the move", () => {
		vi.mocked(renameSync).mockImplementationOnce(() => {
			mkdirSync(current);
			writeFileSync(join(current, "history.jsonl"), "new conversation");
			throw Object.assign(new Error("exists"), { code: "ENOTEMPTY" });
		});
		expect(getAgent567HomePath()).toBe(current);
		expect(readFileSync(join(current, "history.jsonl"), "utf8")).toBe("new conversation");
		expect(readFileSync(join(legacy, "history.jsonl"), "utf8")).toBe("saved conversation");
	});
});
