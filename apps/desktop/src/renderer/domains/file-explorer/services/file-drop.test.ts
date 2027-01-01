import { describe, expect, it } from "vitest";
import { isProjectInternalDrop, movablePaths } from "./file-drop";

describe("isProjectInternalDrop", () => {
	it("recognizes files inside a project with mixed Windows separators and casing", () => {
		expect(
			isProjectInternalDrop(["C:\\Work\\Project\\src\\index.ts", "c:/work/project/README.md"], "C:\\work\\project"),
		).toBe(true);
	});

	it("rejects sibling and mixed external paths", () => {
		expect(isProjectInternalDrop(["/work/project-a/file.ts"], "/work/project")).toBe(false);
		expect(isProjectInternalDrop(["/work/project/file.ts", "/desktop/note.txt"], "/work/project")).toBe(false);
		expect(isProjectInternalDrop([], "/work/project")).toBe(false);
	});
});

it("filters repeats, same-folder drops and nested selections before a move", () => {
	expect(movablePaths(["C:/P/a", "C:/P/b"], "c:/p/", "C:/P")).toEqual([]);
	expect(movablePaths(["/p/docs/a", "/p/docs", "/p/docs", "/p/src/b"], "/p/dest", "/p")).toEqual([
		"/p/docs",
		"/p/src/b",
	]);
	expect(movablePaths(["/p/docs"], "/p/docs/sub", "/p")).toEqual([]);
	expect(movablePaths(["ssh://h/p/File"], "ssh://h/p/file", "ssh://h/p")).toEqual(["ssh://h/p/File"]);
	expect(movablePaths(["ssh://h/p/File"], "ssh://other/p", "ssh://h/p")).toEqual([]);
});
