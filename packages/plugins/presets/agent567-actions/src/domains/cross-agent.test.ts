import { describe, expect, it, vi } from "vitest";
import { registerCrossAgentActions } from "./cross-agent";

type Registered = {
	id: string;
	inputSchema: unknown;
	handler: (args: { input: unknown; signal: AbortSignal }) => Promise<unknown>;
};

function createMockCtx() {
	const registered: Registered[] = [];
	const official = {
		agentBridge: {
			create: vi.fn().mockResolvedValue({ selectionId: "created", displayId: "created" }),
			send: vi.fn().mockResolvedValue({ status: "starting" }),
			assertSendReady: vi.fn().mockResolvedValue(undefined),
			status: vi.fn().mockResolvedValue({ status: "completed" }),
			history: vi.fn(),
		},
	};
	const ctx = {
		official,
		appActions: {
			register: (definition: Registered) => {
				registered.push(definition);
			},
		},
	};
	return { ctx: ctx as never, registered, official };
}

describe("cross-agent message action", () => {
	it("creates a new controllable external session from the selected project", async () => {
		const { ctx, registered, official } = createMockCtx();
		registerCrossAgentActions(ctx);
		const create = registered.find((definition) => definition.id === "cross-agent.sessions.create");
		const scope = { client: "antigravity" as const, hostId: null, project: "/workspace/demo" };

		await expect(create?.handler({ input: { scope }, signal: new AbortController().signal })).resolves.toMatchObject({
			selectionId: "created",
		});
		expect(official.agentBridge.create).toHaveBeenCalledWith(scope);
	});

	it("removes approval metadata and repairs model-generated request ids before IPC", async () => {
		const { ctx, registered, official } = createMockCtx();
		registerCrossAgentActions(ctx);
		const send = registered.find((definition) => definition.id === "cross-agent.message.send");

		await send?.handler({
			input: {
				scope: { client: "codex", hostId: null, project: "/workspace/demo" },
				selectionId: "c960b4db-12c9-4f15-b034-ff403a6570e3",
				prompt: "请汇报当前进度。",
				requestId: "spinach-progress-20261130-01",
				approvalUi: "cross-agent.message.send",
				checkedUnconfirmedRequestId: "not-a-uuid",
			},
			signal: new AbortController().signal,
		});

		const request = official.agentBridge.send.mock.calls[0]?.[0];
		expect(request).toMatchObject({
			scope: { client: "codex", hostId: null, project: "/workspace/demo" },
			selectionId: "c960b4db-12c9-4f15-b034-ff403a6570e3",
			prompt: "请汇报当前进度。",
		});
		expect(request).not.toHaveProperty("approvalUi");
		expect(request).not.toHaveProperty("checkedUnconfirmedRequestId");
		expect(request?.requestId).toMatch(
			/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu,
		);
	});

	it("preserves valid request ids for idempotent retries", async () => {
		const { ctx, registered, official } = createMockCtx();
		registerCrossAgentActions(ctx);
		const send = registered.find((definition) => definition.id === "cross-agent.message.send");
		const requestId = "f21353b6-479d-4e36-8198-22588e4c907e";

		await send?.handler({
			input: {
				scope: { client: "codex", hostId: null, project: "/workspace/demo" },
				selectionId: "c960b4db-12c9-4f15-b034-ff403a6570e3",
				prompt: "继续。",
				requestId,
				checkedUnconfirmedRequestId: requestId,
				approvalUi: "cross-agent.message.send",
			},
			signal: new AbortController().signal,
		});

		expect(official.agentBridge.send).toHaveBeenCalledWith({
			scope: { client: "codex", hostId: null, project: "/workspace/demo" },
			selectionId: "c960b4db-12c9-4f15-b034-ff403a6570e3",
			prompt: "继续。",
			requestId,
			checkedUnconfirmedRequestId: requestId,
		});
	});

	it("checks the selected session before the host asks for approval", async () => {
		const { ctx, registered, official } = createMockCtx();
		registerCrossAgentActions(ctx);
		const send = registered.find((definition) => definition.id === "cross-agent.message.send")!;
		const input = {
			scope: { client: "antigravity" as const, hostId: null, project: "/workspace/demo" },
			selectionId: "c960b4db-12c9-4f15-b034-ff403a6570e3",
			prompt: "请汇报当前进度。",
		};

		await send.assertReady?.({ input, invocationId: "invoke-1", plugin: { id: "agent567-actions", actionId: send.id }, signal: new AbortController().signal });

		expect(official.agentBridge.assertSendReady).toHaveBeenCalledWith(input.scope, input.selectionId);
	});

	it("returns a degradable history result so a read failure does not block sending", async () => {
		const { ctx, registered, official } = createMockCtx();
		official.agentBridge.history.mockRejectedValue(new Error("Codex history file is unavailable"));
		registerCrossAgentActions(ctx);
		const history = registered.find((definition) => definition.id === "cross-agent.sessions.history");

		await expect(
			history?.handler({
				input: {
					scope: { client: "codex", hostId: null, project: "/workspace/demo" },
					selectionId: "c960b4db-12c9-4f15-b034-ff403a6570e3",
				},
				signal: new AbortController().signal,
			}),
		).resolves.toMatchObject({
			historyAvailable: false,
			historyError: "Codex history file is unavailable",
			messages: [],
		});
	});

	it("requires the specific delivery ID for a model status check", async () => {
		const { ctx, registered, official } = createMockCtx();
		registerCrossAgentActions(ctx);
		const status = registered.find((definition) => definition.id === "cross-agent.delivery.status")!;
		const scope = { client: "codex", hostId: null, project: "/workspace/demo" };
		const selectionId = "selected-session";
		const requestId = "f21353b6-479d-4e36-8198-22588e4c907e";
		const signal = new AbortController().signal;
		expect(status.inputSchema).toMatchObject({ required: ["scope", "selectionId", "requestId"] });
		await expect(status.handler({ input: { scope, selectionId }, signal })).rejects.toThrow(/投递编号/u);
		expect(official.agentBridge.status).not.toHaveBeenCalled();
		await expect(status.handler({ input: { scope, selectionId, requestId }, signal })).resolves.toEqual({
			status: "completed",
		});
		expect(official.agentBridge.status).toHaveBeenCalledOnce();
		expect(official.agentBridge.status).toHaveBeenCalledWith(scope, selectionId, requestId);
	});
});
