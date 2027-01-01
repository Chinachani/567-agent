import { describe, expect, it, vi } from "vitest";
import {
	createMcpRuntimeToolSynchronizer,
	createMcpServerRuntimeToolSource,
	McpAuthRequiredError,
	type McpClientHandle,
	type McpConfig,
	type McpConfigSource,
	type McpInitializeParams,
	type McpInitializeResult,
	type McpJsonObject,
	type McpResourceReadResult,
	type McpServerConfig,
	McpServerSupervisor,
	type McpSubscriptionHandler,
	type McpSubscriptionsListenResult,
	type McpToolCallResult,
	type McpToolsListResult,
	type RuntimeMcpClientFactory,
} from "../src/index.js";

describe("McpServerSupervisor", () => {
	it("updates pins in place, snapshots them once per change and restores them only with a live server", async () => {
		const source = new MutableConfigSource({ docs: stdio("docs") });
		const factory = new FakeClientFactory();
		const supervisor = createSupervisor(source, factory.create);
		const registry = { register: vi.fn(), unregister: vi.fn(() => true) };
		const sync = createMcpRuntimeToolSynchronizer(createMcpServerRuntimeToolSource(supervisor), registry);
		await supervisor.initialize();
		try {
			const initial = await sync.refresh();
			const config = { command: "docs", pinnedTools: ["missing", "tool-docs", "tool-docs"] };
			source.servers.docs = config;
			source.signature = "pinned";
			const pinned = await sync.refresh();
			expect(initial.tools[0]?.pinned).toBeUndefined();
			expect(pinned).toMatchObject({ revision: initial.revision + 1, tools: [{ pinned: true }] });
			expect(await sync.refresh()).toBe(pinned);
			expect(registry.register).toHaveBeenCalledOnce();
			expect(factory.clients).toHaveLength(1);
			source.servers.docs = stdio("docs");
			source.signature = "unpinned";
			expect((await sync.refresh()).tools).toEqual(initial.tools);
			expect(factory.clients).toHaveLength(1);
			source.servers.docs = { ...config, disabled: true };
			source.signature = "disabled";
			expect((await sync.refresh()).tools).toEqual([]);
			source.servers.docs = config;
			source.signature = "enabled";
			expect((await sync.refresh()).tools).toEqual(pinned.tools);
			expect(factory.clients).toHaveLength(2);
			supervisor.setEnabled(false);
			expect((await sync.refresh()).tools).toEqual([]);
		} finally {
			sync.dispose();
			await supervisor.shutdown();
		}
	});

	it("publishes a complete changed tool list at refresh and keeps earlier leases and the last good list", async () => {
		vi.useFakeTimers();
		const client = new FakeClient("docs");
		let notify: (() => void) | undefined;
		const supervisor = createSupervisor(
			new MutableConfigSource({ docs: stdio("docs") }),
			(_name, _config, options) => {
				notify = options?.onToolListChanged;
				return client;
			},
		);
		try {
			vi.spyOn(client, "initialize").mockResolvedValue({
				protocolVersion: "2025-11-25",
				serverInfo: { name: "docs", version: "1" },
				capabilities: { tools: { listChanged: true } },
			});
			const page = (name: string, nextCursor?: string): McpToolsListResult => ({
				tools: [{ name, inputSchema: { type: "object" } }],
				nextCursor,
			});
			const listing = vi.spyOn(client, "listTools").mockResolvedValueOnce(page("original"));
			await supervisor.initialize();
			const lease = supervisor.getReadyServerBindings()[0].acquireLease();
			const names = () => supervisor.getReadyServerBindings()[0].view.tools.map((tool) => tool.name);
			try {
				listing.mockResolvedValueOnce(page("new-first", "offset-2")).mockRejectedValueOnce(new Error("offline"));
				expect(notify).toBeTypeOf("function");
				notify?.();
				notify?.();
				await Promise.all([supervisor.reloadIfChanged(), supervisor.reloadIfChanged()]);
				expect(names()).toEqual(["original"]);
				expect(listing).toHaveBeenCalledTimes(3);
				await supervisor.reloadIfChanged();
				expect(listing).toHaveBeenCalledTimes(3);
				await vi.advanceTimersByTimeAsync(30_001);
				listing.mockResolvedValueOnce(page("new-first", "offset-2")).mockResolvedValueOnce(page("new-last"));
				expect(await supervisor.reloadIfChanged()).toBe(true);
				expect(names()).toEqual(["new-first", "new-last"]);
				expect(lease.view.tools.map((tool) => tool.name)).toEqual(["original"]);
				expect(lease.client).toBe(client);
				expect(listing).toHaveBeenLastCalledWith("offset-2", expect.objectContaining({ forceRefresh: true }));
				await supervisor.reloadIfChanged();
				expect(listing).toHaveBeenCalledTimes(5);
			} finally {
				await lease.release();
			}
		} finally {
			await supervisor.shutdown();
			vi.useRealTimers();
		}
	});

	it("keeps a model turn usable when discovery stalls, then applies the next complete tool list", async () => {
		vi.useFakeTimers();
		const client = new FakeClient("docs");
		let notify: (() => void) | undefined;
		const supervisor = createSupervisor(
			new MutableConfigSource({ docs: stdio("docs") }),
			(_name, _config, options) => {
				notify = options?.onToolListChanged;
				return client;
			},
		);
		try {
			vi.spyOn(client, "initialize").mockResolvedValue({
				protocolVersion: "2025-11-25",
				serverInfo: { name: "docs", version: "1" },
				capabilities: { tools: { listChanged: true } },
			});
			const listing = vi.spyOn(client, "listTools");
			await supervisor.initialize();
			const names = async () => (await source.refresh()).tools.map(({ tool }) => tool.name);
			const source = createMcpServerRuntimeToolSource(supervisor);
			const initial = await names();
			let finishList: ((result: McpToolsListResult) => void) | undefined;
			listing.mockReturnValueOnce(
				new Promise((resolve) => {
					finishList = resolve;
				}),
			);
			notify?.();
			const during = names();
			await vi.advanceTimersByTimeAsync(200);
			await expect(during).resolves.toEqual(initial);
			// A change while discovery is running invalidates that result, even if all its pages returned.
			notify?.();
			const pending = supervisor.reloadIfChanged();
			finishList?.({ tools: [{ name: "obsolete", inputSchema: { type: "object" } }] });
			await expect(pending).resolves.toBe(false);
			expect(supervisor.getServerBinding("docs")?.view.tools.map((tool) => tool.name)).toEqual(["tool-docs"]);
			listing.mockResolvedValueOnce({ tools: [{ name: "current", inputSchema: { type: "object" } }] });
			const next = await names();
			expect(next).toHaveLength(1);
			expect(next[0]).toContain("current");
		} finally {
			await supervisor.shutdown();
			vi.useRealTimers();
		}
	});

	it("subscribes only on a modern connection, refreshes after notifications and cancels on retirement", async () => {
		const legacy = new FakeClient("legacy");
		let notify: McpSubscriptionHandler | undefined;
		let signal: AbortSignal | undefined;
		const listenSubscriptions = vi.fn<NonNullable<McpClientHandle["listenSubscriptions"]>>(
			(_filter, receive, options) => {
				notify = receive;
				signal = options?.signal;
				return new Promise<McpSubscriptionsListenResult>((_resolve, reject) => {
					signal?.addEventListener("abort", () => reject(signal?.reason), { once: true });
				});
			},
		);
		const modern = Object.assign(new FakeClient("modern"), { listenSubscriptions });
		vi.spyOn(modern, "initialize").mockResolvedValue({
			protocolVersion: "2026-07-28",
			serverInfo: { name: "modern", version: "1" },
			capabilities: { tools: { listChanged: true } },
		});
		const listing = vi.spyOn(modern, "listTools");
		const supervisor = createSupervisor(
			new MutableConfigSource({ modern: http("modern"), legacy: stdio("legacy") }),
			(name) => (name === "modern" ? modern : legacy),
		);
		try {
			await supervisor.initialize();
			expect(listenSubscriptions).toHaveBeenCalledOnce();
			expect(listenSubscriptions.mock.calls[0]?.[0]).toEqual({ toolsListChanged: true });
			await notify?.({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
			listing.mockResolvedValueOnce({ tools: [] });
			expect(await supervisor.reloadIfChanged()).toBe(true);
			expect(supervisor.getServerBinding("modern")?.view.tools).toEqual([]);
			expect(supervisor.getServerBinding("legacy")?.view.tools).toHaveLength(1);
			await supervisor.disableServer("modern");
			expect(signal?.aborted).toBe(true);
			await notify?.({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
			expect(await supervisor.reloadIfChanged()).toBe(false);
			expect(listing).toHaveBeenCalledTimes(2);
		} finally {
			await supervisor.shutdown();
		}
	});

	it("owns startup state while isolating server and discovery failures", async () => {
		const source = new MutableConfigSource({
			ready: stdio("ready"),
			broken: stdio("broken"),
			auth: http("auth"),
			disabled: { ...stdio("disabled"), disabled: true },
			toolsFail: stdio("tools-fail"),
		});
		const clients = new FakeClientFactory();
		clients.initializeErrors.set("broken", new Error("startup failed"));
		clients.initializeErrors.set("auth", new McpAuthRequiredError("auth", "https://auth.test/mcp"));
		clients.toolListErrors.add("toolsFail");
		const supervisor = createSupervisor(source, clients.create);

		await supervisor.initialize();

		expect(supervisor.getServerBinding("ready")?.view).toMatchObject({
			status: "ready",
			tools: [{ name: "tool-ready" }],
			resources: [{ name: "ready" }],
		});
		expect(supervisor.getServerBinding("broken")?.view).toMatchObject({
			status: "error",
			error: "startup failed",
		});
		expect(supervisor.getServerBinding("broken")?.client).toBeUndefined();
		expect(supervisor.getServerBinding("auth")?.view.status).toBe("needs_auth");
		expect(supervisor.getServerBinding("auth")?.client).toBeUndefined();
		expect(clients.clients.find((client) => client.name === "broken")?.closed).toBe(true);
		expect(clients.clients.find((client) => client.name === "auth")?.closed).toBe(true);
		expect(supervisor.getServerBinding("disabled")).toBeUndefined();
		expect(supervisor.getServerBinding("toolsFail")?.view).toMatchObject({
			status: "ready",
			tools: [],
			resources: [{ name: "toolsFail" }],
		});
		expect(supervisor.getStats()).toEqual({
			totalServers: 4,
			readyServers: 2,
			errorServers: 1,
			totalTools: 1,
			totalResources: 2,
			retiredServers: 0,
			activeLeases: 0,
		});
	});

	it("keeps a replaced connection alive until the admitted Turn releases its lease", async () => {
		const source = new MutableConfigSource({ docs: stdio("docs-v1") });
		const clients = new FakeClientFactory();
		const supervisor = createSupervisor(source, clients.create);
		await supervisor.initialize();
		const oldBinding = supervisor.getServerBinding("docs");
		if (!oldBinding?.client) throw new Error("Missing initial MCP binding");
		const oldClient = oldBinding.client as FakeClient;
		const lease = oldBinding.acquireLease();

		source.servers = { docs: stdio("docs-v2") };
		source.signature = "files-v2";
		expect(await supervisor.reloadIfChanged()).toBe(true);

		expect(oldClient.closed).toBe(false);
		expect(supervisor.getServerBinding("docs")?.client).not.toBe(oldClient);
		expect(supervisor.getStats()).toMatchObject({ retiredServers: 1, activeLeases: 1 });

		await lease.release();

		expect(oldClient.closed).toBe(true);
		expect(supervisor.getStats()).toMatchObject({ retiredServers: 0, activeLeases: 0 });
		await supervisor.shutdown();
	});

	it("keeps the complete last-known-good server set when one candidate fails", async () => {
		const source = new MutableConfigSource({
			stable: stdio("stable"),
			changed: stdio("changed-v1"),
			removed: stdio("removed"),
		});
		const clients = new FakeClientFactory();
		const supervisor = createSupervisor(source, clients.create);
		await supervisor.initialize();
		const changedClient = supervisor.getServerBinding("changed")?.client;
		const removedClient = supervisor.getServerBinding("removed")?.client;

		clients.initializeErrors.set("changed", new Error("candidate failed"));
		source.servers = {
			stable: stdio("stable"),
			changed: stdio("changed-v2"),
			added: stdio("added"),
		};
		source.signature = "files-v2";

		expect(await supervisor.reloadIfChanged()).toBe(false);
		expect(supervisor.getServerBinding("changed")?.client).toBe(changedClient);
		expect(supervisor.getServerBinding("removed")?.client).toBe(removedClient);
		expect(supervisor.getServerBinding("added")).toBeUndefined();
		expect(clients.clients.filter((client) => client.name === "added").at(-1)?.closed).toBe(true);
		await supervisor.shutdown();
	});

	it("retries a newly added server that failed to start once the backoff elapses", async () => {
		vi.useFakeTimers();
		try {
			const source = new MutableConfigSource({ stable: stdio("stable") });
			const clients = new FakeClientFactory();
			const supervisor = createSupervisor(source, clients.create);
			await supervisor.initialize();

			clients.initializeErrors.set("added", new Error("cold npx timeout"));
			source.servers = { stable: stdio("stable"), added: stdio("added") };
			source.signature = "files-v2";
			expect(await supervisor.reloadIfChanged()).toBe(false);
			expect(supervisor.getServerBinding("added")).toBeUndefined();

			// Config file untouched and the server is healthy now, but the backoff window still holds.
			clients.initializeErrors.delete("added");
			expect(await supervisor.reloadIfChanged()).toBe(false);
			expect(supervisor.getServerBinding("added")).toBeUndefined();

			vi.advanceTimersByTime(31_000);
			expect(await supervisor.reloadIfChanged()).toBe(true);
			expect(supervisor.getServerBinding("added")?.view.status).toBe("ready");
			await supervisor.shutdown();
		} finally {
			vi.useRealTimers();
		}
	});

	it("retries immediately when the config changes again after a failed generation", async () => {
		const source = new MutableConfigSource({ stable: stdio("stable") });
		const clients = new FakeClientFactory();
		const supervisor = createSupervisor(source, clients.create);
		await supervisor.initialize();

		clients.initializeErrors.set("added", new Error("bad args"));
		source.servers = { stable: stdio("stable"), added: stdio("added-v1") };
		source.signature = "files-v2";
		expect(await supervisor.reloadIfChanged()).toBe(false);

		clients.initializeErrors.delete("added");
		source.servers = { stable: stdio("stable"), added: stdio("added-v2") };
		source.signature = "files-v3";
		expect(await supervisor.reloadIfChanged()).toBe(true);
		expect(supervisor.getServerBinding("added")?.view.status).toBe("ready");
		await supervisor.shutdown();
	});

	it("diff-reconciles file config and retains live state when loading fails", async () => {
		const source = new MutableConfigSource({
			stable: stdio("stable"),
			changed: stdio("changed-v1"),
			removed: stdio("removed"),
		});
		const clients = new FakeClientFactory();
		const supervisor = createSupervisor(source, clients.create);
		await supervisor.initialize();
		const stableClient = supervisor.getServerBinding("stable")?.client;
		const changedClient = supervisor.getServerBinding("changed")?.client;

		source.servers = {
			stable: stdio("stable"),
			changed: stdio("changed-v2"),
			added: stdio("added"),
		};
		source.signature = "files-v2";
		expect(supervisor.hasConfigChanged()).toBe(true);
		expect(await supervisor.reloadIfChanged()).toBe(true);
		expect(supervisor.getServerBinding("stable")?.client).toBe(stableClient);
		expect(supervisor.getServerBinding("changed")?.client).not.toBe(changedClient);
		expect(supervisor.getServerBinding("removed")).toBeUndefined();
		expect(supervisor.getServerBinding("added")?.view.status).toBe("ready");
		expect(await supervisor.reloadIfChanged()).toBe(false);

		source.signature = "files-invalid";
		source.loadError = new Error("invalid config");
		expect(await supervisor.reloadIfChanged()).toBe(false);
		expect(supervisor.getServerBinding("stable")?.client).toBe(stableClient);
	});

	it("overlays and preserves a replaceable dynamic server set", async () => {
		const source = new MutableConfigSource({ stable: stdio("stable") });
		const clients = new FakeClientFactory();
		const supervisor = createSupervisor(source, clients.create);
		await supervisor.initialize();
		const dynamic = new Map<string, McpServerConfig>([["plugin-alpha", stdio("alpha")]]);

		expect(await supervisor.setDynamicServers({ servers: dynamic, signature: "plugins-v1" })).toBe(true);
		const firstClient = supervisor.getServerBinding("plugin-alpha")?.client;
		expect(await supervisor.setDynamicServers({ servers: dynamic, signature: "plugins-v1" })).toBe(false);
		expect(supervisor.getServerBinding("plugin-alpha")?.client).toBe(firstClient);

		await supervisor.reload();
		expect(supervisor.getServerBinding("stable")?.view.status).toBe("ready");
		expect(supervisor.getServerBinding("plugin-alpha")?.view.status).toBe("ready");

		expect(await supervisor.setDynamicServers({ servers: new Map(), signature: "none" })).toBe(true);
		expect(supervisor.getServerBinding("plugin-alpha")).toBeUndefined();
	});

	it("provides explicit lifecycle operations without product auth concerns", async () => {
		const source = new MutableConfigSource({ ready: stdio("ready") });
		const clients = new FakeClientFactory();
		const supervisor = createSupervisor(source, clients.create);
		await supervisor.initialize();

		await supervisor.disableServer("ready");
		expect(supervisor.getServerBinding("ready")?.view).toMatchObject({
			status: "stopped",
			config: { disabled: true },
		});
		await supervisor.enableServer("ready");
		expect(supervisor.getServerBinding("ready")?.view).toMatchObject({
			status: "ready",
			config: { disabled: false },
		});

		await supervisor.disconnectServer("ready", {
			status: "needs_auth",
			error: "credentials cleared",
		});
		expect(supervisor.getServerBinding("ready")).toMatchObject({
			view: { status: "needs_auth", tools: [], resources: [], error: "credentials cleared" },
			client: undefined,
		});
		await supervisor.restartServer("ready", stdio("ready"));
		expect(supervisor.getServerBinding("ready")?.view.status).toBe("ready");
		await supervisor.shutdown();
		expect(supervisor.getState().servers).toEqual([]);
	});
});

class MutableConfigSource implements McpConfigSource {
	signature = "files-v1";
	loadError: Error | undefined;

	constructor(public servers: Record<string, McpServerConfig>) {}

	loadGlobal(): McpConfig | null {
		return null;
	}

	loadProject(): McpConfig | null {
		return { mcpServers: this.servers };
	}

	loadMerged(): McpConfig {
		if (this.loadError) throw this.loadError;
		return { mcpServers: this.servers };
	}

	getMergedSignature(): string {
		return this.signature;
	}

	getConfigPaths(): { readonly global: string; readonly project: string } {
		return { global: "global.json", project: "project.json" };
	}
}

class FakeClientFactory {
	readonly initializeErrors = new Map<string, Error>();
	readonly toolListErrors = new Set<string>();
	readonly resourceListErrors = new Set<string>();
	readonly clients: FakeClient[] = [];

	readonly create: RuntimeMcpClientFactory = (name) => {
		const client = new FakeClient(
			name,
			this.initializeErrors.get(name),
			this.toolListErrors.has(name),
			this.resourceListErrors.has(name),
		);
		this.clients.push(client);
		return client;
	};
}

class FakeClient implements McpClientHandle {
	private initialized = false;
	closed = false;

	constructor(
		readonly name: string,
		private readonly initializeError?: Error,
		private readonly toolListError = false,
		private readonly resourceListError = false,
	) {}

	async initialize(_params: McpInitializeParams): Promise<McpInitializeResult> {
		if (this.initializeError) throw this.initializeError;
		this.initialized = true;
		return {
			protocolVersion: "test",
			serverInfo: { name: this.name, version: "1" },
			capabilities: { tools: {}, resources: {} },
		};
	}

	async listTools(): Promise<McpToolsListResult> {
		if (this.toolListError) throw new Error("tool discovery failed");
		return { tools: [{ name: `tool-${this.name}`, inputSchema: { type: "object" as const } }] };
	}

	async callTool(_name: string, _args?: McpJsonObject): Promise<McpToolCallResult> {
		return { content: [] };
	}

	async listResources() {
		if (this.resourceListError) throw new Error("resource discovery failed");
		return { resources: [{ uri: `test://${this.name}`, name: this.name }] };
	}

	async readResource(_uri: string): Promise<McpResourceReadResult> {
		return { contents: [] };
	}

	async listPrompts() {
		return { prompts: [] };
	}

	async close(): Promise<void> {
		this.closed = true;
	}

	getName(): string {
		return this.name;
	}

	getPid(): number | undefined {
		return 123;
	}

	isClientInitialized(): boolean {
		return this.initialized;
	}
}

function createSupervisor(source: McpConfigSource, clientFactory: RuntimeMcpClientFactory) {
	return new McpServerSupervisor({
		configSource: source,
		clientFactory,
		protocolVersion: "test",
		clientInfo: { name: "runtime-test", version: "1" },
	});
}

function stdio(command: string): McpServerConfig {
	return { command };
}

function http(name: string): McpServerConfig {
	return { type: "http", url: `https://${name}.test/mcp` };
}
