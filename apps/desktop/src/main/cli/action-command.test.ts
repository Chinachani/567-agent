import { describe, expect, it } from "vitest";
import { parseActionCliCommand } from "./action-command.js";

describe("Desktop App Action CLI arguments", () => {
	it("accepts --query and --data compatibility aliases", () => {
		expect(parseActionCliCommand(["567-Agent.exe", "action", "search", "--query", "skill marketplace"])).toEqual({
			type: "search",
			query: "skill marketplace",
		});
		expect(
			parseActionCliCommand([
				"567-Agent.exe",
				"action",
				"run",
				"marketplace.search",
				"--data",
				'{"query":"teardown"}',
			]),
		).toEqual({
			type: "run",
			actionId: "marketplace.search",
			input: { query: "teardown" },
		});
	});

	it("keeps positional forms and rejects duplicate input", () => {
		expect(parseActionCliCommand(["action", "search", "skill marketplace"])).toEqual({
			type: "search",
			query: "skill marketplace",
		});
		expect(parseActionCliCommand(["action", "run", "marketplace.search", "{}", "--data", "{}"])).toMatchObject({
			type: "error",
			code: "ARGUMENT_ERROR",
			exitCode: 2,
		});
	});
});
