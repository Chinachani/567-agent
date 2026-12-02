import { describe, expect, it } from "vitest";
import { parseActionCommand } from "../src/action-command.js";

describe("CLI App Action arguments", () => {
	it("accepts positional and --query marketplace searches", () => {
		expect(parseActionCommand(["action", "search", "skill marketplace"])).toEqual({
			type: "search",
			query: "skill marketplace",
		});
		expect(parseActionCommand(["action", "search", "--query", "skill marketplace"])).toEqual({
			type: "search",
			query: "skill marketplace",
		});
	});

	it("accepts positional JSON and --data input for action run", () => {
		const expected = { type: "run", actionId: "marketplace.search", input: { query: "teardown", type: "skill" } };
		expect(parseActionCommand(["action", "run", "marketplace.search", JSON.stringify(expected.input)])).toEqual(
			expected,
		);
		expect(
			parseActionCommand(["action", "run", "marketplace.search", "--data", JSON.stringify(expected.input)]),
		).toEqual(expected);
	});

	it("rejects duplicate query and JSON input values with actionable errors", () => {
		expect(parseActionCommand(["action", "search", "first", "--query", "second"])).toMatchObject({
			type: "error",
			code: "ARGUMENT_ERROR",
		});
		expect(parseActionCommand(["action", "run", "marketplace.search", "{}", "--data", "{}"])).toMatchObject({
			type: "error",
			code: "ARGUMENT_ERROR",
		});
	});
});
