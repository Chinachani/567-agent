import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { OFFICIAL_MARKETPLACE_REPOSITORY } from "./official-marketplace-source";

it("upgrades matching installed catalog IDs and preserves third-party entries and MCP runtime names", async () => {
	const root = await mkdtemp(join(tmpdir(), "567-marketplace-ledger-"));
	vi.doMock("@567agent/action-rpc", () => ({ getAgent567HomePath: () => root }));
	vi.stubEnv("AGENT567_OPEN_MARKETPLACE_REPOSITORY", undefined);
	try {
		const { MarketplaceSourceStore } = await import("./marketplace-source-store");
		const { readAbilityLedger } = await import("../ability-ledger");
		const sources = new MarketplaceSourceStore().list();
		sources[0].id = "vetta-official";
		await writeFile(join(root, "open-marketplaces", "sources.json"), JSON.stringify({ version: 1, sources }));
		await mkdir(join(root, "agent"));
		await writeFile(join(root, "agent", "mcp.json"), JSON.stringify({ mcpServers: { runtime: {}, other: {} } }));
		const entry = (repository: string, runtimeName: string) => ({
			version: "1",
			installedAt: "today",
			runtimeName,
			catalogId: `github:vetta-official:mcp:${runtimeName}`,
			origin: {
				kind: "github-marketplace",
				repository,
				sourceId: "vetta-official",
				marketplace: "example",
				marketplaceVersion: "1",
			},
		});
		const other = entry("https://github.com/other/repo", "other");
		const file = join(root, "abilities.json");
		await writeFile(
			file,
			JSON.stringify({
				schemaVersion: 2,
				entries: { "mcp:runtime": entry(OFFICIAL_MARKETPLACE_REPOSITORY, "runtime"), "mcp:other": other },
			}),
		);
		const ledger = readAbilityLedger();
		expect(ledger["mcp:runtime"]).toMatchObject({
			runtimeName: "runtime",
			catalogId: "github:567-official:mcp:runtime",
			origin: { sourceId: "567-official" },
		});
		expect(ledger["mcp:other"]).toEqual(other);
		expect(JSON.parse(await readFile(file, "utf8")).entries).toEqual(ledger);
	} finally {
		vi.doUnmock("@567agent/action-rpc");
		vi.unstubAllEnvs();
		await rm(root, { recursive: true, force: true });
	}
});
