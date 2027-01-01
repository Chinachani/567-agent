import { isDeepStrictEqual } from "node:util";
import type { McpConfigData, McpConfigEdit, McpServerConfigData } from "../../preload/api-types/mcp.js";
import { validateMcpConfig } from "../mcp-config-validation.js";

export function parseMcpEdit(input: unknown): McpConfigEdit {
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid MCP edit");
	const { before, after, mode } = input as Record<string, unknown>;
	if (mode !== undefined && mode !== "oauth" && mode !== "rename" && mode !== "json" && mode !== "removeOAuth") {
		throw new Error("Invalid MCP edit mode");
	}
	const original = validateMcpConfig({ mcpServers: before }).mcpServers;
	const proposed = validateMcpConfig({ mcpServers: after }).mcpServers;
	const from = Object.keys(original);
	const to = Object.keys(proposed);
	if (mode === "rename" && (from.length !== 1 || to.length !== 1 || from[0] === to[0])) {
		throw new Error("Invalid MCP rename");
	}
	if (mode === "removeOAuth" && (from.length !== 1 || to.length !== 0)) throw new Error("Invalid MCP removal");
	if (
		mode === "oauth" &&
		(from.length > 1 ||
			(from.length === 1 && from[0] !== to[0]) ||
			to.length !== 1 ||
			to[0].trim() !== to[0] ||
			proposed[to[0]].type !== "http")
	) {
		throw new Error("Invalid OAuth install");
	}
	return { before: original, after: proposed, mode };
}

function settings(server: McpServerConfigData) {
	const { pinnedTools: _pins, ...rest } = server;
	return rest;
}

// IPC preserves optional undefined fields that are omitted by the JSON file.
function comparableSettings(server: McpServerConfigData) {
	return Object.fromEntries(Object.entries(settings(server)).filter(([, value]) => value !== undefined));
}

/** Visual forms never own pins. A JSON editor owns only the pin additions and removals it made. */
function updatedServer(
	base: McpServerConfigData,
	live: McpServerConfigData,
	proposed: McpServerConfigData,
	json: boolean,
): McpServerConfigData {
	const pins = new Set(live.pinnedTools);
	if (json) {
		const original = new Set(base.pinnedTools);
		const requested = new Set(proposed.pinnedTools);
		for (const name of original) if (!requested.has(name)) pins.delete(name);
		for (const name of requested) if (!original.has(name)) pins.add(name);
	}
	return { ...settings(proposed), ...(pins.size ? { pinnedTools: [...pins] } : {}) };
}

export function mergeMcpEdit(current: McpConfigData, edit: McpConfigEdit): McpConfigData {
	const servers = new Map(Object.entries(current.mcpServers));
	const before = new Map(Object.entries(edit.before));
	const after = new Map(Object.entries(edit.after));
	const renamed = edit.mode === "rename" ? Object.keys(edit.after)[0] : undefined;
	for (const [name, expected] of before) {
		const proposed = after.get(renamed ?? name);
		if (!renamed && edit.mode !== "oauth" && isDeepStrictEqual(expected, proposed)) continue;
		const live = servers.get(name);
		if (!live || !isDeepStrictEqual(comparableSettings(live), comparableSettings(expected)))
			throw new Error("MCP_EDIT_CONFLICT");
		if (renamed && servers.has(renamed)) throw new Error("MCP_EDIT_CONFLICT");
		if (!proposed || renamed) servers.delete(name);
		if (proposed) servers.set(renamed ?? name, updatedServer(expected, live, proposed, edit.mode === "json"));
	}
	for (const [name, proposed] of after) {
		if (before.has(name) || renamed) continue;
		if (servers.has(name) || (edit.mode === "oauth" && [...servers.keys()].some((key) => key.trim() === name))) {
			throw new Error("MCP_EDIT_CONFLICT");
		}
		servers.set(name, proposed);
	}
	return validateMcpConfig({ mcpServers: Object.fromEntries(servers) });
}
