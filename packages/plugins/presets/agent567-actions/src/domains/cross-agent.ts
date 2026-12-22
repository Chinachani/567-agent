import type { PluginAppActionExample, PluginContext, PluginJsonSchema } from "@vetta-org/plugin-sdk";
import { createVettaActionRegistrar } from "../action-usage";

const scopeSchema: PluginJsonSchema = {
	type: "object",
	properties: {
		client: { enum: ["codex", "dsh", "pi", "claude", "opencode", "antigravity"] },
		hostId: { type: ["string", "null"] },
		project: { type: "string", minLength: 1 },
	},
	required: ["client", "hostId", "project"],
	additionalProperties: false,
};

type Scope = { client: "codex" | "dsh" | "pi" | "claude" | "opencode" | "antigravity"; hostId: string | null; project: string };
type QueryInput =
	| { operation: "help" }
	| { operation: "sources" }
	| { operation: "list"; scope: Scope; cursor?: string };
type CreateInput = { scope: Scope };
type SendInput = {
	scope: Scope;
	selectionId: string;
	targetId?: string;
	prompt: string;
	requestId?: string;
	checkedUnconfirmedRequestId?: string;
	expectedStateRevision?: string;
	/** Host-only approval routing metadata. It must not cross the Agent bridge boundary. */
	approvalUi?: string;
};
type StatusInput = { scope: Scope; selectionId: string; requestId: string };
type HistoryInput = { scope: Scope; selectionId: string };

const querySchema: PluginJsonSchema = {
	type: "object",
	oneOf: [
		{ properties: { operation: { const: "help" } }, required: ["operation"], additionalProperties: false },
		{ properties: { operation: { const: "sources" } }, required: ["operation"], additionalProperties: false },
		{
			properties: { operation: { const: "list" }, scope: scopeSchema, cursor: { type: "string" } },
			required: ["operation", "scope"],
			additionalProperties: false,
		},
	],
};

const sendSchema: PluginJsonSchema = {
	type: "object",
	properties: {
		scope: scopeSchema,
		selectionId: { type: "string", minLength: 1 },
		prompt: { type: "string", minLength: 1, maxLength: 65536 },
		requestId: { type: "string", description: "内部幂等编号。通常省略，由宿主生成；重试时只使用此前返回的 UUID。" },
		targetId: { type: "string", pattern: "^[a-f0-9]{64}$", description: "查询结果返回的稳定会话标识，用于校验目标没有被替换。" },
		expectedStateRevision: {
			type: "string",
			pattern: "^[a-f0-9]{64}$",
			description: "最近一次状态查询返回的状态版本。状态变化后需要重新查询。",
		},
		checkedUnconfirmedRequestId: {
			type: "string",
			description: "仅在确认上一次未确认投递时填写此前返回的合法 UUID。",
		},
	},
	required: ["scope", "selectionId", "prompt"],
	additionalProperties: false,
};

const createSchema: PluginJsonSchema = {
	type: "object",
	properties: { scope: scopeSchema },
	required: ["scope"],
	additionalProperties: false,
};

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/u;

const statusSchema: PluginJsonSchema = {
	type: "object",
	properties: {
		scope: scopeSchema,
		selectionId: { type: "string", minLength: 1 },
		requestId: { type: "string", pattern: UUID_PATTERN.source, description: "使用发送操作返回的投递编号。" },
	},
	required: ["scope", "selectionId", "requestId"],
	additionalProperties: false,
};
const historySchema: PluginJsonSchema = {
	type: "object",
	properties: { scope: scopeSchema, selectionId: { type: "string", minLength: 1 } },
	required: ["scope", "selectionId"],
	additionalProperties: false,
};

function validUuid(value: string | undefined): string | undefined {
	return value && UUID_PATTERN.test(value) ? value : undefined;
}

const queryExamples: PluginAppActionExample<QueryInput>[] = [
	{ description: "读取可用主机、项目和外部客户端", input: { operation: "sources" } },
	{
		description: "列出本机 Codex 项目的会话",
		input: { operation: "list", scope: { client: "codex", hostId: null, project: "/workspace/demo" } },
	},
];
const sendExamples: PluginAppActionExample<SendInput>[] = [
	{
		description: "向已选中的 Codex 会话发送消息",
		input: {
			scope: { client: "codex", hostId: null, project: "/workspace/demo" },
			selectionId: "selection-from-crossAgent.sessions.query",
			prompt: "请检查当前项目的测试失败原因。",
		},
	},
];
const createExamples: PluginAppActionExample<CreateInput>[] = [
	{
		description: "在当前项目创建一个可由 567 Agent 控制的反重力 CLI 会话",
		input: { scope: { client: "antigravity", hostId: null, project: "/workspace/demo" } },
	},
];

export function registerCrossAgentActions(ctx: PluginContext): void {
	const register = createVettaActionRegistrar(ctx, "cross-agent");
	register<QueryInput>({
		id: "cross-agent.sessions.query",
		publicId: "cross-agent.sessions.query",
		title: "查询外部 Agent 会话",
		summary: "按主机、项目和客户端查找 Codex、DSH、Pi、Claude、OpenCode 或反重力会话。",
		description: "先用 operation=sources 读取可用客户端、主机和已登记项目，再用 operation=list 获取会话和分组。",
		keywords: ["跨 Agent", "Codex", "DSH", "Pi", "Claude", "OpenCode", "反重力", "项目", "分组", "会话"],
		effect: "read",
		remote: true,
		inputSchema: querySchema,
		examples: queryExamples,
		handler: async ({ input }) => {
			if (input.operation === "help") return { guidance: "先调用 sources，再使用返回的 hostId、project、client 调用 list。不要猜测项目路径或会话选择 ID。" };
			if (input.operation === "sources") return ctx.official.agentBridge.sources();
			return ctx.official.agentBridge.catalog(input.scope, input.cursor);
		},
	});
	register<CreateInput>({
		id: "cross-agent.sessions.create",
		publicId: "cross-agent.sessions.create",
		title: "创建外部 Agent 会话",
		summary: "在指定项目中直接创建一个可由 567 Agent 控制的外部 CLI 会话。",
		description: "用于创建新的 Codex、OpenCode 或反重力 CLI 会话。桌面版反重力历史会话需要先用 /resume 导入，创建操作会生成一条新的可控会话。",
		keywords: ["跨 Agent", "创建", "新会话", "OpenCode", "反重力", "CLI", "项目"],
		effect: "execute",
		approval: {
			defaultPresentation: "cross-agent.sessions.create",
			presentations: [{
				id: "cross-agent.sessions.create",
				title: "创建外部 Agent 会话",
				description: "确认在选定项目中启动一个新的外部 CLI 会话。",
			}],
		},
		inputSchema: createSchema,
		examples: createExamples,
		handler: async ({ input }) => ctx.official.agentBridge.create(input.scope),
	});
	register<SendInput>({
		id: "cross-agent.message.send",
		publicId: "cross-agent.message.send",
		title: "向外部 Agent 发送消息",
		summary: "向用户明确选中的外部 Agent 会话发送一条消息。",
		description: "必须先通过 cross-agent.sessions.query 获取并确认 selectionId。只向返回 sendable=true 的会话发送。桌面版反重力会话只能读取，不能通过 CLI 继续发送。开启 567 Agent 的发送权限后，宿主不会为每条消息重复弹窗；外部客户端自己的工具审批仍单独处理。",
		keywords: ["跨 Agent", "发送", "消息", "Codex", "DSH", "Pi", "Claude", "OpenCode", "反重力"],
		effect: "execute",
		approval: {
			defaultPresentation: "cross-agent.message.send",
			presentations: [{ id: "cross-agent.message.send", title: "向外部 Agent 发送消息", description: "确认向已选中的外部会话发送消息。" }],
		},
		inputSchema: sendSchema,
		examples: sendExamples,
		assertReady: async ({ input }) => {
			await ctx.official.agentBridge.assertSendReady(input.scope, input.selectionId);
		},
		handler: async ({ input }) => {
			const { approvalUi: _approvalUi, requestId, checkedUnconfirmedRequestId, ...bridgeInput } = input;
			const checkedRequestId = validUuid(checkedUnconfirmedRequestId);
			return ctx.official.agentBridge.send({
				...bridgeInput,
				requestId: validUuid(requestId) ?? globalThis.crypto.randomUUID(),
				...(checkedRequestId ? { checkedUnconfirmedRequestId: checkedRequestId } : {}),
			});
		},
	});
	register<StatusInput>({
		id: "cross-agent.delivery.status",
		publicId: "cross-agent.delivery.status",
		title: "查询外部 Agent 投递状态",
		summary: "查询跨 Agent 消息的执行、完成或未确认状态。",
		description: "使用 cross-agent.message.send 返回的 requestId 和同一 scope、selectionId 查询状态。",
		keywords: ["跨 Agent", "状态", "投递", "Codex", "DSH", "Pi", "Claude", "OpenCode", "反重力"],
		effect: "read",
		remote: true,
		inputSchema: statusSchema,
		handler: async ({ input }) => {
			if (!validUuid(input.requestId)) throw new Error("请使用发送操作返回的投递编号查询状态。");
			return ctx.official.agentBridge.status(input.scope, input.selectionId, input.requestId);
		},
	});
	register<HistoryInput>({
		id: "cross-agent.sessions.history",
		publicId: "cross-agent.sessions.history",
		title: "读取外部 Agent 当前上下文",
		summary: "读取已选外部会话的最近消息、工具输出和实际使用模型。",
		description: "在发送消息前调用，帮助 567 Agent 理解外部会话当前进度。结果是有界的只读快照，可能被截断。历史读取失败时会返回 historyAvailable=false；用户已经明确要求发送时仍应继续调用 cross-agent.message.send。",
		keywords: ["跨 Agent", "上下文", "历史", "进度", "模型", "Codex", "DSH", "Pi", "Claude", "OpenCode", "反重力"],
		effect: "read",
		remote: true,
		inputSchema: historySchema,
		handler: async ({ input }) => {
			try {
				return {
					...(await ctx.official.agentBridge.history(input.scope, input.selectionId)),
					historyAvailable: true,
				};
			} catch (error) {
				return {
					externalSessionId: input.selectionId,
					cwd: input.scope.project,
					messages: [],
					truncated: false,
					historyAvailable: false,
					historyError: error instanceof Error ? error.message : String(error),
				};
			}
		},
	});
}
