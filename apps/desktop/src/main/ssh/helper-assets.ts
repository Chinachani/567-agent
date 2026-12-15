import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SshHelperTarget } from "@567agent/ssh-transport";

/**
 * 远端 helper 二进制在本机的位置。
 *
 * 打包后随应用分发在 `Resources/ssh-helper/<os>-<arch>/`；开发态用
 * `apps/ssh-helper` 里 `make cross-build` 的产物。哪个都没有就返回 undefined——helper 是
 * 可选加速，缺了它远程项目照常走 `ssh exec`，不该因此报错。
 */
export function resolveSshHelperBinary(
	target: SshHelperTarget,
	environment: { readonly resourcesPath?: string; readonly cwd: string; readonly override?: string } = {
		resourcesPath: (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
		cwd: process.cwd(),
		override: process.env.AGENT567_SSH_HELPER_DIR || process.env.VETTA_SSH_HELPER_DIR,
	},
): string | undefined {
	const roots = [
		environment.override,
		environment.resourcesPath ? join(environment.resourcesPath, "ssh-helper") : undefined,
		// dev：主进程的 cwd 是 apps/desktop，也可能是仓库根。
		resolve(environment.cwd, "../ssh-helper/dist"),
		resolve(environment.cwd, "apps/ssh-helper/dist"),
	];
	for (const root of roots) {
		if (!root) continue;
		for (const name of ["567-agent-ssh-helper", "vetta-ssh-helper"]) {
			const path = join(root, `${target.os}-${target.arch}`, name);
			if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
		}
	}
	return undefined;
}
