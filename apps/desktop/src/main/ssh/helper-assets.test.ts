import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveSshHelperBinary } from "./helper-assets.js";

function createBinary(root: string, ...segments: string[]): string {
	const path = join(root, ...segments, "567-agent-ssh-helper");
	mkdirSync(join(root, ...segments), { recursive: true });
	writeFileSync(path, "");
	return path;
}

describe("远端 helper 二进制的定位", () => {
	const target = { os: "linux", arch: "arm64" } as const;
	const directories: string[] = [];
	function temporaryDirectory() {
		const path = mkdtempSync(join(tmpdir(), "567-ssh-assets-"));
		directories.push(path);
		return path;
	}
	afterEach(() => {
		vi.unstubAllEnvs();
		for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
	});

	it("打包后从应用资源目录取对应平台的那一份", () => {
		const resources = temporaryDirectory();
		const expected = createBinary(resources, "ssh-helper", "linux-arm64");
		createBinary(resources, "ssh-helper", "linux-amd64");
		expect(resolveSshHelperBinary(target, { resourcesPath: resources, cwd: "/nowhere" })).toBe(expected);
	});

	it("兼容旧版安装包和覆盖目录，同一目录内优先使用新文件名", () => {
		const resources = temporaryDirectory();
		const override = join(resources, "ssh-helper");
		const current = createBinary(override, "linux-arm64");
		const legacy = join(override, "linux-arm64", "vetta-ssh-helper");
		renameSync(current, legacy);
		expect(resolveSshHelperBinary(target, { resourcesPath: resources, cwd: resources })).toBe(legacy);
		vi.stubEnv("AGENT567_SSH_HELPER_DIR", undefined);
		vi.stubEnv("VETTA_SSH_HELPER_DIR", override);
		expect(resolveSshHelperBinary(target)).toBe(legacy);
		createBinary(override, "linux-arm64");
		expect(resolveSshHelperBinary(target)).toBe(current);
		const preferred = temporaryDirectory();
		vi.stubEnv("AGENT567_SSH_HELPER_DIR", preferred);
		const expected = createBinary(preferred, "linux-arm64");
		expect(resolveSshHelperBinary(target)).toBe(expected);
	});

	it("开发态回落到 apps/ssh-helper 的交叉编译产物", () => {
		const repo = temporaryDirectory();
		const expected = createBinary(repo, "apps", "ssh-helper", "dist", "linux-arm64");
		mkdirSync(join(repo, "apps", "desktop"), { recursive: true });
		expect(resolveSshHelperBinary(target, { cwd: join(repo, "apps", "desktop") })).toBe(expected);
		expect(resolveSshHelperBinary(target, { cwd: repo })).toBe(expected);
	});

	it("没有这个平台的构建时返回 undefined，由调用方降级", () => {
		expect(resolveSshHelperBinary(target, { cwd: temporaryDirectory() })).toBeUndefined();
	});
});
