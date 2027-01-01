import { expect, it } from "vitest";
import type { ProjectCollaborationDocument, ProjectCollaborationTask } from "../../shared/project-collaboration.js";
import { createDefaultProjectCollaborationDocument } from "./store.js";
import {
	canRunCollaborationTask,
	completeCollaborationTask,
	consumeCollaborationTaskResult,
	endCollaborationWork,
} from "./task-state.js";
import { createProjectCollaborationTransfer, remapProjectCollaborationTransfer } from "./transfer.js";
import { validateDocument } from "./validation.js";

function step(id: string, fields: Partial<ProjectCollaborationTask> = {}): ProjectCollaborationTask {
	return {
		id,
		rootId: "run",
		requestKey: id,
		sourceSessionId: "owner",
		targetSessionId: "member",
		kind: "task",
		access: "read",
		objective: id,
		status: "queued",
		createdAt: 1,
		reviewRound: 0,
		...fields,
	};
}

function project(...tasks: ProjectCollaborationTask[]): ProjectCollaborationDocument {
	return validateDocument({ ...createDefaultProjectCollaborationDocument(), tasks });
}

it.each([3, 12])("settles all %i levels when the only leaf is skipped, regardless of storage order", (depth) => {
	const ancestors = Array.from({ length: depth - 1 }, (_, i) =>
		step(String(i), { status: "waiting", result: "draft", ...(i ? { parentId: String(i - 1) } : {}) }),
	);
	const leaf = step("leaf", { parentId: String(depth - 2) });
	const current = project(leaf, ...ancestors.reverse());
	const ended = validateDocument(endCollaborationWork(current, "skip", leaf.id, 7));
	expect(ended.tasks).toHaveLength(depth);
	expect(ended.tasks[0]).toMatchObject({ status: "cancelled", endReason: "skip", deliveredToSource: true });
	for (const task of ended.tasks.slice(1)) {
		expect(task).toMatchObject({ status: "interrupted", result: "draft", finishedAt: 7 });
	}
	expect(endCollaborationWork(ended, "skip", leaf.id, 8)).toBeUndefined();
});

it("keeps a shared ancestor waiting until the other branch's last queued result is consumed", () => {
	const current = project(
		step("root", { status: "waiting" }),
		step("left", { status: "waiting", parentId: "root" }),
		step("leaf", { parentId: "left" }),
		step("right", { status: "waiting", parentId: "root", targetSessionId: "owner" }),
		step("work", { status: "completed", parentId: "right", result: "saved", resultVersion: 1 }),
		step("report", { kind: "result", parentId: "work", targetSessionId: "owner" }),
	);
	const skipped = endCollaborationWork(current, "skip", "leaf", 2)!;
	expect(skipped.tasks[0].status).toBe("waiting");
	expect(skipped.tasks[1].status).toBe("interrupted");
	expect(consumeCollaborationTaskResult(skipped, "work", 0, 3)).toBe(skipped);
	const ended = validateDocument(consumeCollaborationTaskResult(skipped, "work", 1, 4));
	expect(ended.tasks[5].status).toBe("cancelled");
	expect(ended.tasks[3]).toMatchObject({ status: "interrupted", finishedAt: 4 });
	expect(ended.tasks[0]).toMatchObject({ status: "interrupted", finishedAt: 4 });
	expect(ended.tasks[1].finishedAt).toBe(2);
});

it("keeps a merged notification live until the final sibling result is read", () => {
	const current = project(
		step("parent", { status: "waiting", targetSessionId: "owner" }),
		step("first", { status: "completed", parentId: "parent", result: "one" }),
		step("second", { status: "completed", parentId: "parent", result: "two" }),
		step("report", { kind: "result", parentId: "second", targetSessionId: "owner" }),
	);
	const partial = consumeCollaborationTaskResult(current, "second", 0, 2);
	expect(partial.tasks[0].status).toBe("waiting");
	expect(partial.tasks[3]).toMatchObject({ status: "queued", parentId: "first" });
	const done = consumeCollaborationTaskResult(partial, "first", 0, 3);
	expect(done.tasks[0]).toMatchObject({ status: "interrupted", finishedAt: 3 });
	expect(done.tasks[3].status).toBe("cancelled");
});

it("stops propagation at missing parents and rejects cyclic and duplicate task records", () => {
	const orphan = step("orphan", { status: "waiting", parentId: "missing" });
	const leaf = step("leaf", { parentId: orphan.id });
	const current = project(orphan, leaf, step("other", { status: "waiting" }));
	const ended = endCollaborationWork(current, "stop", leaf.id, 2)!;
	expect(ended.tasks.map((task) => task.status)).toEqual(["interrupted", "cancelled", "waiting"]);
	expect(() => project({ ...orphan, parentId: leaf.id }, leaf)).toThrow(/cycle/);
	expect(() => project(leaf, leaf)).toThrow(/Duplicate/);
});

it("releases nested waiting parents only when their last child or result is ended", () => {
	const current = project(
		step("root", { status: "waiting", result: "draft" }),
		step("middle", { status: "waiting", parentId: "root" }),
		step("leaf", { parentId: "middle" }),
		step("sibling", { status: "completed", parentId: "middle" }),
		step("report", { kind: "result", parentId: "sibling" }),
		step("unrelated", { status: "waiting", rootId: "other" }),
		step("old", { status: "cancelled", rootId: "other", parentId: "unrelated", endReason: "stop" }),
	);
	const next = endCollaborationWork(current, "skip", "leaf", 2)!;
	expect(next.tasks.slice(0, 2).map((task) => task.status)).toEqual(["waiting", "waiting"]);
	const ended = validateDocument(endCollaborationWork(next, "skip", "report", 3));
	expect(ended.tasks.slice(0, 2).map((task) => task.status)).toEqual(["interrupted", "interrupted"]);
	expect(ended.tasks[0].result).toBe("draft");
	expect(ended.tasks[5].status).toBe("waiting");
});

it("keeps existing work and suppresses late completion and notifications on early finish", () => {
	const active = step("active", { status: "running", startedAt: 2, parentId: "draft" });
	const current = project(step("draft", { status: "waiting", result: "saved" }), active, step("next"));
	const closing = validateDocument(endCollaborationWork(current, "finish", "active", 3));
	expect(closing.tasks[0]).toMatchObject({ status: "completed", result: "saved", endReason: "finish" });
	expect(closing.tasks[1]).toMatchObject({ status: "running", endReason: "finish" });
	expect(canRunCollaborationTask(closing, step("late", { parentId: "active" }))).toBe(false);
	const ended = validateDocument(completeCollaborationTask(closing, active, "completed", "late", 4, "report"));
	expect(ended.tasks.map((task) => task.status)).toEqual(["completed", "cancelled", "cancelled"]);
	expect(ended.tasks[1].result).toBeUndefined();
});

it("cannot leave a parent waiting while a stopped child drains or revive that child via import", () => {
	const parent = step("parent", { status: "running" });
	const child = step("child", { status: "running", parentId: parent.id });
	const closing = endCollaborationWork(project(parent, child), "stop", child.id, 2)!;
	const done = completeCollaborationTask(closing, parent, "completed", "saved", 3, "report");
	expect(done.tasks[0].status).toBe("completed");
	const saved = createProjectCollaborationTransfer(done, new Set(["owner", "member"]));
	const imported = remapProjectCollaborationTransfer(
		saved,
		new Map([
			["owner", "a"],
			["member", "b"],
		]),
	);
	expect(imported.tasks[1]).toMatchObject({ status: "cancelled", endReason: "stop", deliveredToSource: true });
});

it("accepts old records, rejects forged skips and never skips a previously started retry", () => {
	const retry = step("retry", { startedAt: 1, resume: true });
	expect(endCollaborationWork(project(retry), "skip", retry.id, 2)).toBeUndefined();
	expect(() => project({ ...retry, status: "cancelled", endReason: "skip" })).toThrow();
	expect(() => project(step("bad", { endReason: "stop" }))).toThrow();
});
