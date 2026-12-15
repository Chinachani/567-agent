import assert from "node:assert/strict";
import test from "node:test";
import { createLinuxCliLauncher } from "./linux-cli-launcher.mjs";

test("Linux launcher sends agents commands to the standalone CLI before Electron", () => {
	const launcher = createLinuxCliLauncher({
		cliRelativePath: "resources/cli-app/bin/linux-x64/567-agent",
	});

	assert.match(launcher, /readlink -f -- "\$0"/);
	assert.match(launcher, /\[ "\$\{1-\}" = "agents" \]/);
	assert.match(launcher, /resources\/cli-app\/bin\/linux-x64\/567-agent/);
	assert.match(launcher, /if \[ "\$\{AGENT567_ENABLE_GPU-\}" != "1" \]/);
	assert.match(launcher, /set -- --disable-gpu "\$@"/);
	assert.match(launcher, /exec "\$ROOT_DIR\/567-agent-gui" "\$@"/);
});

test("Linux launcher rejects paths outside packaged resources", () => {
	assert.throws(
		() => createLinuxCliLauncher({ cliRelativePath: "/tmp/567-agent" }),
		/resources-relative/,
	);
});
