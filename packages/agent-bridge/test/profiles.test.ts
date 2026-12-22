import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentProcess, listExternalAgentProfiles } from "../src/index.js";
import { agentCliFallbacks } from "../src/node/index.js";

describe("external agent profiles", () => {
	it("advertises the implemented local clients", () => {
		expect(listExternalAgentProfiles().map(({ id }) => id)).toEqual([
			"dsh",
			"pi",
			"codex",
			"claude",
			"opencode",
			"antigravity",
		]);
	});

	it("starts Pi with private session storage and rejects arbitrary resume paths", () => {
		const options = { client: "pi", cwd: "/work", piSessionDir: "/agent/pi" } as const;
		expect(buildAgentProcess(options)).toEqual({
			command: "pi",
			args: ["--mode", "rpc", "--session-dir", "/agent/pi"],
			cwd: "/work",
		});
		expect(() => buildAgentProcess({ ...options, resumeExternalSessionId: "../outside.jsonl" })).toThrow(
			"Invalid Pi session ID",
		);
	});

	it("uses a user-selected executable when one is configured", () => {
		expect(
			buildAgentProcess({ client: "opencode", cwd: "/work", executable: "/home/user/.opencode/bin/opencode" }),
		).toEqual({
			command: "/home/user/.opencode/bin/opencode",
			args: ["acp"],
			cwd: "/work",
		});
	});

	it("keeps the explicit Antigravity read-only review mode sandboxed", () => {
		expect(
			buildAgentProcess({
				client: "antigravity",
				cwd: "/work",
				sandboxAntigravity: true,
				readOnlyAntigravity: true,
			}),
		).toEqual({
			command: "agy",
			args: ["acp", "--sandbox", "--dangerously-skip-permissions"],
			cwd: "/work",
		});
	});

	it.skipIf(process.platform !== "linux")("discovers the bundled Codex even when the desktop PATH omits it", () => {
		expect(agentCliFallbacks("codex")).toContain("/usr/lib/chatgpt/resources/codex");
		expect(agentCliFallbacks("agy")).not.toContain("/usr/lib/chatgpt/resources/codex");
	});

	it.skipIf(process.platform !== "linux")("includes the OpenCode desktop CLI on Linux", () => {
		expect(agentCliFallbacks("opencode")).toEqual(
			expect.arrayContaining(["/opt/OpenCode/resources/opencode-cli", "/usr/share/opencode-rune/opencode-cli"]),
		);
	});

	it.skipIf(process.platform !== "darwin")("includes the OpenCode desktop CLI on macOS", () => {
		expect(agentCliFallbacks("opencode")).toEqual(
			expect.arrayContaining([
				"/Applications/OpenCode.app/Contents/Resources/opencode-cli",
				join(homedir(), "Applications", "OpenCode.app", "Contents", "Resources", "opencode-cli"),
			]),
		);
	});

	it.skipIf(process.platform !== "win32")("includes the OpenCode desktop CLI on Windows", () => {
		const localAppData = process.env.LOCALAPPDATA;
		if (!localAppData) return;
		expect(agentCliFallbacks("opencode")).toContain(
			join(localAppData, "Programs", "OpenCode", "resources", "opencode-cli.exe"),
		);
	});

	it("includes the official user-level OpenCode installation directory", () => {
		const paths = agentCliFallbacks("opencode");
		const home = homedir();
		expect(paths).toEqual(
			expect.arrayContaining([
				join(home, ".opencode", "bin", "opencode"),
				join(home, ".local", "share", "mise", "shims", "opencode"),
				join(home, ".cargo", "bin", "opencode"),
			]),
		);
	});

	it("includes current and legacy Antigravity installation paths", () => {
		const paths = agentCliFallbacks("agy");
		const home = homedir();
		expect(paths).toContain(join(home, ".local", "bin", "agy"));
		expect(paths).toContain(join(home, ".gemini", "antigravity-cli", "bin", "agy"));
		expect(paths).not.toContain(join(home, ".local", "bin", "antigravity"));
	});

	it.skipIf(process.platform !== "win32")("includes Windows executables and shims in CLI discovery", () => {
		const home = homedir();
		expect(agentCliFallbacks("opencode")).toContain(join(home, ".opencode", "bin", "opencode.exe"));
		expect(agentCliFallbacks("agy")).toContain(join(home, ".local", "bin", "agy.cmd"));
	});
});
