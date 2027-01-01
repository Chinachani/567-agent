/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { openSessionFnRef } from "@shared/store/atoms";
import { ProjectCollaborationView } from "@vetta-org/theme-ui/project";
import type { TFunction } from "i18next";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectCollaborationCandidate, ProjectCollaborationPatch, ProjectCollaborationSnapshot } from "@/shared/project-collaboration";
import { useProjectCollaborationModel } from "./useProjectCollaborationModel";
import { CollaborationRunDialog } from "../components/CollaborationRunDialog";

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
const t = ((key: string) => key) as TFunction<"project">;
afterEach(() => {
	cleanup();
	navigate.mockClear();
	openSessionFnRef.current = null;
});

function external(client: "codex" | "opencode" | "antigravity", title: string, sendable = true): ProjectCollaborationCandidate {
	return {
		sessionId: "external:" + client,
		path: "external:" + client,
		title, preview: "", modifiedAt: 1, model: "model",
		state: sendable ? "idle" : "unavailable",
		canCoordinate: false,
		allowedAccess: sendable ? (client === "codex" ? ["read", "write"] : ["write"]) : [],
		external: {
			clientName: client,
			scope: { project: "/project", hostId: null, client },
			session: { selectionId: "selection-" + client, targetId: client, displayId: "native-" + client, sendable, readOnly: !sendable },
		},
	};
}

function Page() {
	const model = useProjectCollaborationModel("/project", t, "en");
	return <><ProjectCollaborationView {...model} />{model.selectedRun && <CollaborationRunDialog model={model} />}</>;
}

it("pages and filters sessions and tasks independently without rereading the project", async () => {
	const user = userEvent.setup();
	const snapshot: ProjectCollaborationSnapshot = {
		cwd: "/project",
		config: {
			schemaVersion: 1,
			revision: 1,
			enabled: true,
			paused: false,
			coordinatorSessionId: null,
			members: [],
		},
		candidates: Array.from({ length: 9 }, (_, index) => ({
			sessionId: "session-" + index,
			path: "/project/" + index + ".jsonl",
			title: "Session " + index,
			preview: "",
			modifiedAt: 100 - index,
			model: index === 1 ? "Atlas" : null,
			state: "idle" as const,
		})),
		tasks: Array.from({ length: 9 }, (_, index) => ({
			id: "task-" + index,
			rootId: "task-" + index,
			requestKey: "key-" + index,
			sourceSessionId: "session-0",
			targetSessionId: "session-1",
			kind: "task" as const,
			access: "read" as const,
			objective: "Objective " + index,
			result: index === 2 ? "Pass checks" : undefined,
			status: "completed" as const,
			createdAt: 100 - index,
			reviewRound: 0,
		})),
	};
	const readCollaboration = vi.fn(async () => snapshot);
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { project: { readCollaboration, onCollaborationChanged: () => () => {} } },
	});
	render(<Page />);
	await screen.findByRole("button", { name: "Session 0" });
	expect(screen.getAllByRole("button", { name: "collaboration.add" })).toHaveLength(8);
	await user.click(screen.getByRole("button", { name: "collaboration.pagination.next" }));
	expect(screen.getByRole("button", { name: "Session 8" })).toBeTruthy();
	await user.click(screen.getByRole("button", { name: /collaboration.tasks/ }));
	const tasks = within(screen.getByRole("region", { name: /collaboration.tasks/ }));
	expect(tasks.getAllByRole("listitem")).toHaveLength(8);
	await user.click(tasks.getByRole("button", { name: "collaboration.pagination.next" }));
	expect(tasks.getByText("Objective 8")).toBeTruthy();
	await user.type(screen.getByLabelText("collaboration.search"), "atlas");
	expect(screen.getByRole("button", { name: "Session 1" })).toBeTruthy();
	expect(tasks.getByText("Objective 8")).toBeTruthy();
	await user.type(tasks.getByRole("searchbox"), "checks");
	const trigger = tasks.getByRole("button", { name: /Objective 2/ });
	await user.click(trigger);
	expect(document.activeElement).toBe(screen.getByRole("heading", { name: "collaboration.run.title" }));
	expect(within(screen.getByRole("dialog")).getByText("Pass checks")).toBeTruthy();
	await user.keyboard("{Escape}");
	expect(screen.queryByRole("dialog")).toBeNull();
	await waitFor(() => expect(document.activeElement).toBe(trigger));
	expect(readCollaboration).toHaveBeenCalledTimes(1);
});

it("groups steps and results, confirms before skipping or finishing, and keeps unrelated runs separate", async () => {
	const user = userEvent.setup();
	const base = { rootId: "run", sourceSessionId: "owner", targetSessionId: "worker", kind: "task", access: "read", reviewRound: 0 } as const;
	let snapshot: ProjectCollaborationSnapshot = {
		cwd: "/project", config: { schemaVersion: 1, revision: 1, enabled: true, paused: false, coordinatorSessionId: null, members: [] }, candidates: [],
		tasks: [
			{ ...base, id: "work", requestKey: "one", objective: "Check plan", status: "completed", createdAt: 1, result: "Plan saved" },
			{ ...base, id: "next", requestKey: "two", objective: "Optional review", status: "queued", createdAt: 2 },
			{ ...base, id: "report", requestKey: "three", kind: "result", objective: "private metadata", status: "running", startedAt: 3, createdAt: 3 },
			{ ...base, id: "other", rootId: "another", requestKey: "four", objective: "Other work", status: "completed", createdAt: 4 },
		],
	};
	const control = vi.fn(async (_cwd: string, input: { action: string; taskId: string }) => {
		snapshot = { ...snapshot, tasks: snapshot.tasks.map((task) => {
			if (input.action === "skip" && task.id === "next") return { ...task, status: "cancelled", endReason: "skip" };
			if (input.action === "finish" && task.id === "report") return { ...task, status: "cancelled", endReason: "finish" };
			return task;
		}) };
		return snapshot;
	});
	Object.defineProperty(window, "agent567", { configurable: true, value: { project: {
		readCollaboration: async () => snapshot, controlCollaboration: control, onCollaborationChanged: () => () => {},
	} } });
	render(<Page />);
	await user.click(await screen.findByRole("button", { name: /collaboration.tasks/ }));
	const list = within(screen.getByRole("region", { name: /collaboration.tasks/ }));
	await waitFor(() => expect(list.getAllByRole("listitem")).toHaveLength(2));
	await user.type(list.getByRole("searchbox"), "optional");
	await user.click(list.getByRole("button", { name: /Check plan/ }));
	const card = within(screen.getByRole("dialog"));
	expect(card.getByText("Plan saved")).toBeTruthy();
	expect(card.getByText("Optional review")).toBeTruthy();
	expect(card.queryByText("private metadata")).toBeNull();
	expect(card.queryByText("Other work")).toBeNull();
	const click = (name: string) => user.click(card.getByRole("button", { name }));
	await user.click(card.getAllByRole("button", { name: "collaboration.run.stop" })[0]);
	await click("collaboration.cancel");
	control.mockRejectedValueOnce(new Error("Check run"));
	await click("collaboration.run.stopRun");
	expect(control).not.toHaveBeenCalled();
	await click("collaboration.run.stopRun");
	expect(control).toHaveBeenCalledWith("/project", { action: "stop", taskId: "run" });
	expect((await card.findByRole("alert")).textContent).toBe("Check run");
	await click("collaboration.run.skip");
	expect(control).toHaveBeenCalledTimes(1);
	await click("collaboration.run.skip");
	expect(control).toHaveBeenCalledWith("/project", { action: "skip", taskId: "next" });
	expect(await card.findByText("collaboration.run.skipped")).toBeTruthy();
	expect(card.queryByRole("button", { name: "collaboration.run.skip" })).toBeNull();
	control.mockRejectedValueOnce(new Error("Task changed"));
	await click("collaboration.run.stop");
	await click("collaboration.run.stop");
	expect(control).toHaveBeenLastCalledWith("/project", { action: "stop", taskId: "report" });
	expect((await card.findByRole("alert")).textContent).toBe("Task changed");
	await click("collaboration.run.finish");
	expect(card.getByText("collaboration.run.finishConfirm")).toBeTruthy();
	await click("collaboration.run.finish");
	expect(control).toHaveBeenLastCalledWith("/project", { action: "finish", taskId: "work" });
	expect(await card.findByText("collaboration.run.finished")).toBeTruthy();
	expect(card.queryByRole("alert")).toBeNull();
	expect(card.queryByRole("button", { name: "collaboration.continueTask" })).toBeNull();
	expect(card.getByText("Plan saved")).toBeTruthy();
});

it("adds native and external conversations with supported access, saves and opens the correct client", async () => {
	const update = vi.fn(async (_cwd: string, patch: ProjectCollaborationPatch) => ({ ...initial, config: { ...initial.config, ...patch, revision: 2 } }));
	const initial: ProjectCollaborationSnapshot = {
		cwd: "/project",
		config: { schemaVersion: 1, revision: 1, enabled: true, paused: false, coordinatorSessionId: null, members: [] },
		candidates: [
			{ sessionId: "native", path: "/project/native.jsonl", title: "Coordinator", preview: "", modifiedAt: 1, model: null, state: "idle" },
			external("codex", "Review"),
			external("opencode", "Implement"),
			external("antigravity", "Desktop history", false),
		],
		tasks: [],
		discoveryErrors: ["Unavailable client"],
	};
	Object.defineProperty(window, "agent567", { configurable: true, value: { project: {
		readCollaboration: async () => initial,
		onCollaborationChanged: () => () => {},
		updateCollaboration: update,
	} } });
	const openNative = vi.fn(async () => undefined);
	openSessionFnRef.current = openNative;
	render(<Page />);
	await screen.findByRole("button", { name: "codex · Review" });
	expect(screen.getByText("Unavailable client")).toBeTruthy();
	expect(screen.getByText("collaboration.externalHelp")).toBeTruthy();
	const add = (name: string) => within(screen.getByRole("button", { name }).parentElement!.parentElement!).getByRole("button", { name: "collaboration.add" });
	expect((add("antigravity · Desktop history") as HTMLButtonElement).disabled).toBe(true);
	for (const name of ["Coordinator", "codex · Review", "opencode · Implement"]) fireEvent.click(add(name));
	const readWrite = screen.getByRole("combobox", { name: "collaboration.access: codex · Review" }) as HTMLSelectElement;
	expect(readWrite.value).toBe("read");
	const writeOnly = screen.getByRole("combobox", { name: "collaboration.access: opencode · Implement" }) as HTMLSelectElement;
	expect(writeOnly.value).toBe("write");
	expect((within(writeOnly).getByRole("option", { name: "collaboration.read" }) as HTMLOptionElement).disabled).toBe(true);
	fireEvent.change(writeOnly, { target: { value: "read" } });
	expect(writeOnly.value).toBe("write");
	const coordinator = screen.getByRole("combobox", { name: "collaboration.coordinator" });
	expect(within(coordinator).queryByRole("option", { name: "codex · Review" })).toBeNull();
	fireEvent.change(coordinator, { target: { value: "native" } });
	fireEvent.click(screen.getByRole("button", { name: "collaboration.save" }));
	await waitFor(() => expect(update).toHaveBeenCalledWith("/project", expect.objectContaining({
		coordinatorSessionId: "native",
		members: [
			{ sessionId: "native", responsibility: "", access: "read" },
			{ sessionId: "external:codex", responsibility: "", access: "read" },
			{ sessionId: "external:opencode", responsibility: "", access: "write" },
		],
	})));
	fireEvent.click(screen.getByRole("button", { name: "codex · Review" }));
	expect(navigate).toHaveBeenCalledWith({ to: "/external/$cwd/$targetId", params: { cwd: "%2Fproject", targetId: "codex" } });
	expect(openNative).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Coordinator" }));
	expect(openNative).toHaveBeenCalledWith("/project", "/project/native.jsonl");
});
