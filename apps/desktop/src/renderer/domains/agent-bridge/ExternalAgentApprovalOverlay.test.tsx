// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import { getShortcutScopeStack } from "@shared/shortcuts";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "jotai";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { DesktopAgentApproval, DesktopAgentBridgeApi } from "@/shared/agent-bridge-ipc";
import { RootGlobalOverlays } from "../../root-layout/RootGlobalOverlays";
import { ExternalAgentApprovalOverlay } from "./ExternalAgentApprovalOverlay";

vi.mock("../plugins/components/PluginGlobalSlotHost", () => ({ PluginGlobalSlotHost: () => null }));
vi.mock("../setup-wizard", () => ({ SetupWizard: () => null }));

const dialogTitle = "Review an external client operation";

function approval(overrides: Partial<DesktopAgentApproval> = {}): DesktopAgentApproval {
	return {
		approvalId: "approval-a",
		requestId: "delivery-a",
		expiresAt: Date.now() + 60_000,
		scope: { client: "claude", hostId: "build-box", project: "ssh://build-box/srv/project" },
		sessionTitle: "Prepare release",
		kind: "command",
		title: "Inspect project status",
		details: "git status\n<example>literal tool text</example>",
		...overrides,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function installApprovalBridge(initial: readonly DesktopAgentApproval[] = []) {
	let pending = initial;
	let onChanged: (() => void) | undefined;
	const unsubscribe = vi.fn(() => {
		onChanged = undefined;
	});
	const list = vi.fn<DesktopAgentBridgeApi["listApprovals"]>(async () => {
		expect(onChanged).toBeTypeOf("function");
		return pending;
	});
	const respond = vi.fn<DesktopAgentBridgeApi["respondToApproval"]>(async (id) => {
		pending = pending.filter((item) => item.approvalId !== id);
		onChanged?.();
		return true;
	});
	const subscribe = vi.fn<DesktopAgentBridgeApi["onApprovalsChanged"]>((listener) => {
		onChanged = listener;
		return unsubscribe;
	});
	vi.stubGlobal("agent567", {
		agentBridge: { listApprovals: list, respondToApproval: respond, onApprovalsChanged: subscribe },
	});
	return {
		list,
		respond,
		unsubscribe,
		change(next: readonly DesktopAgentApproval[]) {
			pending = next;
			onChanged?.();
		},
	};
}

beforeAll(async () => {
	initI18n();
	await i18n.changeLanguage("en");
});

afterEach(() => {
	cleanup();
	getShortcutScopeStack().resetForTests();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it("opens an approval in global overlays even when the settings page is absent", async () => {
	const request = approval();
	const bridge = installApprovalBridge();
	const subscribe = () => () => {};
	Object.assign(window.agent567, {
		appLifecycle: { onDesignShareOpen: subscribe },
		ssh: { onPromptRequest: subscribe, onPromptCancelled: subscribe },
		actionApproval: { onRequest: subscribe, onTimeout: subscribe },
	});
	const user = userEvent.setup();
	const router = createRouter({
		history: createMemoryHistory({ initialEntries: ["/"] }),
		routeTree: createRootRoute({
			component: () => (
				<>
					<h1>Workspace</h1>
					<RootGlobalOverlays />
				</>
			),
		}),
	});
	await router.load();
	render(
		<Provider>
			<RouterProvider router={router} />
		</Provider>,
	);
	expect(await screen.findByRole("heading", { name: "Workspace" })).toBeTruthy();
	await act(async () => bridge.change([request]));
	const modal = within(await screen.findByRole("dialog", { name: dialogTitle }));
	await user.click(modal.getByRole("button", { name: "Deny" }));
	expect(bridge.respond).toHaveBeenCalledExactlyOnceWith(request.approvalId, false);
	expect(screen.getByRole("heading", { name: "Workspace" })).toBeTruthy();
});

it("shows one approval and records only explicit decisions for the displayed request", async () => {
	const first = approval({ hostLabel: "Build server" });
	const next = approval({
		approvalId: "approval-b",
		requestId: "delivery-b",
		expiresAt: first.expiresAt + 5000,
		scope: { client: "opencode", hostId: null, project: "/home/project" },
		sessionTitle: undefined,
		kind: "file_change",
		title: "Update project notes",
		details: "notes.md",
	});
	const bridge = installApprovalBridge();
	const heldDecision = deferred<boolean>();
	bridge.respond.mockReturnValueOnce(heldDecision.promise);
	const underlyingShortcut = vi.fn();
	getShortcutScopeStack().register({
		id: "test-app",
		kind: "app",
		getBindings: () => [{ key: "enter", run: underlyingShortcut }],
	});
	const user = userEvent.setup();
	const { unmount } = render(
		<>
			<button type="button">Open a project</button>
			<ExternalAgentApprovalOverlay />
		</>,
	);
	const underlying = screen.getByRole("button", { name: "Open a project" });
	underlying.focus();
	await act(async () => bridge.change([next, first]));
	const modal = within(await screen.findByRole("dialog", { name: dialogTitle }));
	expect(modal.getByText("Claude Code")).toBeTruthy();
	expect(modal.getByText("SSH · Build server")).toBeTruthy();
	expect(modal.getByText("ssh://build-box/srv/project")).toBeTruthy();
	expect(modal.getByText("Prepare release")).toBeTruthy();
	expect(modal.getByText("Run a command")).toBeTruthy();
	expect(modal.getByRole("heading", { name: first.title })).toBeTruthy();
	const details = modal.getByText(first.details, { normalizer: (value) => value });
	expect(details.textContent).toBe(first.details);
	expect(details.children).toHaveLength(0);
	expect(modal.queryByText(next.title)).toBeNull();
	expect(modal.getAllByRole("button")).toHaveLength(2);
	expect(document.activeElement).toBe(modal.getByRole("heading", { name: dialogTitle }));
	await user.tab();
	const operation = modal.getByRole("region", { name: first.title });
	expect(document.activeElement).toBe(operation);
	operation.scrollTop = 100;
	await user.keyboard("{Enter}{Escape}");
	fireEvent.pointerDown(document.body, { button: 0, pointerType: "mouse" });
	expect(underlyingShortcut).not.toHaveBeenCalled();
	expect(bridge.respond).not.toHaveBeenCalled();
	expect(modal.getByRole("heading", { name: first.title })).toBeTruthy();

	const allow = modal.getByRole<HTMLButtonElement>("button", { name: "Allow once" });
	await user.dblClick(allow);
	expect(allow.disabled).toBe(true);
	expect(bridge.respond).toHaveBeenCalledExactlyOnceWith(first.approvalId, true);
	await act(async () => heldDecision.resolve(true));
	// The next list still includes the answered request. It must not reopen.
	expect(await modal.findByRole("heading", { name: next.title })).toBeTruthy();
	expect(document.activeElement).toBe(modal.getByRole("heading", { name: dialogTitle }));
	expect(modal.getByRole("region", { name: next.title }).scrollTop).toBe(0);
	expect(modal.getByText("OpenCode")).toBeTruthy();
	expect(modal.getByText("This computer")).toBeTruthy();
	expect(modal.getByText("No session title provided")).toBeTruthy();
	await user.click(modal.getByRole("button", { name: "Deny" }));
	expect(bridge.respond.mock.calls).toEqual([
		[first.approvalId, true],
		[next.approvalId, false],
	]);
	expect(screen.queryByRole("dialog")).toBeNull();
	await act(async () => {});
	expect(document.activeElement).toBe(underlying);
	unmount();
	expect(bridge.unsubscribe).toHaveBeenCalledOnce();
});

it("ignores an older list after a change and blocks stale clicks before the next list resolves", async () => {
	const staleList = deferred<readonly DesktopAgentApproval[]>();
	const disconnected = deferred<readonly DesktopAgentApproval[]>();
	const bridge = installApprovalBridge();
	bridge.list.mockReturnValueOnce(staleList.promise);
	render(<ExternalAgentApprovalOverlay />);
	const current = approval({ approvalId: "current", title: "Current tool", kind: "tool" });
	await act(async () => bridge.change([current]));
	expect(screen.getByRole("heading", { name: current.title })).toBeTruthy();
	expect(screen.getByText("SSH · build-box")).toBeTruthy();
	await act(async () => staleList.resolve([approval()]));
	expect(screen.getByRole("heading", { name: current.title })).toBeTruthy();

	const allow = screen.getByRole<HTMLButtonElement>("button", { name: "Allow once" });
	bridge.list.mockReturnValueOnce(disconnected.promise);
	act(() => {
		bridge.change([]);
		fireEvent.click(allow);
	});
	expect(allow.disabled).toBe(true);
	expect(bridge.respond).not.toHaveBeenCalled();
	await act(async () => disconnected.resolve([]));
	expect(screen.queryByRole("dialog")).toBeNull();
});

it("closes expired requests locally without sending a decision", async () => {
	vi.useFakeTimers();
	const expired = approval({ expiresAt: Date.now() });
	const next = approval({ approvalId: "next", expiresAt: Date.now() + 500, title: "About to expire" });
	const bridge = installApprovalBridge([expired, next]);
	await act(async () => render(<ExternalAgentApprovalOverlay />));
	expect(screen.getByRole("heading", { name: next.title })).toBeTruthy();
	await act(async () => vi.advanceTimersByTimeAsync(500));
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(bridge.respond).not.toHaveBeenCalled();
});

it("allows an explicit retry after a response error and closes when the host reports it is no longer pending", async () => {
	const request = approval();
	const bridge = installApprovalBridge([request]);
	bridge.respond.mockRejectedValueOnce(new Error("IPC interrupted")).mockResolvedValueOnce(false);
	const user = userEvent.setup();
	render(<ExternalAgentApprovalOverlay />);
	const deny = await screen.findByRole<HTMLButtonElement>("button", { name: "Deny" });
	await user.click(deny);
	expect((await screen.findByRole("alert")).textContent).toContain("Could not confirm the decision");
	expect(deny.disabled).toBe(false);
	await user.click(deny);
	expect(bridge.respond.mock.calls).toEqual([
		[request.approvalId, false],
		[request.approvalId, false],
	]);
	expect(screen.queryByRole("dialog")).toBeNull();
});

it("stays inactive with a legacy bridge stub", () => {
	const list = vi.fn();
	vi.stubGlobal("agent567", { agentBridge: { listApprovals: list } });
	render(<ExternalAgentApprovalOverlay />);
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(list).not.toHaveBeenCalled();
});
