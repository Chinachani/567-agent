import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCodingAgentNodePathPolicy } from "../../src/host/tool-environment/node/node-path-policy.js";
import { createCodingAgentEditPathPolicy } from "../../src/tool-policy/path/edit-path-policy.js";
import { createCodingAgentWritePathPolicy } from "../../src/tool-policy/path/write-path-policy.js";

describe("Coding Agent path policies", () => {
	const edit = createCodingAgentEditPathPolicy({
		isProtectedSkillPath: (path) => path.startsWith("protected:"),
		isKnowledgeWikiPath: (path) => path.startsWith("wiki:"),
	});
	const write = createCodingAgentWritePathPolicy({
		isProtectedSkillPath: (path) => path.startsWith("protected:"),
		isKnowledgeWikiPath: (path) => path.startsWith("wiki:"),
	});

	it("rejects paths classified as protected Skill resources", () => {
		const absolutePath = "protected:/skills/example/SKILL.md";
		expect(edit.getRejectionReason(absolutePath)).toContain("inside a skill directory");
		expect(write.getRejectionReason(absolutePath)).toContain("inside a skill directory");
	});

	it("rejects paths classified as managed Knowledge Wiki content", () => {
		const wikiPath = "wiki:/knowledge/page.md";
		expect(edit.getRejectionReason(wikiPath)).toContain("managed exclusively by kb_write_page");
		expect(write.getRejectionReason(wikiPath)).toContain("managed exclusively by the kb_write_page tool");
	});

	it("allows paths that the Host does not classify as protected", () => {
		expect(edit.getRejectionReason("workspace:/src/file.ts")).toBeUndefined();
		expect(write.getRejectionReason("workspace:/src/file.ts")).toBeUndefined();
	});

	it.each([".567agent", ".vetta"])("protects existing %s skills while allowing new entries", (directory) => {
		const cwd = mkdtempSync(join(tmpdir(), "567-skill-policy-"));
		try {
			const root = join(cwd, directory, "skills");
			mkdirSync(join(root, "installed"), { recursive: true });
			const { boundaries, protectedCommandDirectories } = createCodingAgentNodePathPolicy(cwd);
			const installed = join(root, "installed", "SKILL.md");
			expect(createCodingAgentEditPathPolicy(boundaries).getRejectionReason(installed)).toContain("skill directory");
			expect(createCodingAgentWritePathPolicy(boundaries).getRejectionReason(installed)).toContain(
				"skill directory",
			);
			expect(protectedCommandDirectories).toContain(root);
			expect(boundaries.isProtectedSkillPath(join(root, "new", "SKILL.md"))).toBe(false);
			expect(boundaries.isProtectedSkillPath(join(cwd, directory, "skills-backup", "SKILL.md"))).toBe(false);
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});
});
