// @vitest-environment jsdom
import { i18n, initI18n } from "@shared/i18n";
import { confirmDialogAtom, sessionsMapAtom, type SessionInfo } from "@shared/store/atoms";
import { act, renderHook } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetPendingSessions, useProjectActions } from "./useProjects";

const cwd = "/projects/one";
const session: SessionInfo & { access: NonNullable<SessionInfo["access"]> } = {
	id: "one",
	path: "/sessions/one.jsonl",
	cwd,
	firstMessage: "Continue work",
	modifiedAt: 1,
	access: { readHistory: true, resume: true, rename: true, delete: true },
};

beforeEach(() => {
	getDefaultStore().set(sessionsMapAtom, new Map());
	getDefaultStore().set(confirmDialogAtom, null);
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			im: { onSessionChanged: vi.fn() },
			session: { onSessionsChanged: vi.fn(), listSessions: vi.fn(async () => [] as SessionInfo[]) },
			config: { onProjectsChanged: vi.fn() },
			dialog: { selectFolder: vi.fn(async () => cwd) },
			project: { open: vi.fn(), create: vi.fn() },
		},
	});
});

it("requires a fresh folder and shows an actionable explanation for archived projects", async () => {
	initI18n();
	const { result } = renderHook(() => useProjectActions());
	vi.mocked(window.agent567.project.create).mockRejectedValueOnce(
		new Error("Error invoking remote method 'vetta:projects:create': Error: PROJECT_PATH_ARCHIVED"),
	);
	await expect(result.current.createProject("demo")).rejects.toThrow(i18n.t("project:newProjectDialog.archived"));
	expect(window.agent567.project.create).toHaveBeenCalledWith({ name: "demo", ifExists: "reject" });
});

it("reports an open failure to all project entry points while a cancelled picker stays quiet", async () => {
	const { result } = renderHook(() => useProjectActions());
	vi.mocked(window.agent567.dialog.selectFolder).mockResolvedValueOnce(null);
	await expect(result.current.openProject()).resolves.toBeNull();
	expect(getDefaultStore().get(confirmDialogAtom)).toBeNull();
	vi.mocked(window.agent567.project.open).mockRejectedValueOnce(new Error("folder unavailable"));
	await expect(result.current.openProject()).resolves.toBeNull();
	expect(getDefaultStore().get(confirmDialogAtom)?.message).toContain("folder unavailable");
});

afterEach(() => {
	forgetPendingSessions(cwd);
	forgetPendingSessions("/projects/two");
	vi.restoreAllMocks();
});

it("keeps a new cross-project session visible until the disk list confirms it", async () => {
	const { result } = renderHook(() => useProjectActions());
	await act(async () => {
		result.current.ensureLocalSession(cwd, session);
		await result.current.loadSessions(cwd);
	});
	const store = getDefaultStore();
	expect(store.get(sessionsMapAtom).get(cwd)).toContainEqual(session);

	vi.mocked(window.agent567.session.listSessions).mockResolvedValueOnce([session]);
	await act(async () => {
		await result.current.loadSessions(cwd);
	});
	expect(store.get(sessionsMapAtom).get(cwd)).toContainEqual(session);

	await act(async () => {
		await result.current.loadSessions(cwd);
	});
	expect(store.get(sessionsMapAtom).get(cwd)).toEqual([]);
});

it("refreshes cached session access even when the title and activity time stay the same", async () => {
	const { result } = renderHook(() => useProjectActions());
	const store = getDefaultStore();
	act(() => result.current.ensureLocalSession(cwd, { ...session, access: undefined }));
	const reload = async (access: typeof session.access) => {
		vi.mocked(window.agent567.session.listSessions).mockResolvedValueOnce([{ ...session, access }]);
		await act(async () => result.current.loadSessions(cwd));
		return store.get(sessionsMapAtom).get(cwd);
	};
	const confirmed = await reload(session.access);
	expect(confirmed).toEqual([session]);
	expect(await reload({ ...session.access })).toBe(confirmed);
	const viewer = { ...session.access, resume: false };
	expect(await reload(viewer)).toEqual([{ ...session, access: viewer }]);
	expect((await reload({ ...viewer, readHistory: false }))?.[0].access?.readHistory).toBe(false);
});

it("keeps pending sessions isolated by project and forgets them when conversations are cleared", async () => {
	const otherCwd = "/projects/two";
	const other = { ...session, id: "two", path: "/sessions/two.jsonl", cwd: otherCwd };
	const { result } = renderHook(() => useProjectActions());
	await act(async () => {
		result.current.ensureLocalSession(cwd, session);
		result.current.ensureLocalSession(otherCwd, other);
		await Promise.all([result.current.loadSessions(cwd), result.current.loadSessions(otherCwd)]);
	});
	const store = getDefaultStore();
	expect(store.get(sessionsMapAtom).get(cwd)).toContainEqual(session);
	expect(store.get(sessionsMapAtom).get(otherCwd)).toContainEqual(other);
	result.current.forgetPendingSessions(cwd);
	await act(async () => {
		await Promise.all([result.current.loadSessions(cwd), result.current.loadSessions(otherCwd)]);
	});
	expect(store.get(sessionsMapAtom).get(cwd)).toEqual([]);
	expect(store.get(sessionsMapAtom).get(otherCwd)).toContainEqual(other);
});
