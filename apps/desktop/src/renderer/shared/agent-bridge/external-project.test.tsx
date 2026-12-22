// @vitest-environment jsdom
import type { DesktopAgentBridgeApi, DesktopAgentSession } from "@/shared/agent-bridge-ipc";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { rememberExternalSession, useExternalProject } from "./external-project";

vi.mock("@shared/lib/committed-paint", () => ({ waitForCommittedPaint: vi.fn(async () => "painted") }));

const project = "/work";
const scope = { project, client: "codex", hostId: null } as const;

function entry(targetId: string, selectionId = targetId): DesktopAgentSession {
	return { displayId: targetId, targetId, selectionId };
}

function prepare() {
	const store = createStore();
	const catalog = vi.fn<DesktopAgentBridgeApi["catalog"]>().mockResolvedValue({ sessions: [entry("first")] });
	const saved = vi.fn<DesktopAgentBridgeApi["saved"]>().mockResolvedValue([]);
	const sources = vi.fn<DesktopAgentBridgeApi["sources"]>().mockResolvedValue({
		projects: [{ path: project, hostId: null }], hosts: [], clients: [{ id: "codex", label: "Codex" }],
		historyClients: [{ id: "pi", label: "Pi" }],
	});
	vi.stubGlobal("agent567", { agentBridge: { sources, catalog, saved } });
	const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
	const open = () => renderHook(() => useExternalProject(project, true), { wrapper });
	return { open, store, catalog, saved, sources };
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("waits for paint, shares requests and reuses a project for sixty seconds", async () => {
	const { open, sources } = prepare();
	const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
	let release!: () => void;
	const painted = new Promise<"painted">((resolve) => { release = () => resolve("painted"); });
	vi.mocked(waitForCommittedPaint).mockReturnValueOnce(painted).mockReturnValueOnce(painted);
	const first = open();
	const second = open();
	expect(sources).not.toHaveBeenCalled();
	await act(async () => release());
	await waitFor(() => expect(first.result.current.sessions).toHaveLength(1));
	expect(second.result.current.sessions).toEqual(first.result.current.sessions);
	now.mockReturnValue(159_999);
	await act(async () => { open(); });
	expect(sources).toHaveBeenCalledTimes(1);
	now.mockReturnValue(160_000);
	open();
	await waitFor(() => expect(sources).toHaveBeenCalledTimes(2));
});

it("refreshes the loaded pages with fresh handles and retains failed cursors for retry", async () => {
	const { open, catalog } = prepare();
	catalog.mockResolvedValueOnce({ sessions: [entry("first")], nextCursor: "next" })
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce({ sessions: [entry("deep", "old")] })
		.mockResolvedValueOnce({ sessions: [entry("first")], nextCursor: "new-next" })
		.mockResolvedValueOnce({ sessions: [entry("deep", "fresh")] });
	const { result } = open();
	await waitFor(() => expect(result.current.next).toHaveLength(1));
	await act(() => result.current.more());
	expect(result.current.failed).toBe(true);
	expect(result.current.next[0]?.cursor).toBe("next");
	expect(result.current.sessions[0].targetId).toBe("first");
	await act(() => result.current.more());
	expect(result.current.sessions).toHaveLength(2);
	await act(() => result.current.refresh());
	expect(catalog).toHaveBeenLastCalledWith(scope, "new-next");
	expect(result.current.sessions.find((row) => row.targetId === "deep")?.session.selectionId).toBe("fresh");
	expect(result.current.failed).toBe(false);
});

it("keeps a branch created during refresh, saved targets and read-only archives after partial failure", async () => {
	const { open, store, catalog, saved } = prepare();
	saved.mockImplementation(async ({ client }) => client === "pi"
		? [{ ...entry("archive"), historyOnly: true, readOnly: true }]
		: [entry("saved")]);
	const { result } = open();
	await waitFor(() => expect(result.current.sessions).toHaveLength(3));
	expect(catalog).toHaveBeenCalledTimes(1);
	catalog.mockImplementationOnce(async () => {
		rememberExternalSession(store, { scope, clientName: "Codex", session: entry("branch"), targetId: "branch" });
		throw new Error("offline");
	});
	await act(() => result.current.refresh());
	expect(result.current.failed).toBe(true);
	expect(result.current.sessions.map((row) => row.targetId).sort()).toEqual(["archive", "branch", "first", "saved"]);
	expect(result.current.sessions.find((row) => row.targetId === "archive")?.session.historyOnly).toBe(true);
});

it("does not open local archives or keep old targets for removed SSH projects", async () => {
	const { open, sources, saved, catalog } = prepare();
	const ssh = { projects: [{ path: project, hostId: "server" }], hosts: [], clients: [{ id: "codex" as const, label: "Codex" }] };
	sources.mockResolvedValueOnce(ssh).mockResolvedValueOnce({ ...ssh, projects: [] });
	const { result } = open();
	await waitFor(() => expect(result.current.sessions).toHaveLength(1));
	expect(saved).not.toHaveBeenCalled();
	expect(catalog).toHaveBeenCalledWith({ ...scope, hostId: "server" }, undefined);
	await act(() => result.current.refresh());
	expect(result.current.sessions).toEqual([]);
});

it("retains the full depth after interrupted refreshes and resumes at the failed page", async () => {
	const { open, catalog } = prepare();
	let offline = false;
	let generation = 1;
	catalog.mockImplementation(async (_scope, cursor) => {
		if (cursor === "two" && offline) throw new Error("offline");
		const nextCursor = cursor === undefined ? "two" : cursor === "two" ? "three" : undefined;
		return { sessions: [entry(cursor ?? "one", String(generation))], nextCursor };
	});
	const { result } = open();
	await waitFor(() => expect(result.current.next).toHaveLength(1));
	await act(() => result.current.more());
	await act(() => result.current.more());
	for (const resume of ["refresh", "more"] as const) {
		offline = true;
		generation++;
		await act(() => result.current.refresh());
		expect(result.current.failed).toBe(true);
		expect(result.current.sessions).toHaveLength(3);
		offline = false;
		await act(() => result.current[resume]());
		expect(result.current.failed).toBe(false);
		expect(result.current.next).toHaveLength(0);
		expect(result.current.sessions.find((item) => item.targetId === "three")?.session.selectionId).toBe(String(generation));
	}
});
