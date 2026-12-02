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

	it("includes the official user-level OpenCode installation directory", () => {
		const paths = agentCliFallbacks("opencode");
		expect(paths.some((path) => path.endsWith("/.opencode/bin/opencode"))).toBe(true);
		expect(paths.some((path) => path.endsWith("/.local/share/mise/shims/opencode"))).toBe(true);
		expect(paths.some((path) => path.endsWith("/.cargo/bin/opencode"))).toBe(true);
	});

	it("includes current and legacy Antigravity installation paths", () => {
		const paths = agentCliFallbacks("agy");
		expect(paths.some((path) => path.endsWith("/.local/bin/agy"))).toBe(true);
		expect(paths.some((path) => path.endsWith("/.gemini/antigravity-cli/bin/agy"))).toBe(true);
		expect(paths.some((path) => path.endsWith("/.local/bin/antigravity"))).toBe(false);
	});
});
