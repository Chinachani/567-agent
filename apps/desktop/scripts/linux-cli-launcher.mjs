import { access, chmod, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function createLinuxCliLauncher({ cliRelativePath, guiExecutable = "567-agent-gui" }) {
	if (typeof cliRelativePath !== "string" || !cliRelativePath.startsWith("resources/")) {
		throw new Error("Linux CLI launcher requires a resources-relative CLI path");
	}
	if (typeof guiExecutable !== "string" || !/^[A-Za-z0-9._-]+$/.test(guiExecutable)) {
		throw new Error("Linux CLI launcher requires a safe GUI executable name");
	}
	return `#!/usr/bin/env sh
set -eu
SCRIPT_PATH="$0"
if command -v readlink >/dev/null 2>&1; then
  REAL_SCRIPT_PATH="$(readlink -f -- "$0" 2>/dev/null || true)"
  if [ -n "$REAL_SCRIPT_PATH" ]; then SCRIPT_PATH="$REAL_SCRIPT_PATH"; fi
fi
ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$SCRIPT_PATH")" && pwd)"
if [ "\${1-}" = "agents" ]; then
  exec "$ROOT_DIR/${cliRelativePath}" "$@"
fi
if [ "\${AGENT567_ENABLE_GPU-}" != "1" ]; then
  set -- --disable-gpu "$@"
fi
exec "$ROOT_DIR/${guiExecutable}" "$@"
`;
}

export async function installLinuxCliLauncher({ appOutDir, cliPlatformTag }) {
	if (typeof appOutDir !== "string" || typeof cliPlatformTag !== "string" || !/^linux-(?:x64|arm64)$/.test(cliPlatformTag)) {
		throw new Error("Invalid Linux CLI launcher installation arguments");
	}
	const launcherPath = join(appOutDir, "567-agent");
	const guiPath = join(appOutDir, "567-agent-gui");
	try {
		await access(guiPath);
	} catch {
		await rename(launcherPath, guiPath);
	}
	const launcher = createLinuxCliLauncher({
		cliRelativePath: `resources/cli-app/bin/${cliPlatformTag}/567-agent`,
	});
	await writeFile(launcherPath, launcher, { mode: 0o755 });
	await chmod(launcherPath, 0o755);
	return { launcherPath, guiPath };
}
