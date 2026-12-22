import { EventEmitter } from "node:events";
import type { IpcMainInvokeEvent, WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { createAgentBridgeApi } from "../../preload/apis/agent-bridge.js";
import {
	AGENT_BRIDGE_APPROVALS_CHANGED,
	AGENT_BRIDGE_CHANNELS as channels,
	type DesktopAgentScope,
} from "../../shared/agent-bridge-ipc.js";

const fake = vi.hoisted(() => ({
	handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
	enabled: false,
	bridge: {
		sources: vi.fn(),
		catalog: vi.fn(),
		models: vi.fn(),
		recent: vi.fn(),
		assertSendReady: vi.fn(),
		send: vi.fn(),
		chatStatus: vi.fn(),
		status: vi.fn(),
		checkAcpDelivery: vi.fn(),
		saved: vi.fn(),
		setSaved: vi.fn(),
	},
}));
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) =>
			fake.handlers.set(channel, fn),
		removeHandler: (channel: string) => fake.handlers.delete(channel),
	},
}));
vi.mock("../agent-bridge/desktop-agent-bridge-instance.js", async () => {
	const { DesktopAgentApprovalBroker } = await import("../agent-bridge/desktop-agent-approval-broker.js");
	return {
		getDesktopAgentBridge: () => fake.bridge,
		desktopAgentApprovals: new DesktopAgentApprovalBroker(() => fake.enabled, 1_000),
	};
});

import { desktopAgentApprovals } from "../agent-bridge/desktop-agent-bridge-instance.js";
import { registerAgentBridgeIpc } from "./agent-bridge.js";

function wireWindow() {
	const renderer = new EventEmitter();
	const owner = Object.assign(new EventEmitter(), {
		mainFrame: {},
		isDestroyed: () => false,
		send: (channel: string) => renderer.emit(channel),
	}) as unknown as WebContents;
	const event = { sender: owner, senderFrame: owner.mainFrame } as IpcMainInvokeEvent;
	const api = createAgentBridgeApi({
		invoke: async (channel, ...args) => fake.handlers.get(channel)!(event, ...args),
		on: (channel, listener) => renderer.on(channel, listener) as never,
		removeListener: (channel, listener) => renderer.removeListener(channel, listener) as never,
	});
	return { owner, api };
}

it("connects preload to the trusted window and rejects foreign frames and caller-supplied commands", async () => {
	const { owner, api } = wireWindow();
	const cleanup = registerAgentBridgeIpc(owner);
	try {
		expect([...fake.handlers.keys()]).toEqual(expect.arrayContaining(Object.values(channels)));
		for (const handler of fake.handlers.values()) {
			expect(() => handler({ sender: owner, senderFrame: {} } as IpcMainInvokeEvent)).toThrow("Untrusted");
			expect(() => handler({ sender: {}, senderFrame: owner.mainFrame } as IpcMainInvokeEvent)).toThrow("Untrusted");
		}
		const scope: DesktopAgentScope = { hostId: null, project: "/work", client: "codex" };
		const id = "aa729b39-879a-4dfc-8387-90435fab08c8";
		const request = {
			scope,
			selectionId: id,
			requestId: id,
			prompt: "check the build",
			model: "other",
			reasoningEffort: "high",
		};
		await api.sources();
		await api.catalog(scope);
		await api.assertSendReady(scope, id);
		await api.models(scope, id);
		expect(fake.bridge.models).toHaveBeenCalledExactlyOnceWith(scope, id);
		await expect(api.models(scope, "invalid")).rejects.toThrow();
		await expect(api.send({ ...request, model: "invalid\nvalue" })).rejects.toThrow();
		await expect(api.send({ ...request, reasoningEffort: "high\ninvalid" })).rejects.toThrow();
		await api.send(request);
		await api.status(scope, id, id);
		await api.chatStatus(scope, id, id);
		expect(fake.bridge.chatStatus).toHaveBeenCalledExactlyOnceWith(scope, id, id);
		await expect(api.chatStatus(scope, "native-id", id)).rejects.toThrow();
		await expect(api.chatStatus(scope, id, "bad-request")).rejects.toThrow();
		const acpScope = { ...scope, client: "opencode" as const };
		await api.checkAcpDelivery(acpScope, id, id);
		await expect(api.checkAcpDelivery(acpScope, id, "not-a-request-id")).rejects.toThrow();
		await expect(
			api.checkAcpDelivery({ ...acpScope, executable: "other-client" } as DesktopAgentScope, id, id),
		).rejects.toThrow();
		await api.recent(scope);
		await api.saved(scope);
		await api.setSaved(scope, id, true);
		expect(fake.bridge.catalog).toHaveBeenCalledWith(scope, undefined);
		expect(fake.bridge.send).toHaveBeenCalledWith(request);
		expect(fake.bridge.assertSendReady).toHaveBeenCalledWith(scope, id);
		expect(fake.bridge.status).toHaveBeenCalledWith(scope, id, id);
		expect(fake.bridge.checkAcpDelivery).toHaveBeenCalledExactlyOnceWith(acpScope, id, id);
		expect(fake.bridge.recent).toHaveBeenCalledWith(scope);
		expect(fake.bridge.saved).toHaveBeenCalledWith(scope);
		expect(fake.bridge.setSaved).toHaveBeenCalledWith(scope, id, true);
		await expect(api.setSaved(scope, "untrusted-native-id", false)).rejects.toThrow();
		const overridden = { ...request, executable: "other-client" };
		await expect(api.send(overridden)).rejects.toThrow("executable");
		expect(fake.bridge.send).toHaveBeenCalledOnce();
	} finally {
		cleanup();
	}
});

it("publishes a delivery-bound approval and invalidates decisions on disconnect, navigation, timeout and revocation", async () => {
	vi.useFakeTimers();
	const { owner, api } = wireWindow();
	const cleanup = registerAgentBridgeIpc(owner);
	const onChanged = vi.fn();
	const unsubscribe = api.onApprovalsChanged(onChanged);
	try {
		const scope = { hostId: null, project: "/work", client: "codex" } as const;
		const requestId = "aa729b39-879a-4dfc-8387-90435fab08c8";
		const context = { scope, requestId, sessionTitle: "Build checks" };
		const command = { kind: "command", title: "Run command", details: "pwd" } as const;
		const begin = () => desktopAgentApprovals.forDelivery(context, () => true);
		expect(begin()).toBeUndefined();
		fake.enabled = true;
		const approve = begin()!;
		const controller = new AbortController();
		const pending = approve(command, controller.signal);
		expect(onChanged).toHaveBeenCalledWith();
		const [approval] = await api.listApprovals();
		expect(approval).toMatchObject({ ...context, ...command });
		await expect(api.respondToApproval("invalid", true)).rejects.toThrow();
		await expect(api.respondToApproval(approval.approvalId, true)).resolves.toBe(true);
		await expect(pending).resolves.toBe(true);
		await expect(api.respondToApproval(approval.approvalId, true)).resolves.toBe(false);

		const interrupted = approve(command, controller.signal);
		const [interruptedApproval] = await api.listApprovals();
		controller.abort();
		await expect(interrupted).resolves.toBe(false);
		await expect(api.respondToApproval(interruptedApproval.approvalId, true)).resolves.toBe(false);

		const signal = new AbortController().signal;
		const expired = approve(command, signal);
		const [expiredApproval] = await api.listApprovals();
		await vi.advanceTimersByTimeAsync(1_000);
		await expect(expired).resolves.toBe(false);
		await expect(api.respondToApproval(expiredApproval.approvalId, true)).resolves.toBe(false);

		const navigating = approve(command, signal);
		owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
		expect(await api.listApprovals()).toHaveLength(1);
		owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
		await expect(navigating).resolves.toBe(false);
		await expect(approve(command, signal)).resolves.toBe(false);

		const revoked = begin()!(command, signal);
		const [revokedApproval] = await api.listApprovals();
		fake.enabled = false;
		await expect(api.respondToApproval(revokedApproval.approvalId, true)).resolves.toBe(false);
		await expect(revoked).resolves.toBe(false);
		expect(await api.listApprovals()).toEqual([]);
		unsubscribe();
		onChanged.mockClear();
		owner.send(AGENT_BRIDGE_APPROVALS_CHANGED);
		expect(onChanged).not.toHaveBeenCalled();
	} finally {
		unsubscribe();
		cleanup();
		fake.enabled = false;
		vi.useRealTimers();
	}
});
