// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type {
	DesktopAgentBridgeApi,
	DesktopAgentDelivery,
	DesktopAgentSession,
} from "../../../shared/agent-bridge-ipc";
import { AgentBridgePage } from "./AgentBridgePage";

const defaultConfig = { get: async () => ({}) };
const project = "ssh://build/srv/contract";
const session = {
	displayId: "thread-a",
	selectionId: "selection-a",
	title: "Design review",
	section: { id: "work", name: "Work" },
};
const other = {
	displayId: "thread-b",
	selectionId: "selection-b",
	title: "Unrelated session",
	section: { id: "other", name: "Other" },
};

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it("persists the ACP permission mode independently of message sending and keeps the default review mode", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	let mode: "review" | "ask" | "deny" = "review";
	const get = vi.fn(async () => ({ agentBridgeApprovalMode: mode }));
	const set = vi
		.fn(async (patch: { agentBridgeApprovalMode: typeof mode }) => {
			mode = patch.agentBridgeApprovalMode;
		})
		.mockRejectedValueOnce(new Error("Write failed"));
	vi.stubGlobal("agent567", {
		config: { get, set },
		agentBridge: { sources: async () => ({ clients: [{ id: "codex", label: "Codex" }], hosts: [], projects: [] }) },
	});
	const user = userEvent.setup();
	const page = render(<AgentBridgePage />);
	const approvalLabel = "External Agent operation access";
	const sending = screen.getByRole("switch", { name: "Allow messages to external Agents" });
	const approvals = screen.getByRole<HTMLSelectElement>("combobox", { name: approvalLabel });
	await waitFor(() => expect(approvals.disabled).toBe(false));
	expect(approvals.value).toBe("review");
	expect(sending.getAttribute("aria-checked")).toBe("false");
	expect(screen.getByText(/Review mode automatically allows verified read-only requests/)).toBeTruthy();
	await user.selectOptions(approvals, "ask");
	await screen.findByText("Could not save the operation approval setting. Try again.");
	expect(approvals.value).toBe("review");
	await user.selectOptions(approvals, "ask");
	await waitFor(() => expect(approvals.value).toBe("ask"));
	expect(sending.getAttribute("aria-checked")).toBe("false");
	expect(set.mock.calls).toEqual([[{ agentBridgeApprovalMode: "ask" }], [{ agentBridgeApprovalMode: "ask" }]]);

	page.unmount();
	render(<AgentBridgePage />);
	const restored = screen.getByRole<HTMLSelectElement>("combobox", { name: approvalLabel });
	await waitFor(() => expect(restored.value).toBe("ask"));
	await user.selectOptions(restored, "deny");
	await waitFor(() => expect(restored.value).toBe("deny"));
	expect(set).toHaveBeenLastCalledWith({ agentBridgeApprovalMode: "deny" });
});

it("distinguishes a missing Codex installation from a project that has no Codex sessions after refresh", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const catalog = vi
		.fn<DesktopAgentBridgeApi["catalog"]>()
		.mockRejectedValueOnce(new Error("Could not find codex on this computer."))
		.mockResolvedValueOnce({ sessions: [] });
	const sources = vi.fn(async () => ({
		clients: [{ id: "codex", label: "Codex" }],
		hosts: [],
		projects: [{ path: "/local", hostId: null }],
	}));
	vi.stubGlobal("agent567", { config: defaultConfig, agentBridge: { sources, catalog, saved: async () => [] } });
	const user = userEvent.setup();
	render(<AgentBridgePage />);
	expect(screen.getByRole("heading", { name: "External Session Bridge" })).toBeTruthy();
	expect(sources).not.toHaveBeenCalled();
	await screen.findByRole("option", { name: "/local" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "/local");
	expect((await screen.findByRole("alert")).textContent).toContain("Could not find codex");
	await user.click(screen.getByRole("button", { name: "Refresh clients and sessions" }));
	await screen.findByText(/Choose the folder where the sessions were created/);
	expect(screen.queryByRole("alert")).toBeNull();
});

it("saves a local Codex session, opens its dedicated branch, and checks its delivery without sending again", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const branch = { ...other, title: "Design review branch", forkedFrom: session.displayId };
	let saved: (typeof session)[] = [];
	const setSaved = vi.fn(async () => {
		saved = [session];
	});
	const initial = {
		requestId: "pending",
		codexTurnId: "turn-1",
		status: "unconfirmed",
		prompt: "Check progress",
		updatedAt: Date.now(),
	} as const;
	const status = vi
		.fn<DesktopAgentBridgeApi["status"]>()
		.mockImplementation(async (_scope, id) => (id === branch.selectionId ? initial : null));
	const send = vi.fn();
	vi.stubGlobal("agent567", {
		config: defaultConfig,
		agentBridge: {
			sources: async () => ({
				clients: [{ id: "codex", label: "Codex" }],
				hosts: [],
				projects: [{ path: "/local", hostId: null }],
			}),
			catalog: async () => ({ sessions: [session] }),
			saved: async () => saved,
			setSaved,
			fork: async () => {
				saved = [branch, session];
				return branch;
			},
			status,
			send,
		},
	});
	const user = userEvent.setup();
	render(<AgentBridgePage />);
	await screen.findByRole("option", { name: "/local" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "/local");
	await user.click(await screen.findByRole("button", { name: /Design review/ }));
	await user.click(await screen.findByRole("button", { name: "Save session" }));
	await screen.findByRole("button", { name: "Remove from saved" });
	await user.click(screen.getByRole("button", { name: "Create 567 Agent branch" }));
	await screen.findByRole("heading", { name: "Design review branch" });
	expect(screen.getByText(`Branched from ${session.displayId}`)).toBeTruthy();
	await screen.findByText("Codex accepted the message.");
	status.mockResolvedValue({ ...initial, status: "completed", text: "Verified reply" });
	await user.click(await screen.findByRole("button", { name: "Check status" }));
	await screen.findByText("Verified reply");
	await user.click(screen.getByRole("button", { name: "Back to sessions" }));
	const savedList = await screen.findByRole("list", { name: "Saved sessions" });
	await within(savedList).findByRole("button", { name: /Design review branch.*Dedicated branch/ });
	expect(send).not.toHaveBeenCalled();
});

it("shows a finished local branch in saved sessions without reopening details after back", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const branch = { ...other, title: "Design review branch", forkedFrom: session.displayId };
	const pendingFork = deferred<DesktopAgentSession>();
	let saved: DesktopAgentSession[] = [];
	const fork = vi.fn(async () => {
		const result = await pendingFork.promise;
		saved = [result];
		return result;
	});
	vi.stubGlobal("agent567", {
		config: defaultConfig,
		agentBridge: {
			sources: async () => ({
				clients: [{ id: "codex", label: "Codex" }],
				hosts: [],
				projects: [{ path: "/local", hostId: null }],
			}),
			catalog: async () => ({ sessions: [session] }),
			saved: async () => saved,
			status: async () => null,
			fork,
		},
	});
	const user = userEvent.setup();
	render(<AgentBridgePage />);
	await screen.findByRole("option", { name: "/local" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "/local");
	await user.click(await screen.findByRole("button", { name: /Design review/ }));
	await user.click(screen.getByRole("button", { name: "Create 567 Agent branch" }));
	await waitFor(() => expect(fork).toHaveBeenCalledOnce());
	await user.click(screen.getByRole("button", { name: "Back to sessions" }));
	await act(async () => pendingFork.resolve(branch));

	const list = await screen.findByRole("list", { name: "Saved sessions" });
	expect(within(list).getByRole("button", { name: /Design review branch.*Dedicated branch/ })).toBeTruthy();
	expect(screen.queryByRole("region", { name: "Session delivery" })).toBeNull();
});

it("stores a user-selected local CLI path and refreshes the client", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const setExecutablePath = vi.fn<DesktopAgentBridgeApi["setExecutablePath"]>(async () => {});
	const catalog = vi.fn<DesktopAgentBridgeApi["catalog"]>().mockResolvedValue({ sessions: [] });
	const selectFiles = vi.fn(async () => ["/home/user/.opencode/bin/opencode"]);
	vi.stubGlobal("agent567", {
		config: defaultConfig,
		dialog: { selectFiles },
		agentBridge: {
			sources: async () => ({
				clients: [{ id: "opencode", label: "OpenCode", defaultCommand: "opencode" }],
				hosts: [],
				projects: [{ path: "/local", hostId: null }],
			}),
			catalog,
			saved: async () => [],
			setExecutablePath,
		},
	});
	const user = userEvent.setup();
	render(<AgentBridgePage />);
	await screen.findByRole("option", { name: "/local" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "/local");
	await user.click(screen.getByRole("button", { name: "Choose CLI file" }));
	await waitFor(() => expect(setExecutablePath).toHaveBeenCalledWith("opencode", "/home/user/.opencode/bin/opencode"));
});

it("saves an Antigravity desktop session without hiding a CLI session with the same ID", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const desktop = {
		...session,
		title: "Desktop session",
		readOnly: true,
		section: { id: "antigravity", name: "Desktop" },
	};
	const cli = { ...other, displayId: desktop.displayId, title: "CLI session" };
	const saved = vi.fn<DesktopAgentBridgeApi["saved"]>().mockResolvedValueOnce([]).mockResolvedValue([desktop]);
	const setSaved = vi.fn<DesktopAgentBridgeApi["setSaved"]>(async () => {});
	vi.stubGlobal("agent567", {
		config: defaultConfig,
		agentBridge: {
			sources: async () => ({
				clients: [{ id: "antigravity", label: "Antigravity" }],
				hosts: [],
				projects: [{ path: "/local", hostId: null }],
			}),
			catalog: async () => ({ sessions: [desktop, cli] }),
			saved,
			setSaved,
		},
	});
	const user = userEvent.setup();
	render(<AgentBridgePage />);
	await screen.findByRole("option", { name: "/local" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "/local");
	await user.click(await screen.findByRole("button", { name: /Desktop session/ }));
	await user.click(await screen.findByRole("button", { name: "Save session" }));
	await screen.findByRole("button", { name: "Remove from saved" });
	await user.click(screen.getByRole("button", { name: "Back to sessions" }));
	const savedList = await screen.findByRole("list", { name: "Saved sessions" });
	expect(within(savedList).getByRole("button", { name: /Desktop session/ })).toBeTruthy();
	expect(screen.getByRole("button", { name: /CLI session/ })).toBeTruthy();
	expect(setSaved).toHaveBeenCalledWith(
		{ client: "antigravity", hostId: null, project: "/local" },
		desktop.selectionId,
		true,
	);
});

it("shows a detected desktop client when its callable CLI is missing", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	vi.stubGlobal("agent567", {
		config: defaultConfig,
		dialog: { selectFiles: vi.fn(async () => []) },
		agentBridge: {
			sources: async () => ({
				clients: [
					{
						id: "opencode",
						label: "OpenCode",
						defaultCommand: "opencode",
						installation: { kind: "desktop", path: "/opt/OpenCode/ai.opencode.desktop" },
					},
				],
				hosts: [],
				projects: [{ path: "/local", hostId: null }],
			}),
			catalog: vi.fn<DesktopAgentBridgeApi["catalog"]>().mockResolvedValue({ sessions: [] }),
			setExecutablePath: vi.fn<DesktopAgentBridgeApi["setExecutablePath"]>(async () => {}),
		},
	});
	const user = userEvent.setup();
	render(<AgentBridgePage />);
	await screen.findByRole("option", { name: "/local" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "/local");
	await screen.findByText(
		"Detected the client at /opt/OpenCode/ai.opencode.desktop, but no callable CLI is available",
	);
});

it("shows a recoverable empty state if no clients are returned", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const catalog = vi.fn<DesktopAgentBridgeApi["catalog"]>();
	vi.stubGlobal("agent567", {
		config: defaultConfig,
		agentBridge: {
			sources: async () => ({ clients: [], hosts: [], projects: [{ path: "/local", hostId: null }] }),
			catalog,
		},
	});
	const user = userEvent.setup();
	render(<AgentBridgePage />);
	await screen.findByRole("option", { name: "/local" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "/local");
	expect(await screen.findByText("Could not load any clients. Refresh the list and try again.")).toBeTruthy();
	expect(catalog).not.toHaveBeenCalled();
});

async function openPage(
	overrides: Partial<DesktopAgentBridgeApi> = {},
	initialPermission = false,
	rejectFirstSave = false,
) {
	initI18n();
	await i18n.changeLanguage("en");
	const api = {
		sources: vi.fn(async () => ({
			clients: [{ id: "codex", label: "Codex" }],
			hosts: [{ id: "build", label: "SSH build" }],
			projects: [
				{ path: project, name: "Contract", hostId: "build" },
				{ path: "/local", hostId: null },
			],
		})),
		catalog: vi.fn(async () => ({ sessions: [session, other] })),
		status: vi.fn<DesktopAgentBridgeApi["status"]>(async () => null),
		checkAcpDelivery: vi.fn<DesktopAgentBridgeApi["checkAcpDelivery"]>(),
		send: vi.fn<DesktopAgentBridgeApi["send"]>(),
		recent: vi.fn(async () => []),
		history: vi.fn<DesktopAgentBridgeApi["history"]>(async () => ({
			externalSessionId: session.displayId,
			cwd: "/srv/contract",
			messages: [{ role: "assistant", text: "Current plan" }],
			truncated: false,
		})),
		...overrides,
	};
	let enabled: boolean | undefined = initialPermission ? true : undefined;
	const config = {
		get: async () => ({ agentBridgeSendEnabled: enabled }),
		set: vi.fn(async (patch: { agentBridgeSendEnabled: boolean }) => {
			enabled = patch.agentBridgeSendEnabled;
		}),
	};
	if (rejectFirstSave) config.set.mockRejectedValueOnce(new Error("Write failed"));
	vi.stubGlobal("agent567", { agentBridge: api, config });
	const user = userEvent.setup();
	render(<AgentBridgePage />);
	await screen.findByRole("option", { name: "SSH build" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Host" }), "build");
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), project);
	await screen.findByRole("button", { name: /Design review/ });
	await user.selectOptions(screen.getByRole("combobox", { name: "Group" }), "section:work");
	expect(screen.queryByRole("button", { name: /Unrelated session/ })).toBeNull();
	await user.click(screen.getByRole("button", { name: /Design review/ }));
	return { user, api, config };
}

it("reads an existing session with sending off, enables a delivery and can still see history after turning it off", async () => {
	let result: DesktopAgentDelivery | null = null;
	const send = vi.fn<DesktopAgentBridgeApi["send"]>(async ({ requestId, prompt }) => {
		result = { requestId, prompt, status: "running", updatedAt: Date.now() };
		return result;
	});
	const { user, config } = await openPage({ send, status: async () => result });
	const permission = screen.getByRole("switch", { name: "Allow messages to external Agents" });
	const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Send to this session" });
	expect(permission.getAttribute("aria-checked")).toBe("false");
	await user.click(screen.getByRole("button", { name: "Read current context" }));
	await screen.findByText("Current plan");
	await user.type(screen.getByRole("textbox", { name: "Message" }), "Check the contract");
	expect(submit.disabled).toBe(true);
	await user.click(submit);
	expect(send).not.toHaveBeenCalled();
	await user.click(permission);
	await waitFor(() => expect(submit.disabled).toBe(false));
	expect(config.set).toHaveBeenCalledWith({ agentBridgeSendEnabled: true });
	await user.click(submit);
	await screen.findByText("Running");
	expect(send).toHaveBeenCalledWith(
		expect.objectContaining({
			scope: { hostId: "build", project, client: "codex" },
			selectionId: session.selectionId,
			prompt: "Check the contract",
		}),
	);
	const sent = await send.mock.results[0]?.value;
	result = { ...sent!, status: "completed", text: "Contract reviewed" };
	await screen.findByText("Contract reviewed");
	await user.click(permission);
	await waitFor(() => expect(permission.getAttribute("aria-checked")).toBe("false"));
	await user.type(screen.getByRole("textbox", { name: "Message" }), "Another message");
	expect(submit.disabled).toBe(true);
	expect(screen.getByText("Current plan")).toBeTruthy();
	expect(screen.getByText("Contract reviewed")).toBeTruthy();
});

it("sends a selected model ID to the chosen SSH session from settings", async () => {
	const models = vi.fn<DesktopAgentBridgeApi["models"]>().mockResolvedValue({
		options: [{ id: "model-two", label: "Second model" }],
	});
	const send = vi.fn<DesktopAgentBridgeApi["send"]>(async ({ requestId, prompt, model }) => ({
		requestId, prompt, model, status: "completed", updatedAt: 12,
	}));
	const { user } = await openPage({ models, send }, true);
	await user.click(screen.getByRole("button", { name: "Switch model" }));
	await user.click(await screen.findByRole("button", { name: /Second model/ }));
	const scope = { client: "codex", project, hostId: "build" };
	expect(models).toHaveBeenCalledWith(scope, session.selectionId);
	expect(send).not.toHaveBeenCalled();
	await user.type(screen.getByRole("textbox", { name: "Message" }), "Review");
	await user.click(screen.getByRole("button", { name: "Send to this session" }));
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ scope, selectionId: session.selectionId, model: "model-two" }));
});

it("groups history and lets users expand message metadata and auxiliary records independently", async () => {
	const { user } = await openPage({
		history: async () => {
			expect(screen.getByRole<HTMLButtonElement>("button", { name: "Reading…" }).disabled).toBe(true);
			return {
				externalSessionId: session.displayId,
				cwd: "/srv/contract",
				truncated: true,
				messages: [
					{ role: "assistant", text: "Earlier reply" },
					{ role: "user", text: "What's next?" },
					{ role: "thinking", text: "Planning the next step" },
					{ role: "tool", text: "Read notes" },
					{
						role: "assistant",
						text: "Current plan",
						model: "example",
						modelProvider: "provider",
						at: 1700000000000,
						usage: { inputTokens: 18, cachedReadTokens: 0 },
						estimatedCostUsd: 0.012,
					},
				],
			};
		},
	});
	await user.click(screen.getByRole("button", { name: "Read current context" }));
	const history = within(await screen.findByRole("region", { name: "External session context" }));
	const [earlier, current] = history.getAllByRole("listitem");
	expect(within(earlier!).getByText("Earlier reply")).toBeTruthy();
	const turn = within(current!);
	expect(turn.getByText("Current plan")).toBeTruthy();
	const reasoning = turn.getByText("Thinking summary");
	const details = turn.getByText("Message details");
	const workProcess = reasoning.closest("details");
	expect(workProcess?.hasAttribute("open")).toBe(false);
	expect(details.parentElement?.hasAttribute("open")).toBe(false);
	await user.click(details);
	const values = within(details.parentElement!);
	expect(values.getByText("provider/example")).toBeTruthy();
	expect(values.getByText("Cache read tokens").nextElementSibling?.textContent).toBe("0");
	expect(values.getByText("Cache write tokens").nextElementSibling?.textContent).toBe("Not reported");
	expect(values.getByText("Cost recorded by OpenCode").nextElementSibling?.textContent).toMatch(/USD\s+0\.012/);
	await user.click(workProcess!.querySelector("summary")!);
	expect(workProcess?.hasAttribute("open")).toBe(true);
	expect(turn.getByText("Tool").closest("details")).toBe(workProcess);
});

it("shows saved sessions for a disabled client without exposing its catalog or send form", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const catalog = vi.fn(async () => ({ sessions: [] }));
	const history = vi.fn(async () => ({
		externalSessionId: session.displayId,
		cwd: "/local",
		truncated: false,
		messages: [{ role: "assistant", text: "Archived reply" }],
	}));
	vi.stubGlobal("agent567", {
		config: defaultConfig,
		agentBridge: {
			sources: async () => ({
				clients: [{ id: "codex", label: "Codex" }],
				historyClients: [{ id: "pi", label: "Pi" }],
				hosts: [],
				projects: [{ path: "/local", hostId: null }],
			}),
			catalog,
			saved: async () => [{ ...session, readOnly: true, historyOnly: true }],
			history,
		},
	});
	const user = userEvent.setup();
	render(<AgentBridgePage />);
	await screen.findByRole("option", { name: "/local" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Client" }), "pi");
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "/local");
	await user.click(await screen.findByRole("button", { name: /Design review/ }));
	await user.click(screen.getByRole("button", { name: "Read current context" }));
	await screen.findByText("Archived reply");
	expect(catalog).not.toHaveBeenCalled();
	expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
});

it("switches between Codex root usage and partial totals with subagents without showing a price", async () => {
	const { user } = await openPage({
		history: async () => ({
			externalSessionId: session.displayId,
			cwd: "/srv/contract",
			truncated: false,
			messages: [],
			usageSummary: {
				own: { complete: true, turnsWithUsage: 1, usage: { totalTokens: 19 } },
				withSubagents: { complete: false, turnsWithUsage: 2, subagents: 1, usage: { totalTokens: 51 } },
			},
		}),
	});
	await user.click(screen.getByRole("button", { name: "Read current context" }));
	const summary = await screen.findByText("Session usage");
	await user.click(summary);
	const values = within(summary.parentElement!);
	expect(values.getByText("Total tokens").nextElementSibling?.textContent).toBe("19");
	await user.click(values.getByRole("checkbox", { name: /Include recognized subagents/ }));
	expect(values.getByText("Total tokens").nextElementSibling?.textContent).toBe("51");
	expect(values.getByText(/Partial coverage\. Read usage for 2/)).toBeTruthy();
	expect(values.getByText(/Codex supplied no verifiable cost/)).toBeTruthy();
});

it("keeps sending off when enabling the permission fails and lets the user retry", async () => {
	const { user, api, config } = await openPage({}, false, true);
	const permission = screen.getByRole("switch", { name: "Allow messages to external Agents" });
	await user.type(screen.getByRole("textbox", { name: "Message" }), "Ask for progress");
	const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Send to this session" });
	await user.click(permission);
	await screen.findByText("Could not save the sending permission. Try again.");
	expect(permission.getAttribute("aria-checked")).toBe("false");
	expect(submit.disabled).toBe(true);
	expect(api.send).not.toHaveBeenCalled();
	await user.click(permission);
	await waitFor(() => expect(submit.disabled).toBe(false));
	expect(config.set).toHaveBeenCalledTimes(2);
});

it("blocks submission while turning off the global sending permission", async () => {
	const { user, api, config } = await openPage({}, true);
	const saving = deferred<void>();
	config.set.mockReturnValueOnce(saving.promise);
	await user.type(screen.getByRole("textbox", { name: "Message" }), "Review the contract");
	const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Send to this session" });
	await waitFor(() => expect(submit.disabled).toBe(false));
	const permission = screen.getByRole<HTMLButtonElement>("switch", { name: "Allow messages to external Agents" });
	await user.click(permission);

	expect(permission.disabled).toBe(true);
	expect(submit.disabled).toBe(true);
	fireEvent.submit(submit.form!);
	expect(api.send).not.toHaveBeenCalled();
	await act(async () => saving.resolve());
	expect(permission.getAttribute("aria-checked")).toBe("false");
	expect(submit.disabled).toBe(true);
});

it("requires checking the original session before a new send after an unconfirmed delivery", async () => {
	const delivery = {
		requestId: "uncertain",
		status: "unconfirmed",
		prompt: "Previous prompt",
		updatedAt: Date.now(),
	} as const;
	const send = vi.fn<DesktopAgentBridgeApi["send"]>(async ({ requestId, prompt }) => ({
		requestId,
		prompt,
		status: "completed",
		updatedAt: Date.now(),
		text: "New result",
	}));
	const { user } = await openPage(
		{
			send,
			status: async (_scope, _selection, requestId) =>
				requestId && send.mock.results[0] ? await send.mock.results[0].value : delivery,
		},
		true,
	);
	await screen.findByText("Result unconfirmed");
	await user.type(screen.getByRole("textbox", { name: "Message" }), "New prompt");
	const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Send to this session" });
	expect(submit.disabled).toBe(true);
	await user.click(screen.getByRole("checkbox", { name: /checked the original session/ }));
	await user.click(submit);
	await waitFor(() =>
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ checkedUnconfirmedRequestId: "uncertain", prompt: "New prompt" }),
		),
	);
	await screen.findByText("New result");
});

it("checks ACP recovery only on demand with send permission off and displays the original delivery audit", async () => {
	const updatedAt = Date.now();
	const delivery = { requestId: "interrupted", status: "unconfirmed", prompt: "Old prompt", updatedAt } as const;
	const checkAcpDelivery = vi.fn<DesktopAgentBridgeApi["checkAcpDelivery"]>(async () => ({
		delivery: {
			...delivery,
			acpDeliveryChecks: [{ checkedAt: updatedAt, outcome: "unavailable" }],
		},
	}));
	const { user, api } = await openPage({
		sources: async () => ({
			clients: [{ id: "opencode", label: "OpenCode" }],
			hosts: [{ id: "build", label: "SSH build" }],
			projects: [{ path: project, hostId: "build" }],
		}),
		status: async () => delivery,
		checkAcpDelivery,
	});
	await screen.findByText("Result unconfirmed");
	const action = screen.getByRole<HTMLButtonElement>("button", { name: "Check original history" });
	await waitFor(() => expect(action.disabled).toBe(false));
	expect(checkAcpDelivery).not.toHaveBeenCalled();
	await user.click(action);
	expect(await screen.findByText("Read-only history checks")).toBeTruthy();
	expect(await screen.findByText(/No local history is available/)).toBeTruthy();
	expect(screen.getByText("Result unconfirmed")).toBeTruthy();
	expect(checkAcpDelivery).toHaveBeenCalledExactlyOnceWith(
		{ project, hostId: "build", client: "opencode" },
		session.selectionId,
		delivery.requestId,
	);
	expect(api.history).not.toHaveBeenCalled();
	expect(api.send).not.toHaveBeenCalled();
});

it("keeps the new draft when its delivery cannot be found, even with an older completed delivery", async () => {
	const older = { requestId: "older", status: "completed", prompt: "Older prompt", updatedAt: Date.now() } as const;
	const send = vi.fn<DesktopAgentBridgeApi["send"]>().mockRejectedValue(new Error("Connection lost"));
	const status = vi.fn<DesktopAgentBridgeApi["status"]>(async (_scope, _selection, requestId) =>
		requestId ? null : older,
	);
	status.mockImplementationOnce(async () => older).mockRejectedValueOnce(new Error("Status also disconnected"));
	const { user } = await openPage({ send, status }, true);
	await screen.findByText("Older prompt");
	const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
	const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Send to this session" });
	await user.type(draft, "Ask for new progress");
	await user.click(submit);
	await screen.findByText("Connection lost");
	await user.click(screen.getByRole("button", { name: "Check status" }));
	await screen.findByText("No delivery record was found for this message. Your draft is still here.");
	expect(draft.value).toBe("Ask for new progress");
	expect(submit.disabled).toBe(false);
	expect(send).toHaveBeenCalledOnce();
	const request = send.mock.calls[0]![0];
	expect(status).toHaveBeenCalledWith(request.scope, request.selectionId, request.requestId);
});

it("returns from an SSH session to the same filtered, paginated list with its scroll and focus restored", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const sources = vi.fn(async () => ({
		clients: [{ id: "codex", label: "Codex" }],
		hosts: [{ id: "build", label: "SSH build" }],
		projects: [
			{ path: project, name: "Contract", hostId: "build" },
			{ path: "/local", hostId: null },
		],
	}));
	const nextSession = { ...session, selectionId: "selection-c", displayId: "thread-c", title: "Design handoff" };
	const catalog = vi
		.fn<DesktopAgentBridgeApi["catalog"]>()
		.mockResolvedValueOnce({ sessions: [session, other], nextCursor: "next" })
		.mockResolvedValueOnce({ sessions: [nextSession] });
	const saved = vi.fn(async () => []);
	const recent = vi.fn<DesktopAgentBridgeApi["recent"]>(async () => [
		{ requestId: "last", status: "completed", prompt: "Previous SSH delivery", updatedAt: 1700000000000 },
	]);
	vi.stubGlobal("agent567", {
		config: defaultConfig,
		agentBridge: {
			sources,
			catalog,
			saved,
			recent,
			status: vi.fn<DesktopAgentBridgeApi["status"]>(async () => null),
		},
	});
	const user = userEvent.setup();
	const { container } = render(<AgentBridgePage />);
	const scroller = container.firstElementChild!;
	await screen.findByRole("option", { name: "SSH build" });
	await user.selectOptions(screen.getByRole("combobox", { name: "Host" }), "build");
	await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), project);
	await screen.findByRole("button", { name: /Design review/ });

	expect(screen.queryByRole("region", { name: "Session delivery" })).toBeNull();
	expect(screen.queryByRole("list", { name: "Saved sessions" })).toBeNull();
	expect(screen.getByText(/Install the client CLI on this SSH host/)).toBeTruthy();
	expect(screen.queryByRole("button", { name: "Choose CLI file" })).toBeNull();
	expect(saved).not.toHaveBeenCalled();
	await user.click(screen.getByText("Recent deliveries"));
	await screen.findByText("Previous SSH delivery");

	await user.type(screen.getByRole("searchbox", { name: "Search loaded sessions" }), "Design");
	await user.selectOptions(screen.getByRole("combobox", { name: "Group" }), "section:work");
	expect(screen.queryByRole("button", { name: /Unrelated session/ })).toBeNull();
	await user.click(screen.getByRole("button", { name: "Load more" }));

	const row = await screen.findByRole("button", { name: /Design handoff/ });
	scroller.scrollTop = 140;
	row.focus();
	await user.keyboard("{Enter}");
	await screen.findByRole("heading", { name: "Design handoff" });
	expect(scroller.scrollTop).toBe(0);
	const back = screen.getByRole("button", { name: "Back to sessions" });
	expect(document.activeElement).toBe(back);
	expect(screen.getByText(`SSH build / Contract · ${project} / Codex (built-in integration)`)).toBeTruthy();
	expect(screen.queryByRole("button", { name: "Save session" })).toBeNull();
	expect(screen.queryByRole("searchbox", { name: "Search loaded sessions" })).toBeNull();
	expect(screen.queryByRole("combobox", { name: "Host" })).toBeNull();

	await user.keyboard("{Enter}");
	const restoredRow = await screen.findByRole("button", { name: /Design handoff/ });
	expect(document.activeElement).toBe(restoredRow);
	expect(scroller.scrollTop).toBe(140);
	expect(screen.queryByRole("button", { name: /Unrelated session/ })).toBeNull();
	expect((screen.getByRole("searchbox", { name: "Search loaded sessions" }) as HTMLInputElement).value).toBe("Design");
	expect((screen.getByRole("combobox", { name: "Group" }) as HTMLSelectElement).value).toBe("section:work");
	expect((screen.getByRole("combobox", { name: "Host" }) as HTMLSelectElement).value).toBe("build");
	expect((screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe(project);
	expect(screen.getByRole("button", { name: "Refresh deliveries" })).toBeTruthy();
	expect(recent).toHaveBeenCalledExactlyOnceWith({ hostId: "build", project, client: "codex" });
	expect(sources).toHaveBeenCalledTimes(1);
	expect(catalog).toHaveBeenCalledTimes(2);
	expect(catalog).toHaveBeenLastCalledWith({ hostId: "build", project, client: "codex" }, "next");
	expect(saved).not.toHaveBeenCalled();
	await user.selectOptions(screen.getByRole("combobox", { name: "Host" }), "");
	expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Project" }).value).toBe("");
	expect(screen.getByRole("option", { name: "/local" })).toBeTruthy();
	expect(screen.queryByRole("option", { name: /Contract/ })).toBeNull();
});
