import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	buildStageDir,
	desktopInstallerOptions,
	DESKTOP_BUILD_OUTPUTS,
	DESKTOP_REQUIRED_SOURCE_FILES,
	DESIGN_SHARE_FILE_ASSOCIATION,
	PLUGIN_FILE_ASSOCIATION,
	LEGACY_PLUGIN_FILE_ASSOCIATION,
} from "./desktop-packaging-layout.mjs";
import { dmgBackgroundSvg, dmgContents } from "./generate-dmg-background.js";
import { APP_NAME, BUNDLE_ID, infoPlistContents } from "./build-appshot-helper.js";
import desktopAfterPack, { getPackedAppRootDir, writeAppUpdateConfig } from "./desktop-after-pack.mjs";
import { BROWSER_EXTENSION_RESOURCE } from "./stage-browser-extension.mjs";
import { stageSshHelpers } from "./stage-ssh-helper.mjs";

const desktopRoot = join(import.meta.dirname, "..");

function installerFixture(platform, directory) {
	const builder = createRequire(import.meta.resolve("electron-builder"));
	const library = createRequire(builder.resolve("app-builder-lib"));
	builder("app-builder-lib");
	const { AppInfo } = library("./appInfo.js");
	const { desktopAppId, version } = JSON.parse(readFileSync(join(desktopRoot, "package.json"), "utf8"));
	const config = { appId: desktopAppId, ...desktopInstallerOptions(new Set([platform])) };
	const metadata = { name: "567-agent", desktopName: "567-agent", version, author: { name: "567wiki" } };
	const options = platform === "linux" ? config.linux : config.win;
	const appInfo = new AppInfo({ config, metadata }, undefined, options);
	const packager = {
		appInfo,
		config,
		info: { metadata },
		fileAssociations: config.fileAssociations,
		platformSpecificBuildOptions: options,
		executableName: appInfo.productFilename,
		expandMacro: (name) => name,
		getTempFile: async (name) => join(directory, name),
		getIconPath: async () => join(desktopRoot, config.win.icon),
	};
	return { library, packager };
}

test("staging, electron-builder and Inno use a single 567 Agent build directory", () => {
	assert.equal(buildStageDir, join(tmpdir(), "567-agent-desktop-build"));
	for (const entry of ["prepare-pack.js", "run-electron-builder.js", "build-inno-installer.mjs"]) {
		const source = readFileSync(join(import.meta.dirname, entry), "utf8");
		assert.match(source, /import \{\s*buildStageDir,?[^}]*\} from "\.\/desktop-packaging-layout\.mjs"/);
		assert.ok(source.includes('join(buildStageDir, "electron-builder.json")'));
	}
});

test("electron-builder generates matching desktop, icon, executable and legacy import entries", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "567-agent-desktop-entry-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const { library, packager } = installerFixture("linux", directory);
	const { LinuxTargetHelper } = library("./targets/LinuxTargetHelper.js");
	const helper = new LinuxTargetHelper(packager);
	const path = await helper.writeDesktopEntry(packager.config.linux);
	assert.equal(helper.getDesktopFileName(), "567-agent");
	assert.equal(path, join(directory, "567-agent.desktop"));
	const entry = readFileSync(path, "utf8");
	assert.match(entry, /^Name=567 Agent$/m);
	assert.match(entry, /^Exec=\/opt\/567-agent\/567-agent .* %U$/m);
	assert.match(entry, /^Icon=567-agent$/m);
	assert.match(entry, /^StartupWMClass=567-agent$/m);
	for (const scheme of ["agent567", "api567", "vetta"]) assert.ok(entry.includes(`x-scheme-handler/${scheme};`));
	assert.ok(entry.includes("application/vnd.567agent.plugin+zip;"));
	assert.ok(entry.includes("application/vnd.vetta.plugin+zip;"));
	const mime = readFileSync(await helper.mimeTypeFiles, "utf8");
	for (const ext of ["567plugin", "vettapkg", "567design"]) assert.ok(mime.includes(`pattern="*.${ext}"`));
	assert.ok(existsSync(join(desktopRoot, packager.config.linux.icon, "512x512.png")));
});

test("MSI generates both shortcuts on the root executable with the installed icon and file types", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "567-agent-msi-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const { library, packager } = installerFixture("win32", directory);
	const { default: MsiTarget } = library("./targets/MsiTarget.js");
	const { getEffectiveOptions } = library("./options/CommonWindowsInstallerConfiguration.js");
	const versionDir = join(directory, "versions", packager.appInfo.version);
	await mkdir(versionDir, { recursive: true });
	await writeFile(join(directory, "567-Agent.exe"), "launcher");
	await writeFile(join(versionDir, "567-Agent.exe"), "electron");
	const target = new MsiTarget(packager, directory);
	const xml = await target.writeManifest(directory, 1, getEffectiveOptions(target.options, packager));
	const iconId = xml.match(/<Icon Id="([^"]+)" SourceFile="[^"]*icon\.ico"/i)?.[1];
	assert.ok(iconId);
	const main = xml.match(/<File [^>]*Id="mainExecutable"[^>]*>[\s\S]*?<\/File>/)?.[0];
	assert.ok(main?.includes("567-Agent.exe"));
	assert.equal(xml.match(/<Shortcut /g)?.length, 2);
	for (const shortcut of ["desktopShortcut", "startMenuShortcut"]) {
		const line = main.split("\n").find((line) => line.includes(`Id="${shortcut}"`));
		assert.ok(line?.includes('Name="567 Agent"'));
		assert.ok(line.includes(`Icon="${iconId}"`));
	}
	for (const ext of ["567plugin", "vettapkg", "567design"]) assert.ok(xml.includes(`<Extension Id="${ext}"`));
});

test("DMG backgrounds label the app and match the signed and unsigned icon layouts", () => {
	for (const signed of [true, false]) {
		const contents = dmgContents(signed, "build");
		const svg = dmgBackgroundSvg(signed);
		assert.match(svg, /拖动 567 Agent 到 Applications 完成安装/);
		assert.doesNotMatch(svg, /vetta/i);
		assert.equal(contents[1].path, "/Applications");
		assert.deepEqual(contents.map((item) => item.x), signed ? [180, 480] : [100, 330, 560]);
		assert.equal(svg.match(/<polygon /g)?.length, contents.length - 1);
		assert.equal(svg.includes("修复已损坏"), !signed);
		if (!signed) assert.equal(contents[2].path, join("build", "修复已损坏.app"));
	}
});

test("SSH helper resources match the development builds and contain the requested remote architectures", async () => {
	const directory = await mkdtemp(join(tmpdir(), "567-ssh-pack-"));
	try {
		const resource = stageSshHelpers(directory);
		const makefile = readFileSync(join(desktopRoot, "../ssh-helper/Makefile"), "utf8");
		const targets = makefile.match(/^\s*(?:darwin|linux)-(?:amd64|arm64)/gm)?.map((line) => line.trim());
		assert.equal(new Set(targets).size, 4);
		assert.deepEqual(resource, {
			from: "ssh-helper",
			to: "ssh-helper",
			filter: targets.map((target) => `${target}/567-agent-ssh-helper`),
		});
		for (const file of resource.filter) {
			const [os, arch] = file.split("/")[0].split("-");
			const metadata = execFileSync("go", ["version", "-m", join(directory, resource.from, file)], { encoding: "utf8" });
			assert.ok(metadata.includes(`GOOS=${os}`));
			assert.ok(metadata.includes(`GOARCH=${arch}`));
			assert.ok(metadata.includes("CGO_ENABLED=0"));
		}
		const source = readFileSync(join(desktopRoot, "scripts/prepare-pack.js"), "utf8");
		assert.match(source, /const sshHelperResource = stageSshHelpers\(buildStageDir\)/);
		assert.match(source, /const extraResources = \[[^\]]*sshHelperResource,/);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("all platforms stage the pinned browser extension as a stable extra resource", () => {
	assert.deepEqual(BROWSER_EXTENSION_RESOURCE, { from: "browser-extension", to: "browser-extension", filter: ["**/*"] });
	const source = readFileSync(join(desktopRoot, "scripts", "prepare-pack.js"), "utf8");
	assert.ok(source.includes('await stageBrowserExtension(join(projectRoot, "resources", "browser-extension"), buildStageDir)'));
	assert.match(source, /const extraResources = \[\s*BROWSER_EXTENSION_RESOURCE,/);
});

test("production build outputs have stable staging destinations", () => {
	assert.deepEqual(
		DESKTOP_BUILD_OUTPUTS,
		[
			{ source: "dist/main", target: "main" },
			{ source: "dist/preload", target: "preload" },
			{ source: "dist/renderer", target: "renderer" },
			{ source: "dist/ocr-preload", target: "ocr-preload" },
			{ source: "dist/ocr-runner", target: "ocr-runner" },
		],
	);
});

test("required source entry points exist", () => {
	for (const relativePath of DESKTOP_REQUIRED_SOURCE_FILES) {
		assert.ok(existsSync(join(desktopRoot, relativePath)), `missing Desktop source entry: ${relativePath}`);
	}
});

test("packaged Desktop registers the dedicated 567 Agent plugin package type", () => {
	assert.deepEqual(PLUGIN_FILE_ASSOCIATION, {
		ext: "567plugin",
		name: "567 Agent Plugin Package",
		description: "Installable 567 Agent plugin package",
		mimeType: "application/vnd.567agent.plugin+zip",
		role: "Editor",
	});
});

test("packaged Desktop registers the 567design share file type", () => {
	assert.deepEqual(DESIGN_SHARE_FILE_ASSOCIATION, {
		ext: "567design",
		name: "567 Agent Design Share Package",
		description: "567 Agent 设计分享包",
		mimeType: "application/vnd.567agent.design+zip",
		role: "Editor",
	});
});

test("new and legacy plugin packages keep dedicated file associations", () => {
	assert.equal(LEGACY_PLUGIN_FILE_ASSOCIATION.ext, "vettapkg");
	assert.equal(LEGACY_PLUGIN_FILE_ASSOCIATION.mimeType, "application/vnd.vetta.plugin+zip");
	const installer = readFileSync(join(desktopRoot, "build", "installer.iss"), "utf8");
	assert.ok(installer.includes('Subkey: "Software\\Classes\\.567plugin"'));
	assert.ok(installer.includes('Subkey: "Software\\Classes\\.vettapkg"'));
	assert.ok(installer.includes('Subkey: "Software\\Classes\\567Agent.PluginPackage\\shell\\open\\command"'));
	assert.ok(installer.includes('Subkey: "Software\\Classes\\agent567\\shell\\open\\command"'));
	assert.ok(installer.includes('Subkey: "Software\\Classes\\vetta\\shell\\open\\command"'));
});

test("macOS helper metadata and runtime resolution use the same brand", () => {
	assert.equal(APP_NAME, "567 Agent Computer Use");
	assert.equal(BUNDLE_ID, "com.api567.agent.computer-use");
	const plist = infoPlistContents();
	assert.ok(plist.includes(`<string>${APP_NAME}</string>`));
	assert.ok(plist.includes(`<string>${BUNDLE_ID}</string>`));
	const resolver = readFileSync(join(desktopRoot, "src/main/appshot/helper-resolver.ts"), "utf8");
	assert.ok(resolver.includes(`APP_BUNDLE_NAME = "${APP_NAME}.app"`));
	assert.ok(resolver.includes(`EXECUTABLE_NAME = "${APP_NAME}"`));
});

test("macOS packaging and update verification share the configured bundle identity", () => {
	const desktopManifest = JSON.parse(readFileSync(join(desktopRoot, "package.json"), "utf8"));
	const packScript = readFileSync(join(desktopRoot, "scripts/prepare-pack.js"), "utf8");
	const verifyScript = readFileSync(join(desktopRoot, "scripts/verify-mac-update.mjs"), "utf8");
	assert.equal(desktopManifest.desktopAppId, "com.api567.agent");
	assert.ok(packScript.includes("desktopAppId"));
	assert.ok(packScript.includes('artifactName: "567-Agent-${version}-${arch}-mac.${ext}"'));
	assert.ok(verifyScript.includes("desktopAppId"));
});

test("Linux afterPack clears the FPM package marker before target packaging", async () => {
	const directory = await mkdtemp(join(tmpdir(), "desktop-after-pack-"));
	try {
		const markerDir = join(directory, "resources");
		await mkdir(markerDir);
		await writeFile(join(directory, "567-agent"), "electron-gui-placeholder");
		await cp(join(desktopRoot, "build/app-icons"), join(markerDir, "build/app-icons"), { recursive: true });
		await writeFile(join(markerDir, "package-type"), "rpm");
		await desktopAfterPack({ electronPlatformName: "linux", appOutDir: directory });
		assert.equal(existsSync(join(markerDir, "package-type")), false);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("afterPack writes updater metadata using one cache directory for every install format", async () => {
	const directory = await mkdtemp(join(tmpdir(), "desktop-after-pack-app-"));
	try {
		const resources = join(directory, "resources");
		await mkdir(resources);
		await writeAppUpdateConfig(directory, [{ provider: "github", owner: "Chinachani", repo: "567-agent" }]);
		const updateConfigPath = join(resources, "app-update.yml");
		const updateConfig = readFileSync(updateConfigPath, "utf8");
		assert.match(updateConfig, /provider: github/);
		assert.match(updateConfig, /owner: Chinachani/);
		assert.match(updateConfig, /updaterCacheDirName: 567-agent-updater/);
		await writeAppUpdateConfig(directory, undefined);
		assert.equal(existsSync(updateConfigPath), false);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("afterPack embeds the same updater cache name in Linux and macOS app payloads", async () => {
	for (const platform of ["linux", "darwin"]) {
		const directory = await mkdtemp(join(tmpdir(), `desktop-after-pack-${platform}-`));
		try {
			const appRoot = platform === "darwin" ? join(directory, "567-Agent.app", "Contents") : directory;
			const resources = join(appRoot, platform === "darwin" ? "Resources" : "resources");
			await mkdir(resources, { recursive: true });
			if (platform === "linux") await writeFile(join(directory, "567-agent"), "electron-gui-placeholder");
			await cp(join(desktopRoot, "build/app-icons"), join(resources, "build/app-icons"), { recursive: true });
			await desktopAfterPack({
				electronPlatformName: platform,
				appOutDir: directory,
				packager: {
					appInfo: { productFilename: "567-Agent" },
					config: { publish: [{ provider: "github", owner: "Chinachani", repo: "567-agent" }] },
				},
			});
			if (platform === "darwin") {
				assert.equal(
					getPackedAppRootDir({
						electronPlatformName: platform,
						appOutDir: directory,
						packager: { appInfo: { productFilename: "567-Agent" } },
					}),
					appRoot,
				);
			}
			assert.match(readFileSync(join(resources, "app-update.yml"), "utf8"), /updaterCacheDirName: 567-agent-updater/);
			assert.equal(existsSync(join(directory, "resources", "app-update.yml")), platform === "linux");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}
});

test("Windows installer registers and opens 567design files", () => {
	const installer = readFileSync(join(desktopRoot, "build", "installer.iss"), "utf8");
	assert.ok(installer.includes('Subkey: "Software\\Classes\\.567design"'));
	assert.match(installer, /567 Agent 设计分享包/);
	assert.ok(installer.includes('Subkey: "Software\\Classes\\567Agent.DesignShare\\shell\\open\\command"'));
	assert.match(installer, /ValueData: """\{app\}\\567-Agent\.exe"" ""%1"""/);
});

test("Windows manual installs remove stale bundled versions but retain the installed version", () => {
	const installer = readFileSync(join(desktopRoot, "build", "installer.iss"), "utf8");
	assert.match(installer, /procedure CleanupOldBundledVersions\(\)/);
	assert.match(installer, /FindFirst\(AddBackslash\(VersionsDirectory\) \+ '\*', FindRec\)/);
	assert.match(installer, /FindRec\.Name <> '\{#AppVersion\}'/);
	assert.match(installer, /DelTree\(CandidateDirectory, True, True, True\)/);
	assert.match(installer, /SeedUpdaterDifferentialCache\(\);\s+DeleteFile\(GetUpdateStorePointer\(''\)\);\s+CleanupOldBundledVersions\(\);/);
});

test("Inno desktop and Start menu shortcuts use the stable launcher and its embedded icon", () => {
	const installer = readFileSync(join(desktopRoot, "build/installer.iss"), "utf8");
	const { desktopAppId } = JSON.parse(readFileSync(join(desktopRoot, "package.json"), "utf8"));
	const icons = installer.split("[Icons]")[1].split("[Registry]")[0].trim().split(/\r?\n/);
	for (const folder of ["{group}", "{autodesktop}"]) {
		const shortcut = icons.find((line) => line.startsWith(`Name: "${folder}\\567 Agent";`));
		assert.ok(shortcut, `missing ${folder} shortcut`);
		assert.ok(shortcut.includes('Filename: "{app}\\567-Agent.exe";'));
		assert.ok(shortcut.includes('IconFilename: "{app}\\567-Agent.exe";'));
		assert.ok(shortcut.includes(`AppUserModelID: "${desktopAppId}";`));
		assert.match(shortcut, /Check: IsNotBackgroundUpdate/);
		if (folder === "{autodesktop}") assert.match(shortcut, /Tasks: desktopicon/);
	}
});
