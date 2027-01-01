import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AdmZip from "adm-zip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseGitHubAddress } from "./github-address.js";
import { GitHubClient } from "./github-client.js";
import { GitHubInstallService } from "./github-install-service.js";

const state = vi.hoisted(() => ({ root: "" }));
const originalResourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");
let catalog: typeof import("../../plugins/plugin-catalog.js");
function installedAddon() {
	return catalog.listPlugins().find(({ id }) => id === "addon");
}
vi.mock("@567agent/action-rpc", () => ({ getAgent567HomePath: () => state.root }));
vi.mock("../../builtin-skills.js", () => ({ readBuiltinSkillsManifest: () => ({ "create-skill": {} }) }));
vi.mock("electron", () => ({ app: { isPackaged: true }, webContents: { getAllWebContents: () => [] } }));
vi.mock("../../credentials/desktop-credential-vault.js", () => ({ getDesktopCredentialVault: () => ({}) }));
vi.mock("../../logger.js", () => ({
	getAppLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../../skills/skill-service.js", async () => {
	const storage = await import("../../skills/skill-manifest-storage.js");
	const path = () => join(state.root, "skills-manifest.json");
	return {
		getSkillBaseDir: () => join(state.root, "skills"),
		readSkillsManifest: () => storage.readInstalledSkillsManifest(path()),
		writeSkillsManifest: (manifest: Parameters<typeof storage.writeInstalledSkillsManifest>[1]) =>
			storage.writeInstalledSkillsManifest(path(), manifest),
		assertSkillNameNotRetired: (slug: string) => storage.assertNoRetiredSceneConflict(path(), slug),
		recordSkillResourceEvent: vi.fn(),
	};
});

const plugin = (id: string, version = "1.0.0") =>
	JSON.stringify({
		id,
		version,
		name: id,
		pluginApiVersion: "^2.5.0",
		entry: "dist/index.js",
		moduleFederation: { remoteName: "demo_plugin", expose: "./plugin" },
		permissions: version === "1.0.0" ? ["storage.read"] : ["storage.read", "storage.write"],
	});
const skill = (name: string) => `---\nname: ${name}\ndescription: Demo\n---\n`;
function zip(files: Record<string, string>) {
	const archive = new AdmZip();
	for (const [name, content] of Object.entries(files)) archive.addFile(name, Buffer.from(content));
	archive.addZipComment("a".repeat(40));
	return archive.toBuffer();
}
const files = {
	"demo-main/addon/plugin.json": plugin("addon"),
	"demo-main/addon/dist/index.js": "throw Error()",
	"demo-main/addon/skills/test/SKILL.md": skill("nested"),
	"demo-main/src/plugin.json": plugin("build-me"),
	"demo-main/docs/SKILL.md": skill("docs"),
	"demo-main/docs/notes": "v1",
	"demo-main/invalid/SKILL.md": skill("../invalid"),
	"demo-main/example/plugin.json": "{}",
};
let archive: Buffer;
let release: Buffer | undefined;
let id: number;
let service: GitHubInstallService;
const download = vi.fn(async (input: string | URL | Request, options?: RequestInit) => {
	expect(options).toMatchObject({
		redirect: "manual",
		credentials: "omit",
		headers: { "User-Agent": "567-Agent-Desktop" },
	});
	const url = String(input);
	if (url.endsWith("/org/demo")) return Response.json({ id, full_name: "org/demo" });
	if (url.includes("/zip/")) return new Response(new Uint8Array(archive));
	if (url.includes("/releases/download/") && release) return new Response(new Uint8Array(release));
	const latest = {
		tag_name: "v2",
		draft: false,
		prerelease: false,
		assets: release
			? [
					{
						name: "addon.567plugin",
						size: release.length,
						digest: `sha256:${createHash("sha256").update(release).digest("hex")}`,
					},
				]
			: [],
	};
	return Response.json(url.endsWith("/tags/v2") || url.endsWith("/releases/latest") ? latest : [latest]);
});
beforeEach(async () => {
	vi.resetModules();
	state.root = await mkdtemp(join(tmpdir(), "567-github-"));
	await mkdir(join(state.root, "system-plugins"));
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: state.root });
	catalog = await import("../../plugins/plugin-catalog.js");
	id = 22;
	archive = zip(files);
	release = undefined;
	const { gitHubInstallHost } = await import("./github-install-production.js");
	service = new GitHubInstallService(gitHubInstallHost, new GitHubClient(download as unknown as typeof fetch));
});
afterEach(async () => {
	service?.discard();
	vi.restoreAllMocks();
	vi.clearAllMocks();
	if (originalResourcesPath) Object.defineProperty(process, "resourcesPath", originalResourcesPath);
	else Reflect.deleteProperty(process, "resourcesPath");
	await rm(state.root, { recursive: true, force: true });
});

it("inspects without execution, installs only the selected skill, and detects changes without a version", async () => {
	const { readAbilityLedger } = await import("../ability-ledger.js");
	const first = await service.inspect("one", "https://github.com/org/demo.git");
	expect(first.candidates.map((c) => [c.key, c.status])).toEqual([
		["plugin:addon", "available"],
		["plugin:build-me", "source"],
		["skill:docs", "available"],
	]);
	expect(readAbilityLedger()).toEqual({});
	await expect(service.install("one", "plugin:build-me")).rejects.toThrow("expired");
	await service.install("one", "skill:docs");
	const path = join(state.root, "skills/docs/notes");
	expect(await readFile(path, "utf8")).toBe("v1");
	expect(readAbilityLedger()["skill:docs"]).toMatchObject({
		catalogId: "repository:22:skill:docs",
		origin: { kind: "github-repository", repositoryId: 22, directory: "docs", commit: "a".repeat(40) },
	});
	expect(catalog.listPlugins().length).toBe(0);
	expect((await service.inspect("two", "org/demo")).candidates.at(-1)?.status).toBe("installed");
	archive = zip({ ...files, "demo-main/docs/notes": "v2" });
	expect((await service.inspect("three", "org/demo")).candidates.at(-1)?.status).toBe("update");
	await service.install("three", "skill:docs");
	expect(await readFile(path, "utf8")).toBe("v2");
	id = 23;
	expect((await service.inspect("four", "org/demo")).candidates.at(-1)?.status).toBe("conflict");
});
it("rejects a discarded skill preview while staging, without writing a manifest or ledger", async () => {
	const { readAbilityLedger } = await import("../ability-ledger.js");
	await service.inspect("expires", "org/demo");
	const pending = service.install("expires", "skill:docs");
	service.discard("expires");
	await expect(pending).rejects.toThrow("expired");
	expect(existsSync(join(state.root, "skills/docs"))).toBe(false);
	expect(existsSync(join(state.root, "skills-manifest.json"))).toBe(false);
	expect(readAbilityLedger()).toEqual({});
});

it("checks the deadline before replacing a skill even if the expiry timer has not run", async () => {
	await service.inspect("deadline", "org/demo");
	const pending = service.install("deadline", "skill:docs");
	const now = performance.now();
	vi.spyOn(performance, "now").mockReturnValue(now + 10 * 60_000);
	await expect(pending).rejects.toThrow("expired");
	expect(existsSync(join(state.root, "skills/docs"))).toBe(false);
});

it("leaves a same-name local skill installed during GitHub staging intact", async () => {
	const { readAbilityLedger } = await import("../ability-ledger.js");
	await service.inspect("race", "org/demo");
	const pending = service.install("race", "skill:docs");
	const target = join(state.root, "skills/docs");
	mkdirSync(target, { recursive: true });
	writeFileSync(join(target, "notes"), "local");
	const local = JSON.stringify({ docs: { name: "docs", source: "custom", version: "local", enabled: false } });
	writeFileSync(join(state.root, "skills-manifest.json"), local);
	await expect(pending).rejects.toThrow("conflict");
	expect(await readFile(join(target, "notes"), "utf8")).toBe("local");
	expect(await readFile(join(state.root, "skills-manifest.json"), "utf8")).toBe(local);
	expect(readAbilityLedger()).toEqual({});
});

it("does not update an orphan directory on the strength of a stale ledger", async () => {
	await service.inspect("one", "org/demo");
	await service.install("one", "skill:docs");
	archive = zip({ ...files, "demo-main/docs/notes": "v2" });
	await service.inspect("two", "org/demo");
	const pending = service.install("two", "skill:docs");
	writeFileSync(join(state.root, "skills-manifest.json"), "{}");
	await expect(pending).rejects.toThrow("conflict");
	expect(await readFile(join(state.root, "skills/docs/notes"), "utf8")).toBe("v1");
});

it("rejects a stale update when the same repository installed a different revision during staging", async () => {
	const { readAbilityLedger, recordAbilityInstall } = await import("../ability-ledger.js");
	await service.inspect("original", "org/demo");
	await service.install("original", "skill:docs");
	const installed = readAbilityLedger()["skill:docs"];
	const origin = installed.origin;
	if (origin?.kind !== "github-repository") throw new Error("Missing GitHub origin");
	archive = zip({ ...files, "demo-main/docs/notes": "pending" });
	await service.inspect("update", "org/demo");
	const pending = service.install("update", "skill:docs");
	const path = join(state.root, "skills/docs/notes");
	writeFileSync(path, "newer");
	const newer = { ...origin, fingerprint: "b".repeat(64) };
	recordAbilityInstall("skill", "docs", installed.version, { origin: newer });
	await expect(pending).rejects.toThrow("conflict");
	expect(await readFile(path, "utf8")).toBe("newer");
	expect(readAbilityLedger()["skill:docs"].origin).toEqual(newer);
});

it("keeps the newer complete branch directory when an older release has the same ID", async () => {
	const { readAbilityLedger } = await import("../ability-ledger.js");
	const address = "https://github.com/org/demo/tree/dev/addon";
	archive = zip({ ...files, "demo-main/addon/plugin.json": plugin("addon", "2.0.0") });
	release = zip({ "plugin.json": plugin("addon", "1.0.0"), "dist/index.js": "old" });
	const result = await service.inspect("dev", address);
	expect(result.candidates).toMatchObject([{ key: "plugin:addon", status: "available", version: "2.0.0" }]);
	expect(result.candidates[0].releaseTag).toBeUndefined();
	await service.install("dev", "plugin:addon");
	expect(installedAddon()).toMatchObject({ activeVersion: "2.0.0", enabled: false, grantedPermissions: [] });
	expect(readAbilityLedger()["plugin:addon"].origin).toMatchObject({
		ref: "dev",
		directory: "addon",
		commit: "a".repeat(40),
	});
	archive = zip({ ...files, "demo-main/addon/plugin.json": plugin("addon", "3.0.0") });
	expect((await service.inspect("newer", address)).candidates).toMatchObject([{ status: "update", version: "3.0.0" }]);
});

it.each(["install", "update"])(
	"rolls back a failed ledger write and publishes one consistent GitHub %s on retry",
	async (operation) => {
		const ledger = await import("../ability-ledger.js");
		if (operation === "update") {
			await service.inspect("first", "org/demo/tree/main/addon");
			await service.install("first", "plugin:addon");
			catalog.grantPluginPermissions("addon", ["storage.read"]);
			catalog.setPluginEnabled("addon", true);
		}
		const before = installedAddon();
		const previousLedger = ledger.readAbilityLedger();
		const observed: unknown[] = [];
		const unsubscribe = catalog.onPluginsChanged(() => {
			observed.push({ plugin: installedAddon(), entry: ledger.readAbilityLedger()["plugin:addon"] });
		});
		release = zip({ "plugin.json": plugin("addon", "2.0.0"), "dist/index.js": "throw Error()" });
		await service.inspect("retry", "org/demo");
		const record = vi.spyOn(ledger, "recordAbilityInstall").mockImplementationOnce(() => {
			throw new Error("disk full");
		});
		await expect(service.install("retry", "plugin:addon")).rejects.toThrow("failed");
		expect(installedAddon()).toEqual(before);
		expect(ledger.readAbilityLedger()).toEqual(previousLedger);
		expect(observed).toEqual([]);
		record.mockClear();
		await service.install("retry", "plugin:addon");
		unsubscribe();
		expect(record).toHaveBeenCalledOnce();
		expect(observed).toMatchObject([
			{
				plugin: {
					activeVersion: "2.0.0",
					enabled: operation === "update",
					grantedPermissions: operation === "update" ? ["storage.read"] : [],
				},
				entry: {
					version: "2.0.0",
					catalogId: "repository:22:plugin:addon",
					slug: "addon",
					origin: { kind: "github-repository", repositoryId: 22, releaseTag: "v2" },
				},
			},
		]);
		await expect(service.install("retry", "plugin:addon")).rejects.toThrow("expired");
	},
);

it("restores the registry after a partial write and honors revocation during retry extraction", async () => {
	const { PluginRegistryStore } = await import("../../plugins/plugin-registry-store.js");
	const { readAbilityLedger } = await import("../ability-ledger.js");
	await service.inspect("initial", "org/demo");
	await service.install("initial", "plugin:addon");
	catalog.grantPluginPermissions("addon", ["storage.read"]);
	const previous = installedAddon();
	const ledger = readAbilityLedger();
	release = zip({ "plugin.json": plugin("addon", "2.0.0"), "dist/index.js": "throw Error()" });
	await service.inspect("next", "org/demo");
	const write = PluginRegistryStore.prototype.write;
	vi.spyOn(PluginRegistryStore.prototype, "write").mockImplementationOnce(function (
		this: InstanceType<typeof PluginRegistryStore>,
	) {
		write.call(this, {});
		throw new Error("registry write interrupted");
	});
	await expect(service.install("next", "plugin:addon")).rejects.toThrow("failed");
	expect(installedAddon()).toEqual(previous);
	expect(readAbilityLedger()).toEqual(ledger);
	const pending = service.install("next", "plugin:addon");
	catalog.revokePluginPermissions("addon", ["storage.read"]);
	await pending;
	expect(installedAddon()).toMatchObject({ activeVersion: "2.0.0", grantedPermissions: [] });
});

it("does not publish a package if the target becomes occupied during extraction", async () => {
	await service.inspect("pending", "org/demo");
	const pending = service.install("pending", "plugin:addon");
	const directory = join(state.root, "plugins", "addon");
	mkdirSync(directory, { recursive: true });
	await expect(pending).rejects.toThrow("conflict");
	expect(installedAddon()).toBeUndefined();
	expect(existsSync(directory)).toBe(true);
});

it("finds the published package from a bare repository URL and keeps independent skills selectable", async () => {
	const { readAbilityLedger } = await import("../ability-ledger.js");
	const repository = "https://github.com/org/demo";
	release = zip({ "plugin.json": plugin("addon", "2.0.0"), "dist/index.js": "throw Error()" });
	const fingerprint = createHash("sha256").update(release).digest("hex");
	const { candidates } = await service.inspect("root", repository);
	expect(download.mock.calls.map(([url]) => url)).toContain(
		"https://api.github.com/repos/org/demo/releases?per_page=30",
	);
	expect(download.mock.calls.map(([url]) => url)).toContain(`${repository}/releases/download/v2/addon.567plugin`);
	expect(candidates.filter((item) => item.slug === "addon")).toMatchObject([
		{ status: "available", version: "2.0.0", releaseTag: "v2", directory: "addon" },
	]);
	expect(candidates).toContainEqual(expect.objectContaining({ key: "skill:docs", status: "available" }));
	await service.install("root", "plugin:addon");
	expect(installedAddon()).toMatchObject({ version: "2.0.0", enabled: false, grantedPermissions: [] });
	expect(readAbilityLedger()).toMatchObject({
		"plugin:addon": {
			version: "2.0.0",
			catalogId: "repository:22:plugin:addon",
			origin: { kind: "github-repository", repository, repositoryId: 22, releaseTag: "v2", fingerprint },
		},
	});
	expect(readAbilityLedger()["skill:docs"]).toBeUndefined();
	const check = await service.inspect("check", `${repository}/releases`);
	expect(check.candidates).toMatchObject([{ key: "plugin:addon", status: "installed" }]);
});

it("can discover releases without a source archive but never bypasses an explicit directory", async () => {
	release = zip({ "plugin.json": plugin("addon"), "dist/index.js": "throw Error()" });
	const missingArchive = () =>
		download
			.mockResolvedValueOnce(Response.json({ id, full_name: "org/demo" }))
			.mockResolvedValueOnce(new Response(null, { status: 404 }));
	missingArchive();
	const result = await service.inspect("root", "https://github.com/org/demo");
	expect(result.candidates).toMatchObject([{ key: "plugin:addon", status: "available", releaseTag: "v2" }]);
	missingArchive();
	await expect(service.inspect("branch", "org/demo/tree/missing")).rejects.toThrow("notFound");
	const docs = await service.inspect("docs", "org/demo/tree/main/docs");
	expect(docs.candidates.map(({ key }) => key)).toEqual(["skill:docs"]);
});

it("uses GitHub's latest release for a latest asset URL without searching older tags or the default branch", async () => {
	release = zip({ "plugin.json": plugin("addon"), "dist/index.js": "throw Error()" });
	const result = await service.inspect(
		"latest",
		"https://github.com/org/demo/releases/latest/download/addon.567plugin",
	);
	expect(result.candidates).toMatchObject([{ key: "plugin:addon", releaseTag: "v2" }]);
	expect(download.mock.calls.map(([url]) => url)).toEqual([
		"https://api.github.com/repos/org/demo",
		"https://api.github.com/repos/org/demo/releases/latest",
		"https://github.com/org/demo/releases/download/v2/addon.567plugin",
	]);
});

it("rejects a release digest mismatch instead of silently installing the repository snapshot", async () => {
	release = zip({ "plugin.json": plugin("addon"), "dist/index.js": "throw Error()" });
	download
		.mockResolvedValueOnce(Response.json({ id, full_name: "org/demo" }))
		.mockResolvedValueOnce(new Response(new Uint8Array(archive)))
		.mockResolvedValueOnce(
			Response.json([
				{
					tag_name: "v2",
					draft: false,
					prerelease: false,
					assets: [{ name: "addon.567plugin", size: release.length, digest: `sha256:${"0".repeat(64)}` }],
				},
			]),
		);
	await expect(service.inspect("unsafe", "org/demo")).rejects.toThrow("unsafe");
	await expect(service.install("unsafe", "plugin:addon")).rejects.toThrow("expired");
	expect(catalog.listPlugins().length).toBe(0);
});

it("keeps the subdirectory boundary, verifies a tagged release and retains only prior grants", async () => {
	const result = await service.inspect("a", "https://github.com/org/demo/tree/main/addon");
	expect(result.candidates.map((c) => c.slug)).toEqual(["addon"]);
	await service.install("a", "plugin:addon");
	const installed = installedAddon()!;
	expect(installed).toMatchObject({ enabled: false, grantedPermissions: [] });
	catalog.grantPluginPermissions("addon", ["storage.read"]);
	release = zip({ "plugin.json": plugin("addon", "2.0.0"), "dist/index.js": "throw Error()" });
	const preview = await service.inspect("b", "https://github.com/org/demo/releases/tag/v2");
	expect(preview.candidates[0]).toMatchObject({
		status: "update",
		releaseTag: "v2",
		permissions: ["storage.read", "storage.write"],
	});
	release = undefined;
	await service.install("b", "plugin:addon");
	expect(installedAddon()).toMatchObject({ version: "2.0.0", grantedPermissions: ["storage.read"] });
	await expect(service.install("b", "plugin:addon")).rejects.toThrow("expired");
});
it("rejects stale previews, redirects outside GitHub, unsafe paths and late collisions", async () => {
	for (const address of [
		"https://evil.test/org/demo",
		"org/demo/tree/main/%2e%2e",
		"org/demo/tree/main/a%5cb",
		"org/demo/tree/main/%2Ftmp",
		"org/demo/issues/1",
	])
		expect(parseGitHubAddress(address)).toBeNull();
	download.mockResolvedValueOnce(Response.redirect("https://example.org/evil"));
	await expect(service.inspect("a", "org/demo")).rejects.toThrow("unsafe");
	archive = zip({ ...files, "demo-main/docs/CON.txt": "unsafe" });
	await expect(service.inspect("b", "org/demo")).rejects.toThrow("unsafe");
	archive = zip(files);
	await service.inspect("c", "org/demo");
	await service.inspect("d", "org/demo");
	await expect(service.install("c", "skill:docs")).rejects.toThrow("expired");
	const target = join(state.root, "skills/docs");
	await mkdir(target, { recursive: true });
	await writeFile(join(target, "notes"), "private");
	await expect(service.install("d", "skill:docs")).rejects.toThrow("conflict");
	expect(await readFile(join(target, "notes"), "utf8")).toBe("private");
});
