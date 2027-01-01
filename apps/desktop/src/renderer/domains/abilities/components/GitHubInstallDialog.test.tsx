// @vitest-environment jsdom
import { i18n, initI18n } from "@shared/i18n";
import {
	activeInputActionIdsAtom,
	defaultConversationCwdAtom,
	pluginInputActionsAtom,
	inputValueAtom,
	switchSessionInputDraftScope,
} from "@shared/store/atoms";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AbilitiesModel } from "../types";
import { GitHubInstallDialog, githubUpdateAddress } from "./GitHubInstallDialog";
import { MakePluginDialog } from "./MakePluginDialog";
import { AbilityIcon } from "./AbilityIcon";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
const paint = vi.hoisted(() => vi.fn(async () => "painted"));
vi.mock("@shared/lib/committed-paint", () => ({ waitForCommittedPaint: paint }));
const inspectGitHub = vi.fn();
const installGitHub = vi.fn();
const discardGitHub = vi.fn(async () => {});
const model = { allItems: [], refreshLocalInstallState: vi.fn(async () => {}) } as unknown as AbilitiesModel;
const repository = "https://github.com/org/demo";
const skill = {
	type: "skill",
	slug: "demo",
	key: "skill:demo",
	title: "Docs",
	status: "update",
	commands: [],
	permissions: [],
};
const source = { ...skill, type: "plugin", slug: "tool", title: "Tool", key: "plugin:tool", status: "source" };
beforeEach(async () => {
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { abilities: { inspectGitHub, installGitHub, discardGitHub }, plugins: { setContributionMode: vi.fn() } },
	});
	initI18n();
	await i18n.changeLanguage("en");
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

it("shows inspection before I/O, selects only ready packages and preserves the choices for retry", async () => {
	let release!: () => void;
	paint.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				release = () => resolve("painted");
			}),
	);
	inspectGitHub.mockResolvedValue({ repository, candidates: [skill, source] });
	installGitHub.mockRejectedValueOnce(new Error("github-install:network"));
	const user = userEvent.setup();
	const view = render(<GitHubInstallDialog model={model} onClose={vi.fn()} onBuild={vi.fn()} />);
	await user.type(screen.getByRole("textbox", { name: "GitHub address" }), repository);
	await user.click(screen.getByRole("button", { name: "Find abilities" }));
	expect(screen.getByRole("status").textContent).toContain("Checking");
	expect(inspectGitHub).not.toHaveBeenCalled();
	await act(async () => release());
	expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /Tool/ }).disabled).toBe(true);
	const choice = screen.getByRole<HTMLInputElement>("checkbox", { name: /Docs/ });
	expect(choice.checked).toBe(false);
	await user.click(choice);
	await user.click(screen.getByRole("button", { name: /Install or update/ }));
	expect((await screen.findByRole("alert")).textContent).toContain("connection");
	expect(choice.checked).toBe(true);
	await user.click(screen.getByRole("button", { name: /Install or update/ }));
	expect(await screen.findByText("Completed 1")).toBeTruthy();
	expect(installGitHub.mock.calls).toEqual(Array(2).fill([inspectGitHub.mock.calls[0][0], "skill:demo"]));
	expect(choice.disabled).toBe(true);
	view.unmount();
	expect(discardGitHub).toHaveBeenCalledWith(inspectGitHub.mock.calls[0][0]);
});
it("reviews each installed plugin before applying the user's grants", async () => {
	const user = userEvent.setup();
	const candidates = ["one", "two"].map((slug) => ({
		...source,
		slug,
		title: slug,
		key: "plugin:" + slug,
		status: "available",
		permissions: ["storage.read"],
	}));
	inspectGitHub.mockResolvedValue({ repository, candidates });
	const grant = vi.fn(async () => {});
	const host = {
		...model,
		applyPluginSetup: grant,
		refreshLocalInstallState: async () => {
			host.allItems = candidates.map((entry) => ({
				...entry,
				id: entry.key,
				installed: true,
				enabled: false,
				repositoryOrigin: { repository },
				grantedPermissions: [],
				grantedCommands: [],
			})) as unknown as AbilitiesModel["allItems"];
		},
	};
	render(<GitHubInstallDialog initialAddress={repository} model={host} onClose={vi.fn()} onBuild={vi.fn()} />);
	for (const box of await screen.findAllByRole("checkbox")) await user.click(box);
	await user.click(screen.getByRole("button", { name: /Install or update/ }));
	expect(await screen.findByText("one")).toBeTruthy();
	expect(grant).not.toHaveBeenCalled();
	await user.click(screen.getAllByRole("switch")[1]);
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	expect(await screen.findByText("two")).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	expect(grant.mock.calls).toEqual([
		[expect.objectContaining({ slug: "one" }), expect.objectContaining({ grantedPermissions: [] })],
		[expect.objectContaining({ slug: "two" }), expect.objectContaining({ grantedPermissions: ["storage.read"] })],
	]);
});
it("discards a pending scan when the address changes and reconstructs the original update scope", async () => {
	const origin = {
		kind: "github-repository" as const,
		repository,
		repositoryId: 1,
		ref: "dev/branch",
		directory: "tool kit",
		fingerprint: "a".repeat(64),
	};
	expect(githubUpdateAddress(origin)).toBe(repository + "/tree/dev/branch/tool%20kit");
	expect(githubUpdateAddress({ ...origin, releaseTag: "v1" })).toBe(repository + "/releases");
	let finish!: () => void;
	inspectGitHub.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finish = () => resolve({ repository, candidates: [skill] });
			}),
	);
	const user = userEvent.setup();
	render(<GitHubInstallDialog initialAddress={repository} model={model} onClose={vi.fn()} onBuild={vi.fn()} />);
	await waitFor(() => expect(inspectGitHub).toHaveBeenCalledWith(expect.any(String), repository));
	await user.clear(screen.getByRole("textbox"));
	await act(async () => finish());
	expect(screen.queryByRole("checkbox")).toBeNull();
	expect(discardGitHub).toHaveBeenCalled();
});
it("opens an editable workbench draft with a named project and preserves earlier text", async () => {
	const store = getDefaultStore();
	store.set(defaultConversationCwdAtom, "/work");
	const toggle = vi.fn();
	store.set(pluginInputActionsAtom, [
		{
			actionId: "plugin-workbench:mode",
			pluginId: "plugin-workbench",
			label: "Workbench",
			hardIsolation: true,
			onToggle: toggle,
		},
	]);
	switchSessionInputDraftScope("new:/work");
	store.set(inputValueAtom, "existing");
	const user = userEvent.setup();
	render(<MakePluginDialog onClose={vi.fn()} />);
	await user.type(screen.getByRole("textbox", { name: /Plugin name/ }), "Planner");
	await user.type(screen.getByRole("textbox", { name: /What should/ }), "Summarize tasks");
	await user.click(screen.getByText(/How do I export/));
	expect(screen.getByText(/Attach the package/)).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "Start in a new chat" }));
	await waitFor(() => expect(store.get(activeInputActionIdsAtom).has("plugin-workbench:mode")).toBe(true));
	expect(toggle).toHaveBeenCalledWith(true);
	expect(navigate).toHaveBeenCalledWith({ to: "/new-session", search: { cwd: "%2Fwork" } });
	expect(store.get(inputValueAtom)).toMatch(
		/existing[\s\S]*Planner[\s\S]*Summarize tasks[\s\S]*\.567plugin[\s\S]*publish-ability/,
	);
});
it("keeps a source review draft static until the user approves execution", async () => {
	const store = getDefaultStore();
	store.set(defaultConversationCwdAtom, "/review");
	store.set(pluginInputActionsAtom, [
		{ actionId: "plugin-workbench:mode", pluginId: "plugin-workbench", label: "Workbench" },
	]);
	switchSessionInputDraftScope("new:/review");
	store.set(inputValueAtom, "");
	render(<MakePluginDialog source={repository} onClose={vi.fn()} />);
	await userEvent.click(screen.getByRole("button", { name: "Start in a new chat" }));
	await waitFor(() => expect(store.get(inputValueAtom)).toContain(repository));
	expect(store.get(inputValueAtom)).toContain("wait for my approval before running any code");
	expect(store.get(inputValueAtom)).not.toContain("then build");
});

it("keeps an icon fallback through failure and switches to the next asynchronous image", () => {
	const view = render(<AbilityIcon type="plugin" icon="https://example.org/a.png" />);
	const image = screen.getByRole("presentation");
	expect(image.getAttribute("decoding")).toBe("async");
	fireEvent.error(image);
	expect(screen.queryByRole("presentation")).toBeNull();
	view.rerender(<AbilityIcon type="plugin" icon="https://example.org/b.png" />);
	fireEvent.load(screen.getByRole("presentation"));
	expect(screen.getByRole("presentation").getAttribute("src")).toContain("b.png");
});
