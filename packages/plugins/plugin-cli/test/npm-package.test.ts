import { createHash } from "node:crypto";
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { c as createTar } from "tar";
import { type NpmPackRunner, resolveNpmPluginArchive } from "../src/npm-package.js";

const temporaryDirectories: string[] = [];
const archiveNames = ["567-plugin.567plugin", "vetta-plugin.vettapkg", "vetta-plugin.zip", "demo-1.2.0.vettapkg"];

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function createPackageTarball(archive: string, extraEntries: string[] = []): Promise<NpmPackRunner> {
	const fixtureRoot = await mkdtemp(join(tmpdir(), "567-agent-plugin-cli-fixture-"));
	temporaryDirectories.push(fixtureRoot);
	await mkdir(join(fixtureRoot, "package", "release"), { recursive: true });
	await writeFile(
		join(fixtureRoot, "package", "package.json"),
		JSON.stringify({
			name: "@example/demo",
			version: "1.2.0",
			vetta: {
				schemaVersion: 1,
				type: "desktop-plugin",
				pluginId: "demo",
				archive,
			},
		}),
	);
	for (const name of archiveNames) {
		await writeFile(join(fixtureRoot, "package", "release", name), `fixture:${name}`);
	}
	if (extraEntries.includes("package/release/link.567plugin")) {
		const release = join(fixtureRoot, "package", "release");
		await link(join(release, "567-plugin.567plugin"), join(release, "link.567plugin"));
	}
	const tarball = join(fixtureRoot, "package.tgz");
	const entries = ["package/package.json", ...archiveNames.map((name) => `package/release/${name}`), ...extraEntries];
	await createTar({ cwd: fixtureRoot, file: tarball, gzip: true, jobs: 1 }, entries);
	return async (_spec, destination) => {
		await copyFile(tarball, join(destination, "example-demo-1.2.0.tgz"));
		return { filename: "example-demo-1.2.0.tgz", integrity: "sha512-fixture" };
	};
}

describe("resolveNpmPluginArchive", () => {
	it.each(archiveNames)(
		"extracts and hashes only the declared archive %s",
		async (name) => {
			const pack = await createPackageTarball(`release/${name}`);
			const result = await resolveNpmPluginArchive("@example/demo@1.2.0", pack);
			try {
				expect(result.packageManifest.vetta.pluginId).toBe("demo");
				expect(await readdir(dirname(result.archivePath))).toEqual([name]);
				expect(await readFile(result.archivePath, "utf8")).toBe(`fixture:${name}`);
				expect(result.expectedSha256).toBe(createHash("sha256").update(`fixture:${name}`).digest("hex"));
				expect(result.integrity).toBe("sha512-fixture");
			} finally {
				await result.cleanup();
			}
		},
	);

	it("fails when the declared archive is missing even if other supported files are present", async () => {
		const pack = await createPackageTarball("release/missing.567plugin");
		await expect(resolveNpmPluginArchive("@example/demo", pack)).rejects.toThrow("entry is missing");
	});

	it("rejects a traversal declaration before extracting a matching file", async () => {
		const pack = await createPackageTarball("other/../release/567-plugin.567plugin");
		await expect(resolveNpmPluginArchive("@example/demo", pack)).rejects.toThrow("npm archive");
	});

	it.each([
		["release/567-plugin.567plugin", "entry is duplicated"],
		["release/link.567plugin", "must be a regular file"],
	])("rejects invalid entries for %s and cleans up the temporary directory", async (archive, error) => {
		const pack = vi.fn(await createPackageTarball(archive, [`package/${archive}`]));
		await expect(resolveNpmPluginArchive("@example/demo", pack)).rejects.toThrow(error);
		const destination = pack.mock.calls[0][1];
		expect(basename(destination)).toMatch(/^567-agent-plugin-add-/);
		await expect(readdir(destination)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("rejects non-registry package specs before invoking npm", async () => {
		const pack = vi.fn();
		await expect(resolveNpmPluginArchive("git+https://example.com/demo.git", pack)).rejects.toThrow(
			"npm registry package",
		);
		expect(pack).not.toHaveBeenCalled();
	});
});
