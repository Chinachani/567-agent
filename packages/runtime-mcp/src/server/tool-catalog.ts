import type { McpClientHandle } from "../client/index.js";
import {
	MCP_MODERN_PROTOCOL_VERSION,
	MCP_TOOL_LIST_CHANGED,
	type McpInitializeResult,
	type McpTool,
} from "../protocol/index.js";

const RETRY_MS = 30_000;
const MAX_PAGES = 100;
const MAX_TOOLS = 10_000;

/** Owns a single connection's discovery and invalidation. Every published array is a complete snapshot. */
export class McpToolCatalog {
	private readonly lifecycle = new AbortController();
	private legacyNotifications = false;
	private modernSubscription = false;
	private listen?: Promise<void>;
	private listenAfter = 0;
	private refreshAfter = 0;
	private pending?: Promise<boolean>;
	private revision = 0;
	private loadedRevision = 0;
	private snapshot: McpTool[] = [];

	constructor(private readonly diagnostic: (message: string) => void) {}

	get tools(): McpTool[] {
		return this.snapshot;
	}

	notifyLegacyChange(): void {
		if (this.legacyNotifications) this.revision++;
	}

	async initialize(client: McpClientHandle, result: McpInitializeResult): Promise<void> {
		if (!result.capabilities?.tools) return;
		if (result.capabilities.tools.listChanged === true) {
			this.modernSubscription = result.protocolVersion === MCP_MODERN_PROTOCOL_VERSION;
			this.legacyNotifications = !this.modernSubscription;
		}
		this.listenForChanges(client);
		this.revision++;
		await this.read(client, false);
	}

	refresh(client: McpClientHandle): Promise<boolean> {
		this.listenForChanges(client);
		if (this.lifecycle.signal.aborted || this.revision === this.loadedRevision || Date.now() < this.refreshAfter) {
			return Promise.resolve(false);
		}
		this.pending ??= this.read(client, true).finally(() => {
			this.pending = undefined;
		});
		return this.pending;
	}

	close(): void {
		this.lifecycle.abort();
	}

	private async read(client: McpClientHandle, forceRefresh: boolean): Promise<boolean> {
		const revision = this.revision;
		const signal = AbortSignal.any([this.lifecycle.signal, AbortSignal.timeout(30_000)]);
		try {
			const tools = await listAllTools(client, forceRefresh, signal);
			signal.throwIfAborted();
			// A notification during discovery belongs to the next refresh. Do not publish a mixed list.
			if (forceRefresh && revision !== this.revision) return false;
			this.snapshot = tools;
			this.loadedRevision = revision;
			this.refreshAfter = 0;
			return true;
		} catch (error) {
			if (!this.lifecycle.signal.aborted) {
				this.refreshAfter = Date.now() + RETRY_MS;
				this.diagnostic(`Failed to list tools: ${error instanceof Error ? error.message : String(error)}`);
			}
			return false;
		}
	}

	private listenForChanges(client: McpClientHandle): void {
		const signal = this.lifecycle.signal;
		if (
			!this.modernSubscription ||
			this.listen ||
			!client.listenSubscriptions ||
			signal.aborted ||
			Date.now() < this.listenAfter
		)
			return;
		this.listen = client
			.listenSubscriptions(
				{ toolsListChanged: true },
				({ method }) => {
					if (
						!signal.aborted &&
						(method === MCP_TOOL_LIST_CHANGED || method === "notifications/subscriptions/acknowledged")
					) {
						this.revision++;
					}
				},
				{ signal },
			)
			.then(
				() => undefined,
				() => {
					if (!signal.aborted) this.diagnostic("Tool list subscription ended before it could be confirmed");
				},
			)
			.finally(() => {
				this.listen = undefined;
				this.listenAfter = Date.now() + RETRY_MS;
			});
	}
}

async function listAllTools(client: McpClientHandle, forceRefresh: boolean, signal: AbortSignal): Promise<McpTool[]> {
	const tools = new Map<string, McpTool>();
	const cursors = new Set<string>();
	let cursor: string | undefined;
	for (let page = 0; page < MAX_PAGES; page++) {
		signal.throwIfAborted();
		const result = await client.listTools(cursor, { forceRefresh, signal });
		for (const tool of result.tools) {
			tools.set(tool.name, tool);
			if (tools.size > MAX_TOOLS) throw new Error("Too many MCP tools");
		}
		cursor = result.nextCursor;
		if (!cursor) return [...tools.values()];
		if (cursors.has(cursor)) throw new Error("Repeated MCP tool list cursor");
		cursors.add(cursor);
	}
	throw new Error("Too many MCP tool list pages");
}
