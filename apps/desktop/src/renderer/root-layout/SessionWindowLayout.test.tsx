// @vitest-environment jsdom
import { createAssistantMessage } from "@567agent/ai";
import type { DesktopApi } from "@preload/api";
import { initI18n } from "@shared/i18n";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { sessionViewerApi } from "../../preload/session-viewer-api";
import { SessionViewerPage } from "../domains/conversation/components/SessionViewerPage";
import { SessionViewerWindow } from "./SessionWindowLayout";

vi.mock("react-virtuoso", async (load) => ({
	...(await load<typeof import("react-virtuoso")>()),
	Virtuoso: ({
		data = [],
		itemContent,
	}: {
		data: unknown[];
		itemContent: (index: number, entry: unknown) => React.ReactNode;
	}) => <div>{data.length ? itemContent(0, data[0]) : null}</div>,
}));

afterEach(() => vi.unstubAllGlobals());

function renderTranscript(isLoggedIn: boolean, mode = "viewer") {
	vi.stubGlobal("scrollTo", vi.fn());
	initI18n();
	const path = "C:/history/中文 #1.jsonl";
	const openViewer = vi.fn(async () => ({
		history: [
			{
				type: "message",
				entryId: "entry",
				message: {
					...createAssistantMessage(
						{ api: "openai-completions", provider: "openai", model: "fixture" },
						{ timestamp: 1 },
					),
					content: [{ type: "text", text: "Viewer fixture" }],
				},
			},
		],
	}));
	const release = vi.fn();
	let notify = (_event: { isLoggedIn: boolean }) => {};
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			disconnect() {}
		},
	);
	vi.stubGlobal(
		"agent567",
		sessionViewerApi({
			session: { openViewer, subscribeViewer: async () => release },
			api567: {
				getStatus: async () => ({ isLoggedIn }),
				onStatusChanged: (callback: typeof notify) => {
					notify = callback;
					return vi.fn();
				},
			},
			window: { sessionTarget: async () => ({ mode, sessionPath: path }) },
			appLifecycle: {},
			i18n: {},
		} as unknown as DesktopApi),
	);
	const root = createRootRoute({ component: SessionViewerWindow });
	const index = createRoute({ getParentRoute: () => root, path: "/", component: () => <div>Unexpected page</div> });
	const viewer = createRoute({ getParentRoute: () => root, path: "/viewer/$path", component: SessionViewerPage });
	const router = createRouter({
		routeTree: root.addChildren([index, viewer]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	render(<RouterProvider router={router} />);
	return { path, openViewer, release, logout: () => notify({ isLoggedIn: false }) };
}

it.each([
	[false, "viewer"],
	[true, "interactive"],
] as const)("blocks transcript access for login=%s and mode=%s", async (loggedIn, mode) => {
	const { openViewer } = renderTranscript(loggedIn, mode);
	expect(await screen.findByRole("alert")).toBeTruthy();
	expect(openViewer).not.toHaveBeenCalled();
});

it("mounts a read-only transcript on the minimal preload surface and releases it on logout", async () => {
	const { path, openViewer, release, logout } = renderTranscript(true);
	expect(await screen.findByText("Viewer fixture")).toBeTruthy();
	expect(openViewer).toHaveBeenCalledWith(path);
	expect(screen.queryByText("Unexpected page")).toBeNull();
	act(logout);
	await waitFor(() => expect(release).toHaveBeenCalledOnce());
	expect(screen.queryByText("Viewer fixture")).toBeNull();
});
