/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { openSessionFnRef } from "@shared/store/atoms";
import { ProjectCollaborationView } from "@vetta-org/theme-ui/project";
import type { TFunction } from "i18next";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectCollaborationCandidate, ProjectCollaborationPatch, ProjectCollaborationSnapshot } from "@/shared/project-collaboration";
import { useProjectCollaborationModel } from "./useProjectCollaborationModel";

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
	return <ProjectCollaborationView {...useProjectCollaborationModel("/project", t, "en")} />;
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
	await user.click(tasks.getByRole("button", { name: /Objective 2/ }));
	expect(tasks.getByText("Pass checks")).toBeTruthy();
	expect(readCollaboration).toHaveBeenCalledTimes(1);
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
