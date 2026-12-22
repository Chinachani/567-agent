import { describe, expect, it } from "vitest";
import { isAgentPathWithin, sameAgentPath } from "../src/agent-path.js";

describe("agent path boundaries", () => {
	it("accepts project files and normalizes file URLs", () => {
		expect(isAgentPathWithin("/work/project", "src/index.ts")).toBe(true);
		expect(isAgentPathWithin("/work/project", "file:///work/project/src/index.ts")).toBe(true);
		expect(sameAgentPath("file:///work/project/", "/work/project")).toBe(true);
	});

	it("handles Windows drives and UNC independently of the host OS", () => {
		expect(isAgentPathWithin("C:/Work/Project", "src/index.ts")).toBe(true);
		expect(sameAgentPath("file:///C:/Work/Project/", "c:/work/project")).toBe(true);
		expect(sameAgentPath("file://server/share/project", "//server/share/project")).toBe(true);
		expect(isAgentPathWithin("C:/Work/Project", "../secret.txt")).toBe(false);
		expect(isAgentPathWithin("C:/Work/Project", "D:/Work/Project/a.ts")).toBe(false);
		expect(isAgentPathWithin("C:/Work/Project", "C:/Work/Project-other/a.ts")).toBe(false);
		expect(isAgentPathWithin("/work/project", "C:/Work/Project/a.ts")).toBe(false);
		expect(isAgentPathWithin("/work/project", "file:///C:/work/project/a.ts")).toBe(false);
		expect(sameAgentPath("/work/Project", "/work/project")).toBe(false);
		expect(sameAgentPath("file:///work/project", "C:/work/project")).toBe(false);
	});

	it("rejects traversal and sibling prefixes", () => {
		expect(isAgentPathWithin("/work/project", "../secrets.txt")).toBe(false);
		expect(isAgentPathWithin("/work/project", "/work/project-other/notes.txt")).toBe(false);
		expect(isAgentPathWithin("/work/project", "/work/project/../secrets.txt")).toBe(false);
	});
});
