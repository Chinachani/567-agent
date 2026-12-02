import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
	CreateMessageRequestSchema,
	ElicitRequestSchema,
	ListRootsRequestSchema,
	ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type {
	McpCapabilities,
	McpClientInfo,
	McpElicitationCreateParams,
	McpJsonObject,
	McpRequestOptions,
	McpSamplingCreateMessageParams,
	McpServerInteractionHandlers,
} from "../../protocol/index.js";

/** `sse` 是旧 HTTP+SSE 传输，只为仍在使用它的服务器保留。 */
export type McpHttpSdkTransportKind = "streamable-http" | "sse";

export interface McpHttpSdkSessionOptions {
	readonly url: URL;
	readonly transport?: McpHttpSdkTransportKind;
	readonly requestInit?: RequestInit;
	readonly fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
	readonly authProvider?: OAuthClientProvider;
	readonly clientInfo: McpClientInfo;
	readonly capabilities?: { roots?: { listChanged?: boolean }; sampling?: object };
	readonly timeout: number;
	readonly serverName: string;
	readonly interactionHandlers?: McpServerInteractionHandlers;
	readonly onToolListChanged?: () => void;
}

export interface McpHttpSdkSession {
	connect(): Promise<void>;
	getProtocolVersion?(): string | undefined;
	getServerVersion(): { name: string; version: string } | undefined;
	getServerCapabilities(): McpCapabilities | undefined;
	listTools(cursor?: string, options?: McpRequestOptions): Promise<unknown>;
	callTool(name: string, args?: McpJsonObject, options?: McpRequestOptions): Promise<unknown>;
	listResources(cursor?: string, options?: McpRequestOptions): Promise<unknown>;
	readResource(uri: string, options?: McpRequestOptions): Promise<unknown>;
	listPrompts(cursor?: string, options?: McpRequestOptions): Promise<unknown>;
	getPrompt(name: string, args?: Record<string, string>, options?: McpRequestOptions): Promise<unknown>;
	close(): Promise<void>;
}

export type McpHttpSdkSessionFactory = (options: McpHttpSdkSessionOptions) => McpHttpSdkSession;

export const createMcpHttpSdkSession: McpHttpSdkSessionFactory = (options) => new DefaultMcpHttpSdkSession(options);

export function isMcpSdkUnauthorizedError(error: unknown): boolean {
	if (error instanceof UnauthorizedError) return true;
	if (!error || typeof error !== "object") return false;
	const message = String("message" in error ? error.message : "").toLowerCase();
	return message.includes("unauthorized") || message.includes("401");
}

/** 同一份请求头、鉴权与 fetch 注入同时作用于 SSE 的 GET 事件流和 POST 请求。 */
export function createMcpSdkTransport(
	kind: McpHttpSdkTransportKind,
	url: URL,
	options: Pick<McpHttpSdkSessionOptions, "requestInit" | "authProvider" | "fetch">,
): StreamableHTTPClientTransport | SSEClientTransport {
	const transportOptions = {
		requestInit: options.requestInit,
		authProvider: options.authProvider,
		fetch: options.fetch,
	};
	return kind === "sse"
		? new SSEClientTransport(url, transportOptions)
		: new StreamableHTTPClientTransport(url, transportOptions);
}

class DefaultMcpHttpSdkSession implements McpHttpSdkSession {
	private readonly transport: Transport & { protocolVersion?: string };
	private readonly client: Client;

	constructor(private readonly options: McpHttpSdkSessionOptions) {
		this.transport = createMcpSdkTransport(options.transport ?? "streamable-http", options.url, options);
		this.client = new Client(options.clientInfo, { capabilities: options.capabilities ?? {} });
		this.registerInteractionHandlers();
		if (options.onToolListChanged) {
			this.client.setNotificationHandler(ToolListChangedNotificationSchema, async () =>
				options.onToolListChanged?.(),
			);
		}
	}

	async connect(): Promise<void> {
		await this.client.connect(this.transport, { timeout: this.options.timeout });
	}

	getServerVersion(): { name: string; version: string } | undefined {
		return this.client.getServerVersion();
	}

	getProtocolVersion(): string | undefined {
		return this.transport.protocolVersion;
	}

	getServerCapabilities(): McpCapabilities | undefined {
		return this.client.getServerCapabilities() as McpCapabilities | undefined;
	}

	async listTools(cursor?: string, options?: McpRequestOptions): Promise<unknown> {
		return this.client.listTools(cursor ? { cursor } : undefined, options);
	}

	async callTool(name: string, args?: McpJsonObject, options?: McpRequestOptions): Promise<unknown> {
		return this.client.callTool({ name, arguments: args }, undefined, options);
	}

	async listResources(cursor?: string, options?: McpRequestOptions): Promise<unknown> {
		return this.client.listResources(cursor ? { cursor } : undefined, options);
	}

	async readResource(uri: string, options?: McpRequestOptions): Promise<unknown> {
		return this.client.readResource({ uri }, options);
	}

	async listPrompts(cursor?: string, options?: McpRequestOptions): Promise<unknown> {
		return this.client.listPrompts(cursor ? { cursor } : undefined, options);
	}

	async getPrompt(name: string, args?: Record<string, string>, options?: McpRequestOptions): Promise<unknown> {
		return this.client.getPrompt({ name, arguments: args }, options);
	}

	async close(): Promise<void> {
		await this.client.close();
	}

	private registerInteractionHandlers(): void {
		const handlers = this.options.interactionHandlers;
		const sampling = handlers?.sampling;
		if (sampling) {
			this.client.setRequestHandler(CreateMessageRequestSchema, async (request) =>
				sampling(request.params as unknown as McpSamplingCreateMessageParams, {
					serverName: this.options.serverName,
					method: "sampling/createMessage",
					round: 1,
				}),
			);
		}
		const elicitation = handlers?.elicitation;
		if (elicitation) {
			this.client.setRequestHandler(ElicitRequestSchema, async (request) =>
				elicitation(request.params as unknown as McpElicitationCreateParams, {
					serverName: this.options.serverName,
					method: "elicitation/create",
					round: 1,
				}),
			);
		}
		const roots = handlers?.roots;
		if (roots) {
			this.client.setRequestHandler(ListRootsRequestSchema, async (request) =>
				roots((request.params ?? {}) as McpJsonObject, {
					serverName: this.options.serverName,
					method: "roots/list",
					round: 1,
				}),
			);
		}
	}
}
