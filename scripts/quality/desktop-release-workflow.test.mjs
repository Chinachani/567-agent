import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { desktopReleaseConfig } from "../release/desktop-config.mjs";

const workflow = readFileSync(join(import.meta.dirname, "../../.github/workflows/desktop-release.yml"), "utf8");
const packagedWorkflow = readFileSync(
	join(import.meta.dirname, "../../.github/workflows/desktop-packaged.yml"),
	"utf8",
);
const upgradeWorkflow = readFileSync(
	join(import.meta.dirname, "../../.github/workflows/desktop-upgrade-e2e.yml"),
	"utf8",
);
const tagReleaseWorkflow = readFileSync(join(import.meta.dirname, "../../.github/workflows/build-all.yml"), "utf8");

const require = createRequire(join(import.meta.dirname, "../../apps/desktop/package.json"));
const { parse } = require("yaml");
const jobs = parse(workflow).jobs;
function actionSteps(name) {
	return parse(readFileSync(join(import.meta.dirname, `../../.github/actions/${name}/action.yml`), "utf8")).runs.steps;
}

describe("Desktop release workflow contracts", () => {
	it("prefers 567 Agent signing and publishing files with per-file fallback for older build hosts", () => {
		const root = mkdtempSync(join(tmpdir(), "567-agent-release-config-"));
		try {
			mkdirSync(join(root, "vetta"));
			mkdirSync(join(root, "567-agent"));
			for (const file of ["r2.env", "r2-test.env", "mac-signing.env"]) {
				const legacy = join(root, "vetta", file);
				const current = join(root, "567-agent", file);
				expect(desktopReleaseConfig(root, file)).toBe(current);
				writeFileSync(legacy, "legacy");
				expect(desktopReleaseConfig(root, file)).toBe(legacy);
				writeFileSync(current, "current");
				expect(desktopReleaseConfig(root, file)).toBe(current);
			}
			const cli = join(import.meta.dirname, "../release/desktop-config.mjs");
			expect(execFileSync(process.execPath, [cli, root, "mac-signing.env"], { encoding: "utf8" }).trim()).toBe(
				join(root, "567-agent", "mac-signing.env"),
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	it("fails a mismatched version tag instead of returning a successful skipped release", () => {
		const scope = jobs.prepare.steps.find((step) => step.id === "scope").run;
		expect(scope).toMatch(/::error::Tag \$\{REF_NAME\} does not match/);
		expect(scope).not.toContain("should-build=false");
	});
	it("runs the full Desktop unit suite before building release artifacts", () => {
		const qualitySteps = jobs.quality.steps;
		const workspaceBuild = qualitySteps.find((step) => step.name === "Build Desktop workspace dependencies");
		const desktopUnitTests = qualitySteps.find((step) => step.name === "Test Desktop unit suite");
		expect(workspaceBuild).toMatchObject({
			"working-directory": "apps/desktop",
			run: "bun run prepare:workspace",
		});
		expect(desktopUnitTests).toMatchObject({
			"working-directory": "apps/desktop",
			run: "bun run test",
		});
		expect(qualitySteps.indexOf(workspaceBuild)).toBeLessThan(qualitySteps.indexOf(desktopUnitTests));
		expect(qualitySteps.indexOf(desktopUnitTests)).toBeLessThan(
			qualitySteps.findIndex((step) => step.name === "Verify Desktop packaging contract"),
		);
	});

	it("saves successful dependency downloads before later build or verification failures", () => {
		const steps = actionSteps("install-bun-dependencies");
		const restore = steps.findIndex((step) => step.uses === "actions/cache/restore@v4");
		const install = steps.findIndex((step) => step.run?.includes("install-ci-dependencies.mjs"));
		const save = steps.findIndex((step) => step.uses === "actions/cache/save@v4");
		expect(restore).toBeLessThan(install);
		expect(install).toBeLessThan(save);
		expect(steps[save].if).toContain("steps.bun-cache.outputs.cache-hit != 'true'");
		expect(steps[restore].with.path).toBe("~/.bun/install/cache");
		expect(steps[restore].with.key).toContain("runner.arch");
	});

	it("isolates model inputs and saves resources before compilation without caching application outputs", () => {
		const steps = actionSteps("prepare-desktop-resources");
		const restore = steps.find((step) => step.uses === "actions/cache/restore@v4");
		expect(restore.with["restore-keys"]).toBeUndefined();
		for (const input of [
			"runtimes/manifest.json",
			"speech-input/model-manifest.json",
			"fetch-ocr-models.js",
			"runner.arch",
		]) {
			expect(restore.with.key).toContain(input);
		}
		const save = steps.findIndex((step) => step.uses === "actions/cache/save@v4");
		expect(steps.findIndex((step) => step.name === "Download release resources")).toBeLessThan(save);
		expect(steps[save].with.path).toBe(restore.with.path);
		expect(restore.with.path).not.toMatch(/node_modules|build-stage|\.turbo|release\//);
		expect(
			jobs.build.steps.findIndex((step) => step.uses === "./.github/actions/prepare-desktop-resources"),
		).toBeLessThan(jobs.build.steps.findIndex((step) => step.name === "Build updater artifacts"));
	});

	it("retries verification using the same run's completed build without packaging again", () => {
		expect(jobs.build.strategy["fail-fast"]).toBe(false);
		expect(jobs.verify?.needs).toEqual(["prepare", "build"]);
		expect(jobs.verify?.strategy.matrix).toEqual(jobs.build.strategy.matrix);
		const buildSteps = jobs.build.steps;
		const verifySteps = jobs.verify?.steps ?? [];
		expect(buildSteps.some((step) => step.name === "Run packaged app and updater E2E")).toBe(false);
		const checkpoint = buildSteps.find((step) => step.name === "Upload build checkpoint");
		expect(checkpoint?.with.name).toBe("release-build-$" + "{{ matrix.platform }}");
		expect(checkpoint?.with["retention-days"]).toBe(1);
		expect(checkpoint?.with.overwrite).toBe(true);
		const download = verifySteps.find((step) => step.uses === "actions/download-artifact@v4");
		expect(download?.with.name).toBe(checkpoint?.with.name);
		expect(download?.with["run-id"]).toBeUndefined();
		expect(verifySteps.some((step) => step.run?.includes("matrix.command"))).toBe(false);
		expect(verifySteps.findIndex((step) => step.name === "Restore build checkpoint")).toBeLessThan(
			verifySteps.findIndex((step) => step.name === "Verify platform updater artifacts"),
		);
		const restore = verifySteps.find((step) => step.name === "Restore build checkpoint");
		expect(restore?.run).toContain("cygpath -u");
		expect(restore?.run).toMatch(/if \[\[ "\$\{RUNNER_OS\}" == "Windows" \]\]/);
		expect(restore?.run).toContain("release-checkpoint/release-build.tar");
		for (const target of ["publish-r2", "publish-github"]) {
			expect(jobs[target].needs).toContain("verify");
			expect(jobs[target].steps.find((step) => step.uses === "actions/download-artifact@v4").with.pattern).toBe(
				"desktop-*",
			);
		}
	});

	it("restores a failed verification attempt with original bytes, executable modes, symlinks and candidate version", () => {
		const root = mkdtempSync(join(tmpdir(), "567-agent-release-checkpoint-"));
		try {
			const bin = join(root, "bin");
			mkdirSync(bin);
			const cygpath = join(bin, "cygpath");
			writeFileSync(cygpath, '#!/usr/bin/env bash\nprintf "%s\\n" "$2"\n');
			chmodSync(cygpath, 0o755);
			const desktop = join(root, "apps/desktop");
			const release = join(desktop, "release");
			const runnerTemp = join(root, "runner");
			mkdirSync(release, { recursive: true });
			mkdirSync(runnerTemp);
			const envFile = join(root, "github-env");
			writeFileSync(envFile, "");
			writeFileSync(join(desktop, "package.json"), JSON.stringify({ version: "0.5.58" }));
			writeFileSync(join(release, "567-Agent"), "signed executable fixture");
			chmodSync(join(release, "567-Agent"), 0o755);
			if (process.platform !== "win32") symlinkSync("567-Agent", join(release, "bundle-link"));
			writeFileSync(join(release, "latest.yml"), "version: 0.5.59\n");
			writeFileSync(join(release, "installer.exe.files.json"), "verification manifest");
			const env = {
				...process.env,
				RUNNER_TEMP: runnerTemp,
				GITHUB_WORKSPACE: root,
				GITHUB_ENV: envFile,
				PATH: `${bin}:${process.env.PATH ?? ""}`,
				BUILD_VERSION: "0.5.59",
			};
			execFileSync(
				"bash",
				["-e", "-c", jobs.build.steps.find((step) => step.name === "Archive build checkpoint").run],
				{ cwd: root, env },
			);
			mkdirSync(join(runnerTemp, "release-checkpoint"));
			writeFileSync(
				join(runnerTemp, "release-checkpoint/release-build.tar"),
				readFileSync(join(runnerTemp, "release-build.tar")),
			);
			// Verification can mutate the unpacked executable; retries must start from the saved build.
			writeFileSync(join(release, "567-Agent"), "mutated during failed test");
			const restore = jobs.verify.steps.find((step) => step.name === "Restore build checkpoint").run;
			for (let attempt = 0; attempt < 2; attempt += 1) {
				execFileSync("bash", ["-e", "-c", restore], { cwd: root, env });
				expect(readFileSync(join(release, "567-Agent"), "utf8")).toBe("signed executable fixture");
				expect(readFileSync(join(release, "installer.exe.files.json"), "utf8")).toBe("verification manifest");
				expect(JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")).version).toBe("0.5.59");
				if (process.platform !== "win32") {
					expect(statSync(join(release, "567-Agent")).mode & 0o777).toBe(0o755);
					expect(readlinkSync(join(release, "bundle-link"))).toBe("567-Agent");
				}
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("prewarms tag-readable downloads on the default branch without building or publishing", () => {
		const warm = parse(readFileSync(join(import.meta.dirname, "../../.github/workflows/desktop-cache.yml"), "utf8"));
		// schedule removed to prevent quota exhaustion
		expect(warm.jobs.warm.if).toContain("github.event.repository.default_branch");
		expect([...warm.jobs.warm.strategy.matrix.runner].sort()).toEqual(
			jobs.build.strategy.matrix.include.map((entry) => entry.runner).sort(),
		);
		expect(warm.jobs.warm.steps.some((step) => /dist:|publish:/.test(step.run ?? ""))).toBe(false);
	});

	it("runs quality and packaging tests before the platform matrix", () => {
		expect(workflow).toContain("  quality:");
		expect(workflow).toContain("run: bun run check");
		expect(workflow).toContain("run: bun run test:quality");
		expect(workflow).toContain("run: bun run verify:desktop:contracts");
		expect(workflow).toContain("run: bun run test:desktop:packaging");
		expect(workflow).toContain("needs: [prepare, quality]");
	});

	it("verifies the public update feed after either publish target", () => {
		expect(workflow.match(/node scripts\/verify-update-feed\.mjs/g)).toHaveLength(2);
		for (const target of ["r2", "github"]) {
			const feed = jobs[`verify-feed-${target}`];
			expect(feed.needs).toEqual(["prepare", `publish-${target}`]);
			expect(feed.steps.some((step) => step.run?.includes("verify-update-feed.mjs"))).toBe(true);
			expect(feed.steps.some((step) => step.uses?.includes("download-artifact"))).toBe(false);
			expect(feed.steps.some((step) => /publish:|gh release|matrix.command/.test(step.run ?? ""))).toBe(false);
			expect(JSON.stringify(feed)).not.toContain("secrets.");
		}
	});

	it("runs packaged boot and updater E2E on every release platform", () => {
		expect(workflow).toContain("Run packaged app and updater E2E");
		expect(workflow).toContain('AGENT567_E2E_UPDATE_FEED: "1"');
		expect(workflow).toContain("xvfb-run --auto-servernum bun run test:e2e:packaged");
		const initialVerify = workflow.indexOf("- name: Verify platform updater artifacts");
		const packagedE2e = workflow.indexOf("- name: Run packaged app and updater E2E");
		const finalVerify = workflow.indexOf("- name: Re-verify platform updater artifacts after packaged E2E");
		const upload = workflow.indexOf("- name: Upload updater artifacts");
		expect(initialVerify).toBeLessThan(packagedE2e);
		expect(packagedE2e).toBeLessThan(finalVerify);
		expect(finalVerify).toBeLessThan(upload);
	});

	it("checks every published desktop platform in the candidate workflows", () => {
		const packagedPlatforms = parse(packagedWorkflow).jobs.smoke.strategy.matrix.include;
		const releasePlatforms = jobs.build.strategy.matrix.include.map((entry) => entry.platform).sort();
		expect(packagedPlatforms.map((entry) => entry.platform.toLowerCase()).sort()).toEqual(releasePlatforms);
		const quality = parse(readFileSync(join(import.meta.dirname, "../../.github/workflows/quality.yml"), "utf8"));
		expect(quality.jobs["unit-tests"].strategy.matrix.os.toSorted()).toEqual(["ubuntu-latest", "windows-latest"]);
		expect(packagedPlatforms.map((entry) => entry.runner).sort()).toEqual(["ubuntu-latest", "windows-latest"]);
		expect(packagedWorkflow).toContain("bun run test:e2e:packaged");
		expect(packagedWorkflow).toContain("xvfb-run --auto-servernum");
	});

	it("installs Linux bubblewrap build dependencies in packaged and release builds", () => {
		for (const workflowSource of [packagedWorkflow, workflow]) {
			expect(workflowSource).toContain("Install Linux packaging dependencies");
			expect(workflowSource).toContain("if: runner.os == 'Linux'");
			expect(workflowSource).toContain("build-essential libcap-dev meson ninja-build pkg-config xz-utils");
		}
	});

	it("builds, verifies, installs, and uploads all Linux release formats", () => {
		expect(workflow).toContain("command: dist:linux");
		expect(workflow).toContain("verify: verify:updates:linux:release");
		expect(workflow).toContain("pkg-config xz-utils rpm");
		expect(workflow).toContain("Verify native Linux package installation");
		expect(workflow).toContain("ubuntu:24.04");
		expect(workflow).toContain("fedora:latest");
		expect(workflow).toContain("dnf install --assumeyes --nogpgcheck");
		expect(workflow).toContain("test -x /opt/567-agent/567-agent");
		expect(workflow).toContain('test "$(cat /opt/567-agent/resources/package-type)" = "deb"');
		expect(workflow).toContain('test "$(cat /opt/567-agent/resources/package-type)" = "rpm"');
		expect(workflow).toContain("test -f /usr/share/applications/567-agent.desktop");
		expect(workflow).toContain("apps/desktop/release/*.AppImage");
		expect(workflow).toContain("apps/desktop/release/*.deb");
		expect(workflow).toContain("apps/desktop/release/*.rpm");
	});

	it("keeps pull-request Linux packaging on the AppImage smoke target", () => {
		expect(packagedWorkflow).toContain("command: dist:linux:test");
		const desktopPackage = JSON.parse(
			readFileSync(join(import.meta.dirname, "../../apps/desktop/package.json"), "utf8"),
		);
		expect(desktopPackage.scripts["dist:linux:test"]).toContain("dist:linux:appimage");
	});

	it("builds, verifies, and uploads the Windows installer, MSI, and portable ZIP", () => {
		expect(workflow).toContain("command: dist:win");
		expect(workflow).toContain("verify: verify:updates:windows");
		expect(workflow).toContain("Verify Windows installer and packages");
		expect(workflow).toContain("run: bun run verify:packages:windows");
		expect(workflow).toContain("apps/desktop/release/*.exe");
		expect(workflow).toContain("apps/desktop/release/*.msi");
		expect(workflow).toContain("apps/desktop/release/*.zip");

		const desktopPackage = JSON.parse(
			readFileSync(join(import.meta.dirname, "../../apps/desktop/package.json"), "utf8"),
		);
		expect(desktopPackage.scripts["dist:win"]).toBe("bun run package:win");
		expect(desktopPackage.scripts["package:win"]).toMatch(/--platform win$/);
	});

	it("keeps the manual all-platform builder artifact-only", () => {
		const tagReleaseJobs = parse(tagReleaseWorkflow).jobs;
		const windows = tagReleaseJobs["build-desktop"].strategy.matrix.include.find((entry) => entry.platform === "win");
		expect(windows.command).toBe("package:win");
		for (const extension of ["*.exe", "*.blockmap", "*.msi", "*.zip", "latest.yml"]) {
			expect(windows.artifact_path).toContain(`apps/desktop/release/${extension}`);
		}
		expect(tagReleaseWorkflow).toContain("Install Inno Setup");
		expect(tagReleaseWorkflow).toContain("choco install innosetup --yes --no-progress");
		expect(tagReleaseWorkflow).toContain("Verify Windows installer and portable package");
		expect(tagReleaseWorkflow).toContain("bun run verify:updates:windows");
		expect(tagReleaseWorkflow).toContain("bun run verify:packages:windows");
		expect(tagReleaseWorkflow).not.toContain("push:");
		expect(tagReleaseWorkflow).not.toContain("softprops/action-gh-release");
		expect(tagReleaseWorkflow).toContain("actions/upload-artifact@v4");
	});

	it("keeps manual Linux package artifacts available without publishing a Release", () => {
		const tagReleaseJobs = parse(tagReleaseWorkflow).jobs;
		const linux = tagReleaseJobs["build-desktop"].strategy.matrix.include.find((entry) => entry.platform === "linux");
		expect(linux.command).toBe("package:linux");
		for (const extension of ["*.AppImage", "*.blockmap", "*.deb", "*.rpm", "latest-linux.yml"]) {
			expect(linux.artifact_path).toContain(`apps/desktop/release/${extension}`);
		}
	});

	it("keeps pull-request Windows packaging on the unpacked smoke target", () => {
		expect(packagedWorkflow).toContain("build-command: pack:win:test");
		const desktopPackage = JSON.parse(
			readFileSync(join(import.meta.dirname, "../../apps/desktop/package.json"), "utf8"),
		);
		expect(desktopPackage.scripts["pack:win:test"]).toContain("pack:win");
	});

	it("installs the Electron audio runtime required by Ubuntu 24.04", () => {
		const packagedSmokeJob = packagedWorkflow.split("\n  smoke:\n")[1];
		const releaseBuildJob = workflow.split("\n  build:\n")[1]?.split("\n  publish-github:\n")[0];
		for (const jobSource of [packagedSmokeJob, releaseBuildJob]) {
			expect(jobSource).toBeDefined();
			expect(jobSource).toContain("Install Linux Electron runtime dependencies");
			expect(jobSource).toContain("libasound2t64");
		}
	});

	it("installs the IM gateway Go toolchain from its module declaration", () => {
		const packagedSmokeJob = packagedWorkflow.split("\n  smoke:\n")[1];
		const releaseBuildJob = workflow.split("\n  build:\n")[1]?.split("\n  publish-github:\n")[0];
		for (const jobSource of [packagedSmokeJob, releaseBuildJob]) {
			expect(jobSource).toBeDefined();
			expect(jobSource).toContain("Set up Go for IM gateway");
			expect(jobSource).toContain("uses: actions/setup-go@v5");
			expect(jobSource).toContain("go-version-file: apps/im-gateway/go.mod");
			expect(jobSource).toContain("cache-dependency-path: apps/im-gateway/go.sum");
		}
	});

	it("uses the same publish jobs for dispatched test/stable releases", () => {
		expect(workflow).toContain("build_version:");
		expect(workflow).toContain("should-publish: $" + "{{ steps.config.outputs.should_publish }}");
		expect(workflow).toContain("needs.prepare.outputs.should-publish == 'true'");
		expect(workflow).toContain("'desktop-test'");
		expect(workflow).toContain("environment: $" + "{{");
		expect(workflow).toContain("'desktop-production' }}");
		expect(workflow).toContain("OUTPUT_BUILD_VERSION");
		expect(workflow).toContain("needs.prepare.outputs.should-publish == 'true'");
		expect(workflow).toContain('--target "' + "$" + '{GITHUB_SHA}"');
	});

	// im-gateway 的 sidecar 由 prepare-pack.js 交叉编译进发布包，但它的 Go 测试
	// 既不在 `bun run check` 里，im-gateway.yml 也不 gate 本流水线。少了这道门禁，
	// 测试失败的 sidecar 会被静默打包发布。
	it("gates the release on the IM gateway Go tests", () => {
		const qualityJob = workflow.slice(workflow.indexOf("\n  quality:"), workflow.indexOf("\n  build:"));
		expect(qualityJob).toContain("go test ./...");
		expect(qualityJob).toContain("working-directory: apps/im-gateway");
		expect(qualityJob).toContain("go-version-file: apps/im-gateway/go.mod");
	});

	it("release matrix only builds Windows and Linux, with Android in the same publisher", () => {
		const platforms = jobs.build.strategy.matrix.include.map((entry) => entry.platform).sort();
		expect(platforms).toEqual(["linux", "windows"]);
		expect(jobs.android.steps.some((step) => step.uses === "actions/upload-artifact@v4")).toBe(true);
		expect(jobs["publish-github"].needs).toContain("android");
		expect(workflow).not.toContain("macos-15");
		expect(workflow).not.toContain("MACOS_CERTIFICATE_P12_BASE64");
	});

	it("publishes manually dispatched releases through one version-release publisher", () => {
		expect(parse(workflow).on.push.tags).toEqual(["v*"]);
		expect(workflow).toContain("workflow_dispatch:");
		expect(workflow).toContain("group: desktop-release-");
		expect(workflow).toContain("name: publish GitHub Release");
		expect(tagReleaseWorkflow).not.toContain("push:");
		expect(tagReleaseWorkflow).not.toContain("softprops/action-gh-release");
	});

	// R2 是更新源，GitHub Release 是对外的下载入口和版本说明归档。早先两个发布 job
	// 按 release_target 互斥，商业版发版在 GitHub 上什么都看不到。
	it("publishes a GitHub Release alongside R2 for every non-test channel", () => {
		expect(workflow).toContain("  publish-github:");
		expect(workflow).toContain("needs.prepare.outputs.channel != 'test'");
		expect(workflow).not.toContain("needs.prepare.outputs.release_target != 'r2'");
	});

	it("uses the versioned release note as the GitHub Release body", () => {
		expect(workflow).toContain("node scripts/release/release-notes.mjs --check");
		expect(workflow).toContain('--notes-file "' + "$" + '{NOTES_FILE}"');
		expect(workflow).not.toContain("--generate-notes");
		// 正文缺失要在质量阶段就失败，而不是等平台矩阵签名公证跑完。
		const qualityJob = workflow.slice(workflow.indexOf("\n  quality:"), workflow.indexOf("\n  build:"));
		expect(qualityJob).toContain("node scripts/release/release-notes.mjs --check");
	});

	it("provides an isolated test-channel workflow for real install and restart upgrades", () => {
		expect(upgradeWorkflow).toContain("baseline_version:");
		expect(upgradeWorkflow).toContain("candidate_version:");
		expect(upgradeWorkflow).toContain("environment: desktop-test");
		expect(upgradeWorkflow).toContain("bun run test:e2e:upgrade");
		expect(upgradeWorkflow).toContain("xvfb-run --auto-servernum");
		expect(upgradeWorkflow).toContain("upgrade-e2e-diagnostics");
		expect(upgradeWorkflow).toContain("/567-agent-upgrade-e2e-*/desktop.log");
		expect(upgradeWorkflow).toContain("/567-agent-upgrade-e2e-*/home/desktop-upgrade-e2e.json");
	});
});

describe("candidate diagnostics", () => {
	it("validates metadata before release or quality builds", () => {
		for (const steps of [
			jobs.prepare.steps,
			parse(readFileSync(join(import.meta.dirname, "../../.github/workflows/quality.yml"), "utf8")).jobs[
				"check-and-test"
			].steps,
		]) {
			const at = steps.findIndex((step) => step.run === "node scripts/release/candidate-metadata.mjs");
			expect(at).toBeGreaterThanOrEqual(0);
			expect(at).toBeLessThan(3);
		}
	});
	it("always retains Android reports and uploads Node reports without a recursive workspace scan", () => {
		const mobile = parse(readFileSync(join(import.meta.dirname, "../../.github/workflows/mobile.yml"), "utf8"));
		const report = mobile.jobs["build-test"].steps.find((step) => step.name === "Upload Android test reports");
		expect(report.if).toBe("always()");
		expect(report.with.path).toContain("build/test-results/**/*.xml");
		expect(report.with["retention-days"]).toBe(7);
		const quality = parse(readFileSync(join(import.meta.dirname, "../../.github/workflows/quality.yml"), "utf8"));
		for (const definition of [quality, parse(workflow)]) {
			expect(definition.env.AGENT567_TEST_REPORT_DIR).toBe(`\${{ github.workspace }}/.test-reports`);
		}
		for (const job of [quality.jobs["check-and-test"], quality.jobs["unit-tests"], jobs.quality]) {
			const step = job.steps.find((step) => step.with?.path?.includes(".test-reports"));
			expect(step.if).toBe("always()");
			expect(step.with.path.trim().split("\n")).toEqual([".test-reports/*.xml", ".turbo/runs/*.json"]);
			expect(step.with["include-hidden-files"]).toBe(true);
		}
		const native = parse(packagedWorkflow).jobs["remote-native"];
		for (const step of native.steps.filter((step) => step.run?.includes("| tee")))
			expect(step.run).toContain("set -o pipefail");
	});
});
