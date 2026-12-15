import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { migrateWebviewPartitions } from "./webview-partitions.js";

it("moves an old browser profile once and keeps colliding simulator profiles separate", async () => {
	const root = await mkdtemp(join(tmpdir(), "agent567-partitions-"));
	const profiles = join(root, "Partitions");
	try {
		for (const name of ["vetta-browser", "vetta-ios-simulator", "agent567-ios-simulator"]) {
			await mkdir(join(profiles, name), { recursive: true });
			await writeFile(join(profiles, name, "Cookies"), name);
		}
		const warn = vi.fn();
		await migrateWebviewPartitions(root, warn);
		await migrateWebviewPartitions(root, warn);
		const cookies = (name: string) => readFile(join(profiles, name, "Cookies"), "utf8");
		expect(await cookies("agent567-browser")).toBe("vetta-browser");
		await expect(cookies("vetta-browser")).rejects.toMatchObject({ code: "ENOENT" });
		expect(await cookies("agent567-ios-simulator")).toBe("agent567-ios-simulator");
		expect(await cookies("vetta-ios-simulator")).toBe("vetta-ios-simulator");
		expect(warn).not.toHaveBeenCalled();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
