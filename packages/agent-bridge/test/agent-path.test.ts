import { describe, expect, it } from "vitest";
import { isAgentPathWithin, sameAgentPath } from "../src/agent-path.js";

describe("agent path boundaries", () => {
	it("accepts project files and normalizes file URLs", () => {
		expect(isAgentPathWithin("/work/project", "src/index.ts")).toBe(true);
		expect(isAgentPathWithin("/work/project", "file:///work/project/src/index.ts")).toBe(true);
		expect(sameAgentPath("file:///work/project/", "/work/project")).toBe(true);
	});

	it("rejects traversal and sibling prefixes", () => {
		expect(isAgentPathWithin("/work/project", "../secrets.txt")).toBe(false);
		expect(isAgentPathWithin("/work/project", "/work/project-other/notes.txt")).toBe(false);
		expect(isAgentPathWithin("/work/project", "/work/project/../secrets.txt")).toBe(false);
	});
});
