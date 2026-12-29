// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { beforeEach, expect, it, vi } from "vitest";
import type { DesktopSessionSearchResult } from "@/shared/session-search";

const navigate = vi.hoisted(() => vi.fn());
const sessionSearchState = vi.hoisted(() => ({
	results: [] as DesktopSessionSearchResult[],
	loading: false,
	error: false,
	limited: false,
	skipped: 0,
	sources: [],
	retry: vi.fn(),
}));
const useSessionSearch = vi.hoisted(() => vi.fn(() => sessionSearchState));
const scopeBindings = vi.hoisted(() => ({ current: [] as { key: string; run: () => void }[] }));
const projectSessions = vi.hoisted(() => ({ current: [] as unknown[] }));
const prefetchCommandMenuAction = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("../../../root-layout/nav-route-prefetch", () => ({ prefetchCommandMenuAction }));
vi.mock("../../project/hooks/useSessionSearch", () => ({ useSessionSearch }));
vi.mock("../../plugins/runtime/plugin-i18n", () => ({
	usePluginTextResolver: () => (_pluginId: string, raw: string) => raw,
}));
vi.mock("@shared/shortcuts", () => ({
	useShortcutScope: ({ active, bindings }: { active: boolean; bindings: { key: string; run: () => void }[] }) => {
		if (active) scopeBindings.current = bindings;
	},
}));
vi.mock("react-i18next", () => ({
	// 文案直接回显 key，断言看的是行为不是译文。
	useTranslation: () => ({ t: (key: string) => key }),
}));

import {
	commandMenuOpenAtom,
	defaultImConversationCwdAtom,
	projectsAtom,
	sessionSearchFocusAtom,
	sessionsMapAtom,
} from "@shared/store/atoms";
import { useCommandMenuModel } from "./useCommandMenuModel";

function sessionResult(path: string, title: string): DesktopSessionSearchResult {
	return {
		session: {
			id: path,
			path,
			cwd: "/w",
			name: title,
			firstMessage: "",
			modifiedAt: 1,
			access: { readHistory: true, resume: true, rename: true, delete: true },
		},
		sourceCwd: "/w/proj",
		sourceKind: "project",
		sourceName: "Proj",
		match: { field: "title", snippet: title },
	};
}

const store = getDefaultStore();

function press(key: string): void {
	const binding = scopeBindings.current.find((entry) => entry.key === key);
	if (!binding) throw new Error(`no binding for ${key}`);
	act(() => binding.run());
}

function render() {
	return renderHook(() => useCommandMenuModel({ onOpenSession: vi.fn(async () => undefined) }));
}

beforeEach(() => {
	navigate.mockReset();
	prefetchCommandMenuAction.mockReset();
	scopeBindings.current = [];
	sessionSearchState.results = [];
	sessionSearchState.loading = false;
	sessionSearchState.error = false;
	sessionSearchState.skipped = 0;
	sessionSearchState.retry.mockClear();
	useSessionSearch.mockClear();
	projectSessions.current = [];
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			skills: { list: async () => [] },
			plugins: { listAll: async () => [] },
			session: { listSessions: vi.fn(async () => projectSessions.current) },
			// 面板打开后会去读生效的开关键；默认绑定即 mod+k。
			config: { get: async () => ({}), onShortcutsChanged: () => () => undefined },
		},
	});
	store.set(commandMenuOpenAtom, true);
	store.set(sessionSearchFocusAtom, null);
	store.set(defaultImConversationCwdAtom, "");
	store.set(sessionsMapAtom, new Map());
	store.set(projectsAtom, [
		{ cwd: "/w/alpha", name: "alpha", sessionCount: 0, type: "normal" },
		{ cwd: "/w/alpine", name: "alpine", sessionCount: 0, type: "normal" },
	]);
});

it("prepares the selected settings command without activating it", () => {
	const { result } = render();
	const settings = result.current.groups.find((group) => group.key === "settings")?.items[0];
	expect(settings).toBeDefined();
	act(() => result.current.onHoverItem(settings?.id ?? ""));
	expect(prefetchCommandMenuAction).toHaveBeenCalledWith(expect.objectContaining({ kind: "openSettingsSection" }));
	expect(navigate).not.toHaveBeenCalled();
});

it("keeps the selection anchored to the id when async session results arrive", async () => {
	const { result, rerender } = render();
	act(() => result.current.onQueryChange("alp"));
	await waitFor(() => expect(result.current.groups.length).toBeGreaterThan(0));

	press("arrowdown");
	const anchored = result.current.selectedId;
	expect(anchored).toBe("project:/w/alpine");

	// 会话结果晚到并被插进列表：选中项必须还是同一条，而不是被顶走。
	sessionSearchState.results = [sessionResult("/w/a.jsonl", "alp session")];
	rerender();
	await waitFor(() => expect(result.current.groups.some((group) => group.key === "sessions")).toBe(true));
	expect(result.current.selectedId).toBe(anchored);
});

it("waits for the session search and opens its first hit instead of the marketplace fallback", async () => {
	const onOpenSession = vi.fn();
	sessionSearchState.loading = true;
	const { result, rerender } = renderHook(() => useCommandMenuModel({ onOpenSession }));
	act(() => result.current.onQueryChange("MapEditor"));
	press("enter");
	expect(navigate).not.toHaveBeenCalled();
	expect(result.current.open).toBe(true);
	sessionSearchState.results = [sessionResult("/w/map.jsonl", "MapEditor")];
	rerender();
	await waitFor(() => expect(result.current.selectedId).toBe("session:/w/map.jsonl"));
	press("enter");
	expect(onOpenSession).toHaveBeenCalledWith("/w/proj", "/w/map.jsonl", undefined);
});

it("keeps a deliberately selected marketplace action while waiting for sessions", () => {
	sessionSearchState.loading = true;
	const { result, rerender } = render();
	act(() => result.current.onQueryChange("MapEditor"));
	press("arrowdown");
	sessionSearchState.results = [sessionResult("/w/map.jsonl", "MapEditor")];
	rerender();
	expect(result.current.selectedId).toBe("ability:marketplace-search");
	press("shift+tab");
	expect(result.current.selectedId).toBe("session:/w/map.jsonl");
	press("tab");
	press("enter");
	expect(navigate).toHaveBeenCalledWith({ to: "/abilities", search: { q: "MapEditor", scope: "discover" } });
});

it("prefers an actual settings match over the marketplace fallback", () => {
	const { result } = render();
	const setting = result.current.groups.find((group) => group.key === "settings")?.items[0];
	if (!setting) throw new Error("Missing settings entry");
	act(() => result.current.onQueryChange(setting.title));
	expect(result.current.selectedId).toBe(setting.id);
});

it("restores installed abilities after clearing an unfinished lookup", async () => {
	const list = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue([]);
	Object.assign(window.agent567.skills, { list });
	const { result } = render();
	act(() => result.current.onQueryChange("first"));
	act(() => result.current.onQueryChange(""));
	act(() => result.current.onQueryChange("MapEditor"));
	await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
});

it.each(["error", "partial"])("offers an in-place retry for a %s search without losing the query", async (kind) => {
	sessionSearchState.error = kind === "error";
	sessionSearchState.skipped = kind === "partial" ? 1 : 0;
	const { result } = render();
	act(() => result.current.onQueryChange("MapEditor"));
	await waitFor(() => expect(result.current.selectedId).toBe("sessions:retry"));
	press("enter");
	expect(sessionSearchState.retry).toHaveBeenCalledOnce();
	expect(result.current.open).toBe(true);
	expect(result.current.query).toBe("MapEditor");
	expect(navigate).not.toHaveBeenCalled();
});

it("falls back to the first row only when the anchored id disappears", async () => {
	const { result } = render();
	act(() => result.current.onQueryChange("alp"));
	press("arrowdown");
	expect(result.current.selectedId).toBe("project:/w/alpine");

	act(() => result.current.onQueryChange("alpha"));
	await waitFor(() => expect(result.current.selectedId).toBe("project:/w/alpha"));
});

it("suppresses the marker animation on typing but not on arrow navigation", async () => {
	const { result } = render();
	act(() => result.current.onQueryChange("alp"));
	expect(result.current.suppressSelectionAnimation).toBe(true);

	press("arrowdown");
	expect(result.current.suppressSelectionAnimation).toBe(false);

	act(() => result.current.onQueryChange("alph"));
	expect(result.current.suppressSelectionAnimation).toBe(true);
});

it("wraps around at both ends of the flattened row order", () => {
	const { result } = render();
	act(() => result.current.onQueryChange("alp"));

	press("arrowup");
	const last = result.current.selectedId;
	press("arrowdown");
	expect(result.current.selectedId).not.toBe(last);
});

it("opens a project on its latest session rather than the project overview", async () => {
	const onOpenSession = vi.fn(async () => undefined);
	projectSessions.current = [
		{
			id: "old",
			path: "/w/alpha/old.jsonl",
			cwd: "/w/alpha",
			firstMessage: "",
			modifiedAt: 1,
			access: { readHistory: true, resume: true, rename: true, delete: true },
		},
		{
			id: "latest",
			path: "/w/alpha/latest.jsonl",
			cwd: "/w/alpha",
			firstMessage: "",
			modifiedAt: 9,
			access: { readHistory: true, resume: true, rename: true, delete: true },
		},
	];
	const { result } = renderHook(() => useCommandMenuModel({ onOpenSession }));
	act(() => result.current.onQueryChange("alpha"));
	await waitFor(() => expect(result.current.selectedId).toBe("project:/w/alpha"));

	press("enter");
	// 面板立即关闭，不等异步的 listSessions 回来。
	expect(store.get(commandMenuOpenAtom)).toBe(false);
	await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith("/w/alpha", "/w/alpha/latest.jsonl"));
	expect(navigate).not.toHaveBeenCalled();
});

it("falls back to the project page when it has no openable session", async () => {
	const onOpenSession = vi.fn(async () => undefined);
	projectSessions.current = [];
	const { result } = renderHook(() => useCommandMenuModel({ onOpenSession }));
	act(() => result.current.onQueryChange("alpha"));
	await waitFor(() => expect(result.current.selectedId).toBe("project:/w/alpha"));

	press("enter");
	await waitFor(() =>
		expect(navigate).toHaveBeenCalledWith({
			to: "/project/$cwd",
			params: { cwd: encodeURIComponent("/w/alpha") },
		}),
	);
	expect(onOpenSession).not.toHaveBeenCalled();
});

it("closes on escape and on a second mod+k without navigating", () => {
	const { result } = render();
	act(() => result.current.onQueryChange("alpha"));

	press("mod+k");
	expect(store.get(commandMenuOpenAtom)).toBe(false);
	expect(navigate).not.toHaveBeenCalled();

	store.set(commandMenuOpenAtom, true);
	press("escape");
	expect(store.get(commandMenuOpenAtom)).toBe(false);
});

it.each(["escape", "mod+k", "backdrop"])("restores the composer and selection after %s", (method) => {
	const composer = document.createElement("textarea");
	const search = document.createElement("input");
	document.body.append(composer, search);
	try {
		composer.value = "unfinished";
		composer.focus();
		composer.setSelectionRange(2, 5);
		const { result } = render();
		search.focus();
		if (method === "backdrop") act(() => result.current.onClose());
		else press(method);
		expect(document.activeElement).toBe(composer);
		expect([composer.selectionStart, composer.selectionEnd]).toEqual([2, 5]);
	} finally {
		composer.remove();
		search.remove();
	}
});

it("clears the query when closed so the next open starts empty", async () => {
	const { result } = render();
	act(() => result.current.onQueryChange("alpha"));
	expect(result.current.query).toBe("alpha");

	act(() => result.current.onClose());
	expect(result.current.query).toBe("");
});

it("keeps projects and settings available when the query and the session cache are empty", () => {
	const { result } = render();
	expect(result.current.groups.map((group) => group.key)).toEqual(["projects", "settings"]);
	expect(useSessionSearch).toHaveBeenLastCalledWith(false, expect.objectContaining({ query: "" }));
	expect(
		result.current.groups
			.flatMap((group) => group.items)
			.some((item) => item.id === "ability:marketplace-search"),
	).toBe(false);
});

it("reuses the recent shortlist until the sidebar cache changes, without reading history or older messages", () => {
	store.set(commandMenuOpenAtom, false);
	const readOldMessage = vi.fn(() => "Old message");
	const old = sessionResult("/old", "Old").session;
	Object.defineProperty(old, "firstMessage", { enumerable: true, get: readOldMessage });
	const sessions = Array.from({ length: 7 }, (_, index) => ({
		...sessionResult(`/s${index}`, `Session ${index}`).session,
		modifiedAt: index + 2,
	}));
	const newest = { ...sessions[1], name: "Latest", modifiedAt: 10 };
	const cache = new Map([
		["/w/alpha", [old, ...sessions]],
		["/w/alpine", [newest]],
	]);
	const lookup = vi.spyOn(cache, "get");
	store.set(sessionsMapAtom, cache);
	const { result } = render();
	expect(lookup).not.toHaveBeenCalled();
	act(() => store.set(commandMenuOpenAtom, true));
	expect(result.current.groups[0].items.map((item) => item.title)).toEqual([
		"Latest",
		"Session 6",
		"Session 5",
		"Session 4",
		"Session 3",
		"Session 2",
	]);
	expect(readOldMessage).not.toHaveBeenCalled();
	act(() => result.current.onClose());
	lookup.mockClear();
	act(() => store.set(commandMenuOpenAtom, true));
	expect(result.current.groups[0].items[0].title).toBe("Latest");
	expect(lookup).not.toHaveBeenCalled();
	act(() => result.current.onClose());
	act(() => store.set(sessionsMapAtom, new Map([["/w/alpha", [sessions[0]]]])));
	act(() => store.set(commandMenuOpenAtom, true));
	expect(result.current.groups[0].items.map((item) => item.title)).toEqual(["Session 0"]);
	expect(window.agent567.session.listSessions).not.toHaveBeenCalled();
	expect(useSessionSearch).not.toHaveBeenCalledWith(true, expect.anything());
});

it("opens the most recent cached conversation by Enter before the user types a query", () => {
	const onOpenSession = vi.fn(async () => undefined);
	const older = sessionResult("/sessions/project.jsonl", "Older project").session;
	const recent = {
		...sessionResult("/sessions/default.jsonl", "Latest conversation").session,
		cwd: "/w/conversations/workdir",
		modifiedAt: 6,
	};
	const locked = { ...older, path: "/sessions/locked.jsonl", modifiedAt: 10, access: undefined };
	store.set(projectsAtom, [
		{ cwd: "/w/conversations", name: "Conversations", type: "normal", sessionCount: 1, isDefault: true },
		{ cwd: "/w/alpha", name: "Alpha", type: "normal", sessionCount: 2 },
	]);
	store.set(sessionsMapAtom, new Map([
		["/w/alpha", [locked, older]],
		["/w/conversations", [recent]],
		["/removed-project", [{ ...recent, path: "/sessions/removed.jsonl", modifiedAt: 11 }]],
	]));
	// A search update arriving after the query was cleared must not replace the recent list.
	sessionSearchState.results = [sessionResult("/sessions/search.jsonl", "Old search hit")];
	sessionSearchState.loading = true;

	const { result } = renderHook(() => useCommandMenuModel({ onOpenSession }));
	expect(result.current.groups[0].label).toBe("commandMenu.groups.recentSessions");
	expect(result.current.groups[0].items.map((item) => item.title)).toEqual(["Latest conversation", "Older project"]);
	expect(result.current.groups.some((group) => group.key === "sessions")).toBe(false);
	expect(useSessionSearch).toHaveBeenLastCalledWith(false, expect.objectContaining({ query: "" }));

	press("enter");
	expect(onOpenSession).toHaveBeenCalledWith("/w/conversations", recent.path, undefined);
	expect(store.get(commandMenuOpenAtom)).toBe(false);
});

it("keeps an unavailable session out of keyboard navigation", async () => {
	sessionSearchState.results = [
		{
			...sessionResult("/w/locked.jsonl", "alp locked"),
			session: {
				...sessionResult("/w/locked.jsonl", "alp locked").session,
				access: { readHistory: false, resume: false, rename: false, delete: false },
			},
		},
	];
	const { result } = render();
	act(() => result.current.onQueryChange("alp locked"));

	await waitFor(() => expect(result.current.groups.some((group) => group.key === "sessions")).toBe(true));
	const sessions = result.current.groups.find((group) => group.key === "sessions");
	expect(sessions?.items[0].disabled).toBe(true);
	// 禁用行不参与导航，回车不应打开它。
	act(() => result.current.onActivateItem("session:/w/locked.jsonl"));
	expect(navigate).not.toHaveBeenCalled();
});

it("shows and opens results matched only in message text with the keyword highlighted", async () => {
	const onOpenSession = vi.fn(async () => undefined);
	const session = sessionResult("/w/notes.jsonl", "Sprint notes");
	sessionSearchState.results = [
		{ ...session, match: { field: "assistantMessage", snippet: "The timeout is 30 seconds", entryId: "m1" } },
	];
	const { result } = renderHook(() => useCommandMenuModel({ onOpenSession }));
	act(() => result.current.onQueryChange("timeout"));

	await waitFor(() => expect(result.current.selectedId).toBe("session:/w/notes.jsonl"));
	const [match] = result.current.groups.find((group) => group.key === "sessions")?.items ?? [];
	expect(match?.subtitle).toBe("The timeout is 30 seconds");
	expect(match?.subtitleHighlights).toEqual([{ start: 4, end: 11 }]);
	press("enter");
	expect(onOpenSession).toHaveBeenCalledWith("/w/proj", "/w/notes.jsonl", undefined, { focusEntryId: "m1" });
	expect(result.current.open).toBe(false);
});

it.each(["body", "title", "legacy"] as const)("opens a read-only %s hit using the viewer's access path", async (hit) => {
	const path = "C:\\Claw logs\\archive.jsonl";
	const session = sessionResult(path, "Archive");
	sessionSearchState.results = [
		{
			...session,
			session: { ...session.session, access: { ...session.session.access, resume: false } },
			match:
				hit === "title"
					? { field: "title", snippet: "Archive", entryId: "ignored" }
					: { field: "userMessage", snippet: "a saved query", ...(hit === "body" ? { entryId: "user-42" } : {}) },
		},
	];
	const onOpenSession = vi.fn();
	const { result } = renderHook(() => useCommandMenuModel({ onOpenSession }));
	act(() => result.current.onQueryChange(hit === "title" ? "archive" : "saved query"));
	await waitFor(() => expect(result.current.selectedId).toBe(`session:${path}`));
	press("enter");
	expect(navigate).toHaveBeenCalledWith({ to: "/viewer/$path", params: { path: encodeURIComponent(path) } });
	expect(store.get(sessionSearchFocusAtom)).toEqual(
		hit === "body" ? { entryId: "user-42", sessionPath: path, runtimeId: null } : null,
	);
	expect(onOpenSession).not.toHaveBeenCalled();
});
