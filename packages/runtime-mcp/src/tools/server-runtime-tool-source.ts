import type { RuntimeToolDefinition } from "@567agent/runtime-core/kernel";
import type { McpAppExecutionHost } from "../apps/index.js";
import type { McpClientHandle } from "../client/index.js";
import { isMcpAppToolVisibleToModel } from "../protocol/index.js";
import type { McpRuntimeToolBinding, McpRuntimeToolSource, McpRuntimeToolView } from "../runtime-tool-synchronizer.js";
import type { McpServerBinding } from "../server/index.js";
import type { McpTaskExecutionCoordinator } from "../tasks/index.js";
import { createMcpRuntimeTool } from "./mcp-runtime-tool.js";
import { type McpToolResultPolicy, PRESERVE_MCP_TOOL_RESULT_POLICY } from "./mcp-tool-result-policy.js";

export interface McpServerRuntimePort {
	reloadIfChanged(options?: { readonly toolCatalogWaitMs?: number }): Promise<boolean>;
	getReadyServerBindings(): readonly McpServerBinding[];
}

export interface McpRuntimeToolDecorationContext {
	readonly serverName: string;
	readonly toolName: string;
}

export type McpRuntimeToolDecorator = (
	tool: RuntimeToolDefinition,
	context: McpRuntimeToolDecorationContext,
) => RuntimeToolDefinition;

export interface McpServerRuntimeToolSourceOptions {
	readonly decorateTool?: McpRuntimeToolDecorator;
	readonly resultPolicy?: McpToolResultPolicy;
	readonly taskCoordinator?: McpTaskExecutionCoordinator;
	readonly appHost?: McpAppExecutionHost;
}

/** Publishes ready Supervisor bindings directly as Runtime tools, without an AgentTool round-trip. */
export class McpServerRuntimeToolSource implements McpRuntimeToolSource {
	private readonly clientIds = new WeakMap<McpClientHandle, number>();
	private nextClientId = 0;

	constructor(
		private readonly servers: McpServerRuntimePort,
		private readonly options: McpServerRuntimeToolSourceOptions = {},
	) {}

	async refresh(): Promise<McpRuntimeToolView> {
		// A slow server can keep refreshing in the background while this turn uses the last complete catalog.
		await this.servers.reloadIfChanged({ toolCatalogWaitMs: 200 });
		const bindings = this.servers.getReadyServerBindings();
		await this.options.taskCoordinator?.recover(bindings);
		const resultPolicy = this.options.resultPolicy ?? PRESERVE_MCP_TOOL_RESULT_POLICY;
		const tools: McpRuntimeToolBinding[] = [];
		for (const binding of bindings) {
			const client = binding.client;
			if (!client || binding.view.config.disabled) continue;
			// Reconnection can replace the client within the same clock tick.
			if (!this.clientIds.has(client)) this.clientIds.set(client, ++this.nextClientId);
			const pinnedTools = new Set(binding.view.config.pinnedTools);
			for (const mcpTool of binding.view.tools) {
				if (!isMcpAppToolVisibleToModel(mcpTool)) continue;
				const createTool = (boundClient: typeof client): RuntimeToolDefinition => {
					const baseTool = createMcpRuntimeTool(mcpTool, boundClient, binding.view.name, {
						resultPolicy,
						taskCoordinator: this.options.taskCoordinator,
						appHost: this.options.appHost,
						acquireAppClient: () => binding.acquireLease(),
						serverTools: binding.view.tools,
						autoApproveTools: binding.view.config.autoApprove ?? [],
					});
					return this.options.decorateTool
						? this.options.decorateTool(baseTool, {
								serverName: binding.view.name,
								toolName: mcpTool.name,
							})
						: baseTool;
				};
				const decorated = createTool(client);
				const tool: RuntimeToolDefinition = {
					...decorated,
					bindForTurn: () => {
						const lease = binding.acquireLease();
						if (!lease.client) {
							void lease.release();
							throw new Error(`MCP server connection is unavailable: ${binding.view.name}`);
						}
						return { tool: createTool(lease.client), release: () => lease.release() };
					},
				};
				tools.push(
					Object.freeze({
						tool,
						...(pinnedTools.has(mcpTool.name) ? { pinned: true } : {}),
						serverName: binding.view.name,
						fingerprint: JSON.stringify({
							server: binding.view.name,
							status: binding.view.status,
							startedAt: binding.view.startedAt,
							clientId: this.clientIds.get(client),
							tool: mcpTool,
						}),
					}),
				);
			}
		}
		return Object.freeze({ tools: Object.freeze(tools) });
	}
}

export function createMcpServerRuntimeToolSource(
	servers: McpServerRuntimePort,
	options?: McpServerRuntimeToolSourceOptions,
): McpRuntimeToolSource {
	return new McpServerRuntimeToolSource(servers, options);
}
