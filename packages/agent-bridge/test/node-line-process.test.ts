import { delimiter, dirname } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { spawnAgentLineProcess } from "../src/node/node-line-process.js";

afterEach(() => vi.unstubAllEnvs());

it("passes explicit child environment values and retains the parent's other values", async () => {
	vi.stubEnv("AGENT567_TEST_CHILD_OVERRIDE", "parent");
	vi.stubEnv("AGENT567_TEST_CHILD_INHERIT", "inherited");
	const child = spawnAgentLineProcess(
		{
			command: process.execPath,
			cwd: process.cwd(),
			args: [
				"-e",
				"process.stdin.once('data', () => console.log(JSON.stringify([process.env.AGENT567_TEST_CHILD_OVERRIDE, process.env.AGENT567_TEST_CHILD_INHERIT])))",
			],
			env: { AGENT567_TEST_CHILD_OVERRIDE: "child" },
		},
		[],
	);
	try {
		const output = new Promise<string>((resolve) => child.onLine(resolve));
		await child.writeLine("read");
		expect(JSON.parse(await output)).toEqual(["child", "inherited"]);
	} finally {
		await child.close();
	}
});

it("adds the discovered CLI directory to the child tool environment", async () => {
	vi.stubEnv("PATH", "/tmp/agent567-parent-bin");
	const child = spawnAgentLineProcess(
		{
			command: process.execPath,
			cwd: process.cwd(),
			args: ["-e", "console.log(process.env.PATH)"],
		},
		[],
	);
	try {
		const output = new Promise<string>((resolve) => child.onLine(resolve));
		const path = await output;
		expect(path.split(delimiter)).toEqual([dirname(process.execPath), "/tmp/agent567-parent-bin"]);
	} finally {
		await child.close();
	}
});
