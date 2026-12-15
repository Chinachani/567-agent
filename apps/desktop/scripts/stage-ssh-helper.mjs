import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// The remote architecture is independent of the Desktop installer platform.
const targets = ["darwin-arm64", "darwin-amd64", "linux-amd64", "linux-arm64"];
const binary = "567-agent-ssh-helper";

export function stageSshHelpers(stageDir) {
	const cwd = join(import.meta.dirname, "../../ssh-helper");
	const root = "ssh-helper";
	for (const target of targets) {
		const [os, arch] = target.split("-");
		const directory = join(stageDir, root, target);
		mkdirSync(directory, { recursive: true });
		execFileSync("go", ["build", "-trimpath", "-ldflags", "-s -w", "-o", join(directory, binary), `./cmd/${binary}`], {
			cwd,
			env: { ...process.env, CGO_ENABLED: "0", GOOS: os, GOARCH: arch },
			stdio: "inherit",
		});
	}
	return { from: root, to: root, filter: targets.map((target) => `${target}/${binary}`) };
}
