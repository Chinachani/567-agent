import { describe, expect, it } from "vitest";
import { captureContentProjectHistorySnapshot, createContentProjectHistoryState } from "../src/project/history";
import { parseStoredContentProjectHistory } from "../src/project/history-repository";
import { migrateContentProjectDocument } from "../src/project/migrate-project";
import { createContentProject } from "../src/project/types";

describe("content project history repository", () => {
	it("parses a valid project-scoped history document", () => {
		const project = createContentProject("C:/project");
		const present = captureContentProjectHistorySnapshot(project);

		expect(
			parseStoredContentProjectHistory(
				{
					schemaVersion: 1,
					projectId: project.projectId,
					present,
					history: createContentProjectHistoryState(),
				},
				project.projectId,
			),
		).toMatchObject({ projectId: project.projectId, history: { past: [], future: [] } });
	});

	it("loads a legacy workflow with its undo and redo frames and rejects unknown formats", () => {
		const project = createContentProject("C:/project");
		const snapshot = captureContentProjectHistorySnapshot(project);
		const present = { ...snapshot, format: "vetta.content-workflow" };
		const frame = {
			id: "edit", createdAt: project.updatedAt, origin: "ui",
			action: { kind: "workflow.edit", count: 1 }, snapshot: present,
		};
		const stored = {
			schemaVersion: 1, projectId: project.projectId, present,
			history: { past: [frame], future: [frame] },
		};
		const restored = parseStoredContentProjectHistory(stored, project.projectId);
		expect(restored?.present).toEqual(snapshot);
		expect(restored?.history.past[0]?.snapshot).toEqual(snapshot);
		expect(restored?.history.future[0]?.snapshot).toEqual(snapshot);
		expect(migrateContentProjectDocument(present, null, project.cwd)?.project.projectId).toBe(project.projectId);
		const invalid = { ...present, format: "unknown" };
		expect(migrateContentProjectDocument(invalid, null, project.cwd)).toBeNull();
		expect(parseStoredContentProjectHistory({ ...stored, present: invalid }, project.projectId)).toBeNull();
	});

	it("rejects another project's or malformed history", () => {
		const project = createContentProject("C:/project");
		const present = captureContentProjectHistorySnapshot(project);

		expect(
			parseStoredContentProjectHistory(
				{
					schemaVersion: 1,
					projectId: project.projectId,
					present,
					history: { past: [], future: [] },
				},
				"another-project",
			),
		).toBeNull();
		expect(parseStoredContentProjectHistory({ schemaVersion: 1 }, project.projectId)).toBeNull();
	});
});
