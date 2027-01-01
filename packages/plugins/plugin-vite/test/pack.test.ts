import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { createVettaPluginPackage, VETTA_NPM_PLUGIN_ARCHIVE_PATH } from "../src/pack.js";

const temporaryDirectories: string[] = [];

interface FederationFixtureOptions {
	id: string;
	version: string;
	permissions?: string[];
	remoteEntryCode?: string;
}

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

async function createFederationFixture(options: FederationFixtureOptions): Promise<string> {
	const rootDir = await mkdtemp(join(fileURLToPath(new URL(".", import.meta.url)), "tmp-pack-"));
	temporaryDirectories.push(rootDir);
	await mkdir(join(rootDir, "dist", "assets"), { recursive: true });
	await writeFile(
		join(rootDir, "plugin.json"),
		JSON.stringify({
			id: options.id,
			name: options.id,
			version: options.version,
			pluginApiVersion: "^2.0.0",
			entry: "dist/mf-manifest.json",
			moduleFederation: { remoteName: options.id.replaceAll("-", "_"), expose: "./plugin" },
			permissions: options.permissions ?? [],
		}),
	);
	await writeFile(
		join(rootDir, "dist", "mf-manifest.json"),
		JSON.stringify({ metaData: { remoteEntry: { name: "remoteEntry.js" } } }),
	);
	await writeFile(
		join(rootDir, "dist", "remoteEntry.js"),
		options.remoteEntryCode ?? "export function activate() {}\n",
	);
	return rootDir;
}

async function createNpmFixture(archive: string): Promise<string> {
	const rootDir = await createFederationFixture({ id: "npm-pack-test", version: "0.2.0" });
	await writeFile(
		join(rootDir, "package.json"),
		JSON.stringify({
			name: "@example/vetta-plugin-npm-pack-test",
			version: "0.2.0",
			files: [archive],
			vetta: { schemaVersion: 1, type: "desktop-plugin", pluginId: "npm-pack-test", archive },
		}),
	);
	return rootDir;
}

describe("createVettaPluginPackage", () => {
	it("ships root README translations without including private notes or directories", async () => {
		const rootDir = await createFederationFixture({ id: "readme-test", version: "0.1.0" });
		await writeFile(join(rootDir, "README.md"), "Hello");
		await writeFile(join(rootDir, "README.zh-CN.md"), "使用说明");
		await writeFile(join(rootDir, "README.private.md"), "Private");
		await mkdir(join(rootDir, "README.en.md"));
		const result = await createVettaPluginPackage({ rootDir });
		const archive = unzipSync(await readFile(result.outputPath));
		expect(new TextDecoder().decode(archive["README.md"])).toBe("Hello");
		expect(new TextDecoder().decode(archive["README.zh-CN.md"])).toBe("使用说明");
		expect(archive).not.toHaveProperty(["README.private.md"]);
		expect(archive).not.toHaveProperty(["README.en.md"]);
	});

	it("ships a generated agent CLI which executes from the extracted installation", async () => {
		const rootDir = await createFederationFixture({ id: "cli-companion-test", version: "0.1.0" });
		await mkdir(join(rootDir, "agent", "cli"), { recursive: true });
		await writeFile(
			join(rootDir, "agent", "cli", "cli.cjs"),
			"console.log(JSON.stringify({ok: true, command: process.argv[2]}));\n",
		);
		const result = await createVettaPluginPackage({ rootDir });
		const entries = unzipSync(new Uint8Array(await readFile(result.outputPath)));
		expect(entries["agent/cli/cli.cjs"]).toBeDefined();
		const installed = join(rootDir, "installed-cli.cjs");
		await writeFile(installed, entries["agent/cli/cli.cjs"]);
		const output = execFileSync(process.execPath, [installed, "help"], { encoding: "utf8" });
		expect(JSON.parse(output)).toEqual({ ok: true, command: "help" });
	});

	it("packages the federation manifest and remote entry", async () => {
		const rootDir = await createFederationFixture({ id: "pack-test", version: "0.1.0" });
		await mkdir(join(rootDir, "locales"), { recursive: true });
		await writeFile(join(rootDir, "locales", "en.json"), JSON.stringify({ title: "Test" }));

		const result = await createVettaPluginPackage({ rootDir });

		expect(result.files.map((file) => file.archivePath)).toEqual([
			"dist/mf-manifest.json",
			"dist/remoteEntry.js",
			"locales/en.json",
			"plugin.json",
		]);
		expect(result.outputPath).toBe(join(rootDir, "release", "pack-test-0.1.0.567plugin"));
	});

	it("packages ability details and presentation files", async () => {
		const rootDir = await createFederationFixture({ id: "ability-detail-test", version: "0.1.0" });
		await mkdir(join(rootDir, "presentation"), { recursive: true });
		await writeFile(join(rootDir, "presentation", "README.md"), "# Ability detail\n");
		await writeFile(
			join(rootDir, "ability.json"),
			JSON.stringify({
				schemaVersion: 1,
				type: "plugin",
				slug: "ability-detail-test",
				version: "0.1.0",
				detail: { blocks: [{ type: "markdown", path: "presentation/README.md" }] },
			}),
		);

		const result = await createVettaPluginPackage({ rootDir });

		expect(result.files.map((file) => file.archivePath)).toEqual([
			"ability.json",
			"dist/mf-manifest.json",
			"dist/remoteEntry.js",
			"plugin.json",
			"presentation/README.md",
		]);
	});

	it("exposes the new stable path through the existing pack API", () => {
		expect(VETTA_NPM_PLUGIN_ARCHIVE_PATH).toBe("release/567-plugin.567plugin");
	});

	it.each(["567-plugin.567plugin", "vetta-plugin.vettapkg"])("writes the declared npm archive %s", async (name) => {
		const rootDir = await createNpmFixture(`release/${name}`);
		const result = await createVettaPluginPackage({ rootDir, npmArchive: true });

		expect(result.npmOutputPath).toBe(join(rootDir, "release", name));
		expect((await readdir(join(rootDir, "release"))).sort()).toEqual([name, "npm-pack-test-0.2.0.567plugin"].sort());
		const archive = await readFile(join(rootDir, "release", name));
		expect(archive).toEqual(await readFile(result.outputPath));
		const entries = unzipSync(archive);
		expect(JSON.parse(Buffer.from(entries["plugin.json"]).toString())).toMatchObject({
			id: "npm-pack-test",
			version: "0.2.0",
		});
		expect(entries["dist/mf-manifest.json"]).toBeDefined();
		expect(entries["dist/remoteEntry.js"]).toBeDefined();
	});

	it.each(["release/custom.567plugin", "other/vetta-plugin.vettapkg", "release/../release/567-plugin.567plugin"])(
		"rejects nonstandard npm output paths before writing files: %s",
		async (archive) => {
			const rootDir = await createNpmFixture(archive);
			await expect(createVettaPluginPackage({ rootDir, npmArchive: true })).rejects.toThrow("npm");
			await expect(readdir(join(rootDir, "release"))).rejects.toMatchObject({ code: "ENOENT" });
		},
	);

	it("keeps the npm archive opt-in", async () => {
		const rootDir = await createNpmFixture("release/567-plugin.567plugin");
		const result = await createVettaPluginPackage({ rootDir });
		expect(result.npmOutputPath).toBeUndefined();
		expect(await readdir(join(rootDir, "release"))).toEqual(["npm-pack-test-0.2.0.567plugin"]);
	});

	it("rejects npm package identity drift", async () => {
		const rootDir = await createFederationFixture({ id: "identity-test", version: "1.0.0" });
		await writeFile(
			join(rootDir, "package.json"),
			JSON.stringify({
				name: "@example/identity-test",
				version: "1.0.1",
				vetta: {
					schemaVersion: 1,
					type: "desktop-plugin",
					pluginId: "identity-test",
					archive: "release/567-plugin.567plugin",
				},
			}),
		);

		await expect(createVettaPluginPackage({ rootDir, npmArchive: true })).rejects.toThrow(
			"must match plugin version",
		);
	});

	it("rejects a runtime capability whose permission is missing before writing an archive", async () => {
		const rootDir = await createFederationFixture({
			id: "permission-test",
			version: "1.0.0",
			permissions: ["agent.systemPrompt.write"],
			remoteEntryCode:
				'export function activate(ctx) { ctx.agent.registerSystemPromptProvider({ handler: () => [{ type: "setToolEnabled", toolName: "write", enabled: false }] }); }\n',
		});

		await expect(createVettaPluginPackage({ rootDir })).rejects.toThrow('requires "agent.tools.control"');
		await expect(readFile(join(rootDir, "release", "permission-test-1.0.0.567plugin"))).rejects.toThrow();
	});
});
