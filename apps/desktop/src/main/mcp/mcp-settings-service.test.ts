import { describe, expect, it, vi } from "vitest";
import type { McpConfigData } from "../../preload/api-types/mcp.js";
import { McpSettingsService } from "./mcp-settings-service.js";

function createConfig(): McpConfigData {
	return {
		mcpServers: {
			web: {
				type: "http",
				url: "https://mcp.example.com",
				headers: { Authorization: "Bearer secret", "X-Region": "us" },
				oauthClientId: "public-client",
			},
			local: {
				command: "node",
				args: ["server.js"],
				env: { API_KEY: "secret", REGION: "us" },
			},
		},
	};
}

describe("McpSettingsService", () => {
	it("commits an OAuth add against queued pin, unpin and server changes and returns the merged settings", async () => {
		let config = createConfig();
		config.mcpServers.local.pinnedTools = ["old"];
		const service = new McpSettingsService({
			readConfig: async () => structuredClone(config),
			writeConfig: async (next) => {
				config = structuredClone(next);
			},
		});
		let signalStart!: () => void;
		let release!: () => void;
		const started = new Promise<void>((resolve) => {
			signalStart = resolve;
		});
		const finish = new Promise<void>((resolve) => {
			release = resolve;
		});
		const commit = vi.fn(() => vi.fn());
		const oauth = {
			prepareInstall: async () => {
				signalStart();
				await finish;
				return commit;
			},
			logout: vi.fn(),
		};
		const edit = { mode: "oauth", before: {}, after: { docs: { type: "http", url: "https://example.test" } } };
		const install = service.applyEdit(edit, oauth);
		await started;
		await service.setToolPinned("web", "lookup", true);
		await service.setToolPinned("local", "old", false);
		const add = service.upsert("later", { command: "demo" });
		release();
		await add;
		expect(await install).toEqual(config);
		expect(config.mcpServers.docs).toEqual(edit.after.docs);
		expect(config.mcpServers.later).toMatchObject({ command: "demo" });
		expect(config.mcpServers.local.pinnedTools).toBeUndefined();
		expect(config.mcpServers.web.pinnedTools).toEqual(["lookup"]);
		expect(commit).toHaveBeenCalledOnce();
	});

	it("rejects a new same-name server before publishing OAuth credentials or recording a write", async () => {
		let config = createConfig();
		const writeConfig = vi.fn(async (next: McpConfigData) => {
			config = next;
		});
		const service = new McpSettingsService({ readConfig: async () => structuredClone(config), writeConfig });
		const commit = vi.fn(() => vi.fn());
		const prepareInstall = vi.fn(async () => {
			await service.upsert("docs", { command: "winner" });
			return commit;
		});
		const edit = { mode: "oauth", before: {}, after: { docs: { type: "http", url: "https://example.test" } } };
		const oauth = { prepareInstall, logout: vi.fn() };
		await expect(service.applyEdit(edit, oauth)).rejects.toThrow(/MCP_EDIT_CONFLICT/);
		await expect(service.applyEdit(edit, oauth)).rejects.toThrow(/MCP_EDIT_CONFLICT/);
		expect(prepareInstall).toHaveBeenCalledOnce();
		expect(commit).not.toHaveBeenCalled();
		expect(writeConfig).toHaveBeenCalledOnce();
		expect(config.mcpServers.docs).toMatchObject({ command: "winner" });
	});

	it("carries live pins through stale edits and renames and rejects stale deletion or name collisions atomically", async () => {
		let config = createConfig();
		const service = new McpSettingsService({
			readConfig: async () => structuredClone(config),
			writeConfig: async (next) => {
				config = structuredClone(next);
			},
		});
		const before = structuredClone(config.mcpServers);
		await service.setToolPinned("local", "new", true);
		await service.setEnabled("web", false);
		await service.applyEdit({ before, after: { ...before, local: { command: "updated" } } });
		expect(config.mcpServers.web.disabled).toBe(true);
		expect(config.mcpServers.local.pinnedTools).toEqual(["new"]);
		const local = { ...config.mcpServers.local, debug: undefined };
		await service.setToolPinned("local", "new", false);
		await service.setToolPinned("local", "latest", true);
		const rename = { mode: "rename", before: { local }, after: { moved: local } };
		await expect(service.applyEdit({ ...rename, after: { web: local } })).rejects.toThrow(/MCP_EDIT_CONFLICT/);
		await expect(service.applyEdit({ before: { local: before.local }, after: {} })).rejects.toThrow(
			/MCP_EDIT_CONFLICT/,
		);
		await service.applyEdit(rename);
		expect(config.mcpServers.moved.pinnedTools).toEqual(["latest"]);
		expect(config.mcpServers.local).toBeUndefined();
	});

	it("rechecks a known OAuth upgrade target even when only its credentials change", async () => {
		let config = createConfig();
		const service = new McpSettingsService({
			readConfig: async () => structuredClone(config),
			writeConfig: async (next) => {
				config = next;
			},
		});
		const web = config.mcpServers.web;
		const edit = { mode: "oauth", before: { web }, after: { web } };
		const publish = vi.fn(() => vi.fn());
		const oauth = {
			prepareInstall: async () => {
				await service.setToolPinned("web", "search", true);
				return publish;
			},
			logout: vi.fn(),
		};
		expect((await service.applyEdit(edit, oauth)).mcpServers.web.pinnedTools).toEqual(["search"]);
		config.mcpServers.web = { command: "replacement" };
		await expect(service.applyEdit(edit, oauth)).rejects.toThrow(/MCP_EDIT_CONFLICT/);
		expect(publish).toHaveBeenCalledOnce();
	});

	it("applies only intentional JSON pin deltas and refuses partial imports", async () => {
		let config = createConfig();
		const service = new McpSettingsService({
			readConfig: async () => structuredClone(config),
			writeConfig: async (next) => {
				config = next;
			},
		});
		const local = config.mcpServers.local;
		local.pinnedTools = ["a", "b"];
		await service.setToolPinned("local", "a", false);
		await service.setToolPinned("local", "c", true);
		await service.applyEdit({
			mode: "json",
			before: { local },
			after: { local: { ...local, pinnedTools: ["a", "d"] } },
		});
		expect(config.mcpServers.local.pinnedTools).toEqual(["c", "d"]);
		await expect(service.applyEdit({ before: {}, after: { added: local, web: local } })).rejects.toThrow(
			/MCP_EDIT_CONFLICT/,
		);
		expect(config.mcpServers.added).toBeUndefined();
	});

	it("rolls back staged auth on write failure and leaves replacements signed in on a stale delete", async () => {
		const config = createConfig();
		const service = new McpSettingsService({
			readConfig: async () => config,
			writeConfig: async () => {
				throw new Error("read only");
			},
		});
		const rollback = vi.fn();
		const oauth = { prepareInstall: async () => () => rollback, logout: vi.fn() };
		const web = config.mcpServers.web;
		await expect(service.applyEdit({ mode: "oauth", before: {}, after: { docs: web } }, oauth)).rejects.toThrow(
			"read only",
		);
		expect(rollback).toHaveBeenCalledOnce();
		config.mcpServers.web = { command: "replacement" };
		await expect(service.applyEdit({ mode: "removeOAuth", before: { web }, after: {} }, oauth)).rejects.toThrow(
			/MCP_EDIT_CONFLICT/,
		);
		expect(oauth.logout).not.toHaveBeenCalled();
	});

	it("merges concurrent pin changes on disk and preserves approval settings and disabled servers", async () => {
		let config = createConfig();
		config.mcpServers.web.autoApprove = ["existing"];
		const initial = structuredClone(config);
		const writeConfig = vi.fn(async (next: McpConfigData) => {
			config = structuredClone(next);
		});
		const service = new McpSettingsService({ readConfig: async () => structuredClone(config), writeConfig });
		await Promise.all([
			service.setToolPinned("web", "lookup", true),
			service.setToolPinned("web", "lookup", true),
			service.setToolPinned("web", "find_doc", true),
		]);
		expect(writeConfig).toHaveBeenCalledTimes(2);
		expect(config.mcpServers.web.pinnedTools).toEqual(["lookup", "find_doc"]);
		expect(config.mcpServers.local).toEqual(initial.mcpServers.local);
		await service.setToolPinned("web", "lookup", false);
		expect(await service.setToolPinned("web", "find_doc", false)).toEqual(initial);
		await service.setEnabled("web", false);
		await expect(service.setToolPinned("web", "lookup", true)).rejects.toThrow(/disabled/);
		await expect(service.setToolPinned("absent", "lookup", true)).rejects.toThrow(/not found/);
		expect(config.mcpServers.web).toEqual({ ...initial.mcpServers.web, disabled: true });
	});

	it("records a newly added MCP server as an installed ability", async () => {
		let config: McpConfigData = { mcpServers: {} };
		const recordEvent = vi.fn();
		const service = new McpSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			recordEvent,
		});

		await service.upsert("demo", { type: "http", url: "https://mcp.example.com" });

		expect(recordEvent).toHaveBeenCalledWith({
			type: "resource.lifecycle",
			resourceKind: "mcp",
			resourceId: "demo",
			operation: "installed",
			source: "custom",
		});
	});

	it("returns redacted server details without exposing secrets", async () => {
		const service = new McpSettingsService({
			readConfig: async () => createConfig(),
			writeConfig: vi.fn(),
		});

		await expect(service.get("web")).resolves.toEqual({
			name: "web",
			type: "http",
			url: "https://mcp.example.com",
			headers: { Authorization: "***", "X-Region": "us" },
			disabled: false,
		});
		await expect(service.get("local")).resolves.toEqual({
			name: "local",
			type: "stdio",
			command: "node",
			args: ["server.js"],
			env: { API_KEY: "***", REGION: "us" },
			disabled: false,
		});
	});

	it("updates one server while preserving internal OAuth fields", async () => {
		let config = createConfig();
		const recordEvent = vi.fn();
		const writeConfig = vi.fn<(next: McpConfigData) => Promise<void>>(async (next) => {
			config = next;
		});
		const service = new McpSettingsService({
			readConfig: async () => config,
			writeConfig,
			recordEvent,
		});

		await expect(
			service.upsert("web", {
				type: "http",
				headers: { Authorization: "Bearer next" },
				disabled: true,
			}),
		).resolves.toEqual({
			name: "web",
			type: "http",
			url: "https://mcp.example.com",
			headers: { Authorization: "***" },
			disabled: true,
		});
		expect(writeConfig).toHaveBeenCalledWith(
			{
				mcpServers: {
					web: {
						type: "http",
						url: "https://mcp.example.com",
						headers: { Authorization: "Bearer next" },
						oauthClientId: "public-client",
						disabled: true,
					},
					local: {
						command: "node",
						args: ["server.js"],
						env: { API_KEY: "secret", REGION: "us" },
					},
				},
			},
			{ scope: "global" },
		);
		expect(recordEvent).toHaveBeenCalledWith({
			type: "resource.lifecycle",
			resourceKind: "mcp",
			resourceId: "web",
			operation: "updated",
		});
	});

	it("serializes enabled-state changes and removal", async () => {
		let config = createConfig();
		const recordEvent = vi.fn();
		const service = new McpSettingsService({
			readConfig: async () => config,
			writeConfig: async (next) => {
				config = next;
			},
			recordEvent,
		});

		await service.setEnabled("local", false);
		await service.remove("web");

		expect(config).toEqual({
			mcpServers: {
				local: {
					command: "node",
					args: ["server.js"],
					env: { API_KEY: "secret", REGION: "us" },
					disabled: true,
				},
			},
		});
		expect(recordEvent.mock.calls.map(([event]) => event)).toEqual([
			{
				type: "resource.lifecycle",
				resourceKind: "mcp",
				resourceId: "local",
				operation: "disabled",
			},
			{
				type: "resource.lifecycle",
				resourceKind: "mcp",
				resourceId: "web",
				operation: "uninstalled",
			},
		]);
	});
});
