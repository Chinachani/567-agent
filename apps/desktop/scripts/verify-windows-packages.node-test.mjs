import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { windowsSupplementalArtifactNames } from "./windows-packaging-contract.mjs";
import {
	readExpectedWindowsVersion,
	verifyExtractedWindowsLayout,
	windowsMsiInstallArguments,
} from "./verify-windows-packages.mjs";

async function createLayout(root, version) {
	const versionDir = join(root, "versions", version);
	await mkdir(join(versionDir, "resources"), { recursive: true });
	await Promise.all([
		writeFile(join(root, "567-Agent.exe"), "launcher"),
		writeFile(join(root, "current.json"), `${JSON.stringify({ version })}\n`),
		writeFile(join(versionDir, "567-Agent.exe"), "application"),
		writeFile(join(versionDir, "resources", "app.asar"), "archive"),
	]);
}

test("Windows portable package name is stable and versioned", () => {
	assert.deepEqual(windowsSupplementalArtifactNames("1.2.3"), [
		"567-Agent-1.2.3-win-x64.msi",
		"567-Agent-1.2.3-win-x64.zip",
	]);
});

test("Windows package inspection accepts the versioned launcher layout at any extraction depth", async () => {
	const root = await mkdtemp(join(tmpdir(), "567-agent-windows-package-layout-"));
	try {
		for (const folder of ["567 Agent", "Vetta"]) {
			const layoutRoot = join(root, "Program Files", folder);
			await createLayout(layoutRoot, "1.2.3");
			assert.equal(await verifyExtractedWindowsLayout(root, "1.2.3"), layoutRoot);
			await rm(layoutRoot, { recursive: true });
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Windows package inspection rejects an incomplete or wrong-version layout", async () => {
	const root = await mkdtemp(join(tmpdir(), "567-agent-windows-package-layout-"));
	try {
		await createLayout(root, "1.2.2");
		await assert.rejects(
			() => verifyExtractedWindowsLayout(root, "1.2.3"),
			/expected one complete 1\.2\.3 layout/,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Windows package verification uses the Inno update manifest version", async () => {
	const releaseDir = await mkdtemp(join(tmpdir(), "567-agent-windows-packages-"));
	try {
		await writeFile(join(releaseDir, "latest.yml"), "version: 9.8.7\n");
		assert.equal(await readExpectedWindowsVersion(releaseDir), "9.8.7");
	} finally {
		await rm(releaseDir, { recursive: true, force: true });
	}
});

test("Windows MSI verification silently installs into the inspected application folder", () => {
	const args = windowsMsiInstallArguments("567-Agent.msi", "C:\\temp\\msi", "C:\\temp\\install.log");
	assert.deepEqual(args, [
		"/i",
		"567-Agent.msi",
		"/qn",
		"/norestart",
		"ALLUSERS=1",
		"APPLICATIONFOLDER=C:\\temp\\msi",
		"/L*V",
		"C:\\temp\\install.log",
	]);
	assert.equal(args.some((argument) => argument.startsWith("INSTALLDIR=")), false);
});
