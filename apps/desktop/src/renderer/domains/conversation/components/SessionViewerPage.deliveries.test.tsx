// @vitest-environment jsdom

import { createAssistantMessage } from "@567agent/ai";
import type { HistoryEntry } from "@567agent/runtime-core";
import type * as Router from "@tanstack/react-router";
import { initI18n } from "@shared/i18n";
import {
	activeSessionAtom,
	activityPanelOpenAtom,
	type ChatConversationItem,
	chatMessagesAtom,
	defaultImConversationCwdAtom,
	filePreviewAtom,
	knowledgeProcessingCwdAtom,
	sessionSearchFocusAtom,
} from "@shared/store/atoms";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { createStore, Provider } from "jotai";
import { type Ref, useImperativeHandle, useState } from "react";
import type * as VirtuosoModule from "react-virtuoso";
import { afterEach, expect, it, vi } from "vitest";
import { SessionViewerPage } from "./SessionViewerPage";

const route = vi.hoisted(() => ({ path: "", navigate: vi.fn() }));
const scrollToIndex = vi.hoisted(() => vi.fn());
const renderedMessageApi = {
	abilities: { listOpenMarketplaces: async () => ({ abilities: [] }) },
	skills: { list: async () => [] },
};

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof Router>()),
	useNavigate: () => route.navigate,
	useParams: () => ({ path: encodeURIComponent(route.path) }),
	useSearch: () => ({}),
}));

vi.mock("react-virtuoso", async (importOriginal) => ({
	...(await importOriginal<typeof VirtuosoModule>()),
	Virtuoso: ({ data = [], firstItemIndex = 0, itemContent, ref }: VirtuosoModule.VirtuosoProps<ChatConversationItem, unknown> & {
		ref: Ref<Pick<VirtuosoModule.VirtuosoHandle, "scrollToIndex">>;
	}) => {
		const [targetIndex, setTargetIndex] = useState<number | "LAST">("LAST");
		useImperativeHandle(ref, () => ({
			scrollToIndex: (target) => {
				scrollToIndex(target);
				if (typeof target === "number") setTargetIndex(target);
				else if ("index" in target) setTargetIndex(target.index);
			},
		}));
		const index = targetIndex === "LAST" ? data.length - 1 : targetIndex;
		const item = data[index];
		return <div>{item && itemContent?.(index + firstItemIndex, item, undefined)}</div>;
	},
}));

function transcript(entryId: string, text: string): { history: HistoryEntry[] } {
	return {
		history: [
			{
				type: "message",
				entryId,
				message: {
					...createAssistantMessage({ api: "openai-completions", provider: "openai", model: "test" }, { timestamp: 1 }),
					content: [{ type: "text", text }],
				},
			},
		],
	};
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	scrollToIndex.mockClear();
});

it("shows only the selected Claw transcript's deliveries and jumps to its source across same-directory switches", async () => {
	initI18n();
	await i18n.changeLanguage("zh");
	const cwd = "/claw";
	const firstPath = `${cwd}/first.jsonl`;
	const secondPath = `${cwd}/second.jsonl`;
	const first = transcript("first-source", "[First file](./first.md)");
	const second = transcript("second-source", "[Second link](https://second.test/)");
	let resolveSecond!: (snapshot: typeof second) => void;
	const pendingSecond = new Promise<typeof second>((resolve) => { resolveSecond = resolve; });
	const subscriptions = new Map<string, (snapshot: typeof first) => void>();
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(360);
	vi.stubGlobal("ResizeObserver", class {
		observe() {}
		disconnect() {}
	});
	vi.stubGlobal("agent567", {
		...renderedMessageApi,
		fs: {
			readDir: async () => [],
			watchDir: vi.fn(),
			unwatchDir: vi.fn(),
			onDirChanged: () => vi.fn(),
		},
		models: { get: async () => ({}), fetchRemote: async () => ({}) },
		session: {
			openViewer: (path: string) => (path === firstPath ? Promise.resolve(first) : pendingSecond),
			subscribeViewer: async (path: string, onUpdate: (snapshot: typeof first) => void) => {
				subscriptions.set(path, onUpdate);
				return vi.fn();
			},
		},
	});
	const store = createStore();
	store.set(defaultImConversationCwdAtom, cwd);
	store.set(knowledgeProcessingCwdAtom, "/knowledge");
	store.set(activityPanelOpenAtom, true);
	store.set(activeSessionAtom, { cwd, runtimeId: "desktop", sessionPath: `${cwd}/desktop.jsonl` });
	store.set(chatMessagesAtom, [
		{
			kind: "agent",
			role: "assistant",
			id: "desktop-reply",
			turnId: "desktop-turn",
			authorId: "agent",
			phase: "completed",
			blocks: [{ type: "text", id: "text", text: "[Desktop file](./desktop.md)" }],
		},
	]);
	const page = (
		<Provider store={store}>
			<SessionViewerPage />
		</Provider>
	);
	route.path = firstPath;
	const mounted = render(page);
	const user = userEvent.setup();
	await user.click(await screen.findByRole("tab", { name: "交付" }));
	const deliveries = screen.getByRole("region", { name: "文件与链接" });
	await user.click(await within(deliveries).findByRole("button", { name: /^First file/ }));
	expect(store.get(filePreviewAtom)).toMatchObject({ path: `${cwd}/first.md` });
	expect(screen.queryByRole("button", { name: /^Desktop file/ })).toBeNull();
	const oldSubscription = subscriptions.get(firstPath);
	expect(oldSubscription).toBeDefined();

	route.path = secondPath;
	mounted.rerender(<Provider store={store}><SessionViewerPage /></Provider>);
	expect(screen.queryByRole("button", { name: /^First file/ })).toBeNull();
	await act(async () => {
		oldSubscription?.(transcript("old-source", "[Late file](./late.md)"));
	});
	expect(screen.queryByRole("button", { name: /^Late file/ })).toBeNull();
	await act(async () => {
		resolveSecond(second);
	});
	expect(await screen.findByRole("button", { name: /^Second link/ })).toBeTruthy();
	expect(screen.queryByRole("button", { name: /^Late file/ })).toBeNull();
	expect(screen.getByRole("button", { name: "全部 · 1" })).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "查看来源" }));
	await waitFor(() => expect(scrollToIndex).toHaveBeenCalledWith({ index: 0, align: "center", behavior: "smooth" }));
});

it("focuses a historical reply only after it loads and reveals its collapsed matching text when opened again", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const path = "/claw/search.jsonl";
	const withTool: HistoryEntry = {
		type: "message",
		entryId: "later-assistant-entry",
		message: {
			...createAssistantMessage({ api: "openai-completions", provider: "openai", model: "test" }, { timestamp: 2 }),
			content: [
				{ type: "text", text: "The archived match" },
				{ type: "toolCall", id: "tool-1", name: "read", arguments: {} },
			],
		},
	};
	const snapshot = {
		history: [
			...transcript("first-assistant-entry", "Earlier reply text").history,
			withTool,
			...transcript("conclusion", "Final answer").history,
			{ type: "message", entryId: "newest", message: { role: "user", content: "Newest message", timestamp: 3 } },
		] satisfies HistoryEntry[],
	};
	let resolveHistory!: (data: typeof snapshot) => void;
	const history = new Promise<typeof snapshot>((resolve) => { resolveHistory = resolve; });
	const openViewer = vi.fn(() => history);
	vi.stubGlobal("ResizeObserver", class {
		observe() {}
		disconnect() {}
	});
	vi.stubGlobal("agent567", {
		...renderedMessageApi,
		models: { get: async () => ({}), fetchRemote: async () => ({}) },
		session: { openViewer, subscribeViewer: async () => vi.fn() },
	});
	const store = createStore();
	store.set(activityPanelOpenAtom, false);
	route.path = path;
	const selectHit = (entryId: string) => store.set(sessionSearchFocusAtom, { entryId, sessionPath: path, runtimeId: null });
	selectHit("later-assistant-entry");
	render(<Provider store={store}><SessionViewerPage /></Provider>);
	expect(screen.queryByText("The archived match")).toBeNull();
	expect(scrollToIndex).not.toHaveBeenCalled();
	await act(async () => resolveHistory(snapshot));

	const matchingText = await screen.findByText("The archived match");
	const row = matchingText.closest('[data-entry-id="first-assistant-entry"]');
	expect(row).not.toBeNull();
	expect(document.activeElement).toBe(row);
	await userEvent.setup().click(screen.getByRole("button", { name: /^Collapse process/ }));
	expect(screen.queryByText("The archived match")).toBeNull();
	act(() => selectHit("later-assistant-entry"));
	expect(await screen.findByText("The archived match")).toBeTruthy();
	expect(document.activeElement).toBe(row);
	expect(openViewer).toHaveBeenCalledOnce();
	await waitFor(() => expect(scrollToIndex).toHaveBeenCalledTimes(2));

	scrollToIndex.mockClear();
	act(() => selectHit("stale-entry"));
	await waitFor(() => expect(store.get(sessionSearchFocusAtom)).toBeNull());
	expect(scrollToIndex).not.toHaveBeenCalled();
	expect(screen.getByText("The archived match")).toBeTruthy();
});
