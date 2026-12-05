import { describe, expect, it } from "vitest";
import { parsePackagedAgentCliCommand } from "./packaged-agent-cli-command.js";

describe("packaged external-agent CLI dispatch", () => {
	it("forwards agents commands from the packaged app launcher", () => {
		expect(
			parsePackagedAgentCliCommand(
				["/opt/567-agent/567-agent", "agents", "run", "antigravity", "--prompt", "审查桥接"],
				true,
			),
		).toEqual(["agents", "run", "antigravity", "--prompt", "审查桥接"]);
	});

	it("does not turn development launches or GUI actions into bridge commands", () => {
		expect(parsePackagedAgentCliCommand(["electron", "main.ts", "agents", "clients"], false)).toBeNull();
		expect(parsePackagedAgentCliCommand(["/opt/567-agent/567-agent", "action", "search", "model"], true)).toBeNull();
	});
});
