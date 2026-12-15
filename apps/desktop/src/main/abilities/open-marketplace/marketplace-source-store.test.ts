import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketplaceSource } from "../../../preload/api-types/abilities";
import { MarketplaceSourceStore } from "./marketplace-source-store";
import {
	OFFICIAL_MARKETPLACE_NAME,
	OFFICIAL_MARKETPLACE_REF,
	OFFICIAL_MARKETPLACE_REPOSITORY,
} from "./official-marketplace-source";

const temporaryRoots: string[] = [];
const originalRepository = process.env.AGENT567_OPEN_MARKETPLACE_REPOSITORY;
const originalRef = process.env.AGENT567_OPEN_MARKETPLACE_REF;
const originalArchiveUrl = process.env.AGENT567_OPEN_MARKETPLACE_ARCHIVE_URL;
const originalCloudEnabled = process.env.AGENT567_CLOUD_ENABLED;

beforeEach(() => {
	vi.stubEnv("AGENT567_BUILD_ENV", "development");
});

function restoreEnvironment(name: string, value: string | undefined): void {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

async function temporaryFile(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "567-marketplace-sources-test-"));
	temporaryRoots.push(root);
	return join(root, "sources.json");
}

function builtinSource(): MarketplaceSource {
	return {
		id: "official",
		name: "Official",
		type: "github",
		repository: "https://github.com/example/official",
		archiveUrl: "https://github.com/example/official/archive/refs/heads/main.zip",
		ref: "main",
		enabled: true,
		builtin: true,
		autoUpdate: true,
		priority: 100,
		createdAt: "2026-07-28T00:00:00.000Z",
		updatedAt: "2026-07-28T00:00:00.000Z",
	};
}

afterEach(async () => {
	await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
	vi.unstubAllEnvs();
	restoreEnvironment("AGENT567_OPEN_MARKETPLACE_REPOSITORY", originalRepository);
	restoreEnvironment("AGENT567_OPEN_MARKETPLACE_REF", originalRef);
	restoreEnvironment("AGENT567_OPEN_MARKETPLACE_ARCHIVE_URL", originalArchiveUrl);
	restoreEnvironment("AGENT567_CLOUD_ENABLED", originalCloudEnabled);
});

describe("MarketplaceSourceStore", () => {
	it("migrates a matching built-in once and preserves its switches and timestamp", async () => {
		const filePath = await temporaryFile();
		vi.stubEnv("AGENT567_OPEN_MARKETPLACE_REPOSITORY", undefined);
		const legacy = {
			...builtinSource(),
			id: "vetta-official",
			repository: OFFICIAL_MARKETPLACE_REPOSITORY,
			autoUpdate: false,
		};
		await writeFile(filePath, JSON.stringify({ version: 1, sources: [legacy] }));
		const store = new MarketplaceSourceStore({ filePath });
		expect(store.list()[0]).toMatchObject({
			id: "567-official",
			name: "567 Agent 官方能力市场",
			autoUpdate: false,
			createdAt: legacy.createdAt,
		});
		const persisted = await readFile(filePath, "utf8");
		expect(JSON.parse(persisted).sources.map((item: MarketplaceSource) => item.id)).toEqual([
			"567-official",
			"567-agent-presets",
		]);
		expect(new MarketplaceSourceStore({ filePath }).list()).toEqual(store.list());
		expect(await readFile(filePath, "utf8")).toBe(persisted);
	});

	it("keeps both identities when a user already owns the destination ID", async () => {
		const filePath = await temporaryFile();
		vi.stubEnv("AGENT567_OPEN_MARKETPLACE_REPOSITORY", undefined);
		const legacy = { ...builtinSource(), id: "vetta-official", repository: OFFICIAL_MARKETPLACE_REPOSITORY };
		const custom = { ...builtinSource(), id: "567-official", builtin: false };
		await writeFile(filePath, JSON.stringify({ version: 1, sources: [legacy, custom] }));
		const store = new MarketplaceSourceStore({ filePath });
		expect(store.list()).toEqual(expect.arrayContaining([legacy, custom]));
	});

	it("does not replace unreadable source records with a fresh catalog", async () => {
		const filePath = await temporaryFile();
		const raw = JSON.stringify({ version: 1, sources: [builtinSource(), { id: "custom" }] });
		await writeFile(filePath, raw);
		expect(() => new MarketplaceSourceStore({ filePath }).list()).toThrow();
		expect(await readFile(filePath, "utf8")).toBe(raw);
	});

	it("creates a GitHub source in cloud builds without an extra flag", async () => {
		process.env.AGENT567_CLOUD_ENABLED = "true";
		process.env.AGENT567_OPEN_MARKETPLACE_REPOSITORY = "https://github.com/example/environment-market";
		delete process.env.AGENT567_OPEN_MARKETPLACE_REF;
		delete process.env.AGENT567_OPEN_MARKETPLACE_ARCHIVE_URL;

		expect(new MarketplaceSourceStore({ filePath: await temporaryFile() }).list()).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ repository: "https://github.com/example/environment-market" }),
			]),
		);
	});

	it("derives the GitHub archive URL in cloud development", async () => {
		process.env.AGENT567_CLOUD_ENABLED = "true";
		process.env.AGENT567_OPEN_MARKETPLACE_REPOSITORY = "https://github.com/example/environment-market";
		process.env.AGENT567_OPEN_MARKETPLACE_REF = "main";
		delete process.env.AGENT567_OPEN_MARKETPLACE_ARCHIVE_URL;

		expect(new MarketplaceSourceStore({ filePath: await temporaryFile() }).list()).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: "567-official",
					repository: "https://github.com/example/environment-market",
					archiveUrl: "https://github.com/example/environment-market/archive/refs/heads/main.zip",
				}),
			]),
		);
	});

	it.each(["production", "test", "opensource"])("keeps GitHub sources independent in %s mode", async (mode) => {
		vi.stubEnv("AGENT567_BUILD_ENV", mode);
		process.env.AGENT567_CLOUD_ENABLED = "true";
		process.env.AGENT567_OPEN_MARKETPLACE_REPOSITORY = "example/environment-market";

		expect(new MarketplaceSourceStore({ filePath: await temporaryFile() }).list()).toHaveLength(2);
	});

	it("upgrades an empty cloud catalog and preserves user switches across editions", async () => {
		process.env.AGENT567_CLOUD_ENABLED = "true";
		process.env.AGENT567_OPEN_MARKETPLACE_REPOSITORY = "example/environment-market";
		delete process.env.AGENT567_OPEN_MARKETPLACE_ARCHIVE_URL;
		const filePath = await temporaryFile();
		await writeFile(filePath, JSON.stringify({ version: 1, sources: [] }));

		const enabled = new MarketplaceSourceStore({ filePath });
		expect(enabled.list()).toHaveLength(2);
		enabled.update("567-official", { autoUpdate: false });
		process.env.AGENT567_CLOUD_ENABLED = "false";
		expect(new MarketplaceSourceStore({ filePath }).list()).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: "567-official", enabled: true, autoUpdate: false })]),
		);
	});

	it.each(["true", "false"])(
		"registers the 567 Agent official distribution without configuration with cloud=%s",
		async (cloud) => {
			vi.stubEnv("AGENT567_CLOUD_ENABLED", cloud);
			for (const repository of [undefined, "", "   "]) {
				vi.stubEnv("AGENT567_OPEN_MARKETPLACE_REPOSITORY", repository);
				expect(new MarketplaceSourceStore({ filePath: await temporaryFile() }).list()).toEqual(
					expect.arrayContaining([
						expect.objectContaining({
							id: "567-official",
							name: OFFICIAL_MARKETPLACE_NAME,
							repository: OFFICIAL_MARKETPLACE_REPOSITORY,
							ref: OFFICIAL_MARKETPLACE_REF,
							archiveUrl: `${OFFICIAL_MARKETPLACE_REPOSITORY}/archive/refs/heads/${OFFICIAL_MARKETPLACE_REF}.zip`,
							builtin: true,
							enabled: true,
						}),
					]),
				);
			}
		},
	);

	it("keeps main as the fallback for a custom distribution repository", async () => {
		vi.stubEnv("AGENT567_OPEN_MARKETPLACE_REPOSITORY", "example/community-market");
		vi.stubEnv("AGENT567_OPEN_MARKETPLACE_REF", undefined);
		expect(new MarketplaceSourceStore({ filePath: await temporaryFile() }).list()).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					repository: "https://github.com/example/community-market",
					ref: "main",
					archiveUrl: "https://github.com/example/community-market/archive/refs/heads/main.zip",
				}),
			]),
		);
	});

	it("keeps persisted sources when a later distribution registers the official default", async () => {
		vi.stubEnv("AGENT567_OPEN_MARKETPLACE_REPOSITORY", undefined);
		vi.stubEnv("AGENT567_CLOUD_ENABLED", "true");
		const filePath = await temporaryFile();
		const previous = new MarketplaceSourceStore({ filePath, defaultSources: [builtinSource()] });
		previous.update("official", { autoUpdate: false });
		const custom = previous.add({ repository: "example/community", ref: "stable" });
		const sources = new MarketplaceSourceStore({ filePath }).list();
		expect(sources).toHaveLength(4);
		expect(sources[0]).toMatchObject({ id: "official", enabled: true, autoUpdate: false });
		expect(sources.find((source) => source.id === "567-official")).toMatchObject({
			repository: OFFICIAL_MARKETPLACE_REPOSITORY,
			builtin: true,
			enabled: true,
		});
		expect(sources.find((source) => source.id === custom.id)).toEqual(custom);
	});

	it("creates the built-in source entirely from environment configuration", async () => {
		delete process.env.AGENT567_CLOUD_ENABLED;
		process.env.AGENT567_OPEN_MARKETPLACE_REPOSITORY = "https://github.com/example/environment-market";
		process.env.AGENT567_OPEN_MARKETPLACE_REF = "testing/v2";
		delete process.env.AGENT567_OPEN_MARKETPLACE_ARCHIVE_URL;
		const store = new MarketplaceSourceStore({ filePath: await temporaryFile() });

		expect(store.list()).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: "567-official",
					repository: "https://github.com/example/environment-market",
					ref: "testing/v2",
					archiveUrl: "https://github.com/example/environment-market/archive/refs/heads/testing/v2.zip",
				}),
			]),
		);
	});

	it("persists the built-in source on first read", async () => {
		const filePath = await temporaryFile();
		const store = new MarketplaceSourceStore({ filePath, defaultSources: [builtinSource()] });

		expect(store.list()).toEqual([builtinSource()]);
		expect(JSON.parse(await readFile(filePath, "utf-8"))).toMatchObject({
			version: 1,
			sources: [{ id: "official" }],
		});
	});

	it("keeps a manually added default repository, then restores the built-in once the alias is removed", async () => {
		const filePath = await temporaryFile();
		const legacy = new MarketplaceSourceStore({ filePath, defaultSources: [] });
		const custom = legacy.add({ repository: "EXAMPLE/official", name: "My source", ref: "stable" });
		const disabled = legacy.update(custom.id, { enabled: false, autoUpdate: false });
		const upgraded = new MarketplaceSourceStore({ filePath, defaultSources: [builtinSource()] });
		expect(upgraded.list()).toEqual([disabled]);
		upgraded.remove(custom.id);
		expect(new MarketplaceSourceStore({ filePath, defaultSources: [builtinSource()] }).list()).toEqual([
			builtinSource(),
		]);
	});

	it("restores a built-in source missing from an existing catalog", async () => {
		const filePath = await temporaryFile();
		await writeFile(filePath, JSON.stringify({ version: 1, sources: [] }));

		const store = new MarketplaceSourceStore({ filePath, defaultSources: [builtinSource()] });
		expect(store.list()).toEqual([builtinSource()]);
		expect(JSON.parse(await readFile(filePath, "utf-8"))).toMatchObject({ sources: [{ id: "official" }] });
	});

	it("does not retarget a built-in to a repository already registered by the user", async () => {
		const filePath = await temporaryFile();
		const first = new MarketplaceSourceStore({ filePath, defaultSources: [builtinSource()] });
		const custom = first.add({ repository: "example/new-default" });
		const updatedDefault = { ...builtinSource(), repository: custom.repository, archiveUrl: custom.archiveUrl };
		const sources = new MarketplaceSourceStore({ filePath, defaultSources: [updatedDefault] }).list();
		expect(sources).toHaveLength(2);
		expect(sources.find((item) => item.id === custom.id)).toEqual(custom);
		expect(sources.find((item) => item.id === "official")).toMatchObject({ repository: builtinSource().repository });
	});

	it("normalizes, updates and removes a custom GitHub source", async () => {
		const filePath = await temporaryFile();
		let tick = 0;
		const store = new MarketplaceSourceStore({
			filePath,
			defaultSources: [builtinSource()],
			now: () => new Date(`2026-07-28T00:00:0${tick++}.000Z`),
		});

		const added = store.add({ repository: "Example/community.git", name: "Community", ref: "stable" });
		expect(added).toMatchObject({
			id: "github-example-community",
			repository: "https://github.com/Example/community",
			archiveUrl: "https://github.com/Example/community/archive/refs/heads/stable.zip",
		});

		const updated = store.update(added.id, { ref: "release/v2", enabled: false, autoUpdate: false });
		expect(updated).toMatchObject({
			ref: "release/v2",
			enabled: false,
			autoUpdate: false,
			archiveUrl: "https://github.com/Example/community/archive/refs/heads/release/v2.zip",
		});

		store.remove(added.id);
		expect(store.list().map((source) => source.id)).toEqual(["official"]);
	});

	it("applies built-in configuration updates while preserving user switches", async () => {
		const filePath = await temporaryFile();
		const first = new MarketplaceSourceStore({ filePath, defaultSources: [builtinSource()] });
		first.list();
		first.update("official", { autoUpdate: false });
		const updatedDefault: MarketplaceSource = {
			...builtinSource(),
			name: "Official v2",
			repository: "https://github.com/example/official-v2",
			archiveUrl: "https://github.com/example/official-v2/archive/refs/heads/stable.zip",
			ref: "stable",
		};

		const second = new MarketplaceSourceStore({ filePath, defaultSources: [updatedDefault] });

		expect(second.list()[0]).toMatchObject({
			name: "Official v2",
			repository: updatedDefault.repository,
			archiveUrl: updatedDefault.archiveUrl,
			ref: "stable",
			enabled: true,
			autoUpdate: false,
		});
	});

	it("rejects duplicates, invalid refs and removal of built-in sources", async () => {
		const store = new MarketplaceSourceStore({
			filePath: await temporaryFile(),
			defaultSources: [builtinSource()],
		});
		store.add({ repository: "example/community" });

		expect(() => store.add({ repository: "https://github.com/example/community" })).toThrow("already exists");
		expect(() => store.add({ repository: "example/another", ref: "../main" })).toThrow("ref is invalid");
		expect(() => store.update("official", { ref: "next" })).toThrow("configuration cannot be changed");
		expect(() => store.update("official", { enabled: false })).toThrow("cannot be disabled");
		expect(() => store.remove("official")).toThrow("cannot be removed");
		expect(store.list().find((source) => source.id === "official")).toMatchObject({ enabled: true });
	});

	it("re-enables a built-in source disabled in a hand-edited file", async () => {
		const filePath = await temporaryFile();
		await writeFile(
			filePath,
			JSON.stringify({
				version: 1,
				sources: [{ ...builtinSource(), enabled: false }],
			}),
		);

		const store = new MarketplaceSourceStore({ filePath, defaultSources: [builtinSource()] });
		expect(store.list()).toMatchObject([{ id: "official", enabled: true }]);
		store.update("official", { autoUpdate: false });
		expect(JSON.parse(await readFile(filePath, "utf-8"))).toMatchObject({ sources: [{ enabled: true }] });
	});
});
