import { afterEach, describe, expect, it, vi } from "vitest";

describe("MCP file migration coordinator", () => {
	afterEach(() => {
		vi.doUnmock("@567agent/toolkit/file-migrations");
		vi.resetModules();
		vi.restoreAllMocks();
	});

	it("allows a retry after a failed migration", async () => {
		const runFileMigrations = vi
			.fn()
			.mockRejectedValueOnce(new Error("temporary migration failure"))
			.mockResolvedValueOnce({ applied: [], currentVersion: 1, skipped: [] });
		vi.doMock("@567agent/toolkit/file-migrations", () => ({ runFileMigrations }));

		const { ensureMcpFileMigrations } = await import("./index.js");
		await expect(ensureMcpFileMigrations()).rejects.toThrow("temporary migration failure");
		await expect(ensureMcpFileMigrations()).resolves.toBeUndefined();
		expect(runFileMigrations).toHaveBeenCalledTimes(2);
	});
});
