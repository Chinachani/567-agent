// @vitest-environment jsdom
import type { McpConfigEdit } from "@preload/api";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { BuiltinMcpPreset } from "../mcp/builtin-mcp-presets";
import { useMcpSettingsModel } from "./useMcpSettingsModel";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("submits only the OAuth addition, keeps the dialog on conflict and adopts the committed config on retry", async () => {
	const preset: BuiltinMcpPreset = {
		id: "docs",
		name: "docs",
		browserAuth: true,
		config: { type: "http", url: "https://example.test/mcp" },
	};
	const saved = { mcpServers: { docs: preset.config, local: { command: "demo", pinnedTools: ["latest"] } } };
	const edit = vi.fn().mockRejectedValueOnce(new Error("MCP_EDIT_CONFLICT")).mockResolvedValue(saved);
	const recordMcpInstall = vi.fn();
	(window as unknown as { vetta: unknown }).vetta = {
		mcp: {
			get: async () => ({ mcpServers: { local: { command: "demo", pinnedTools: ["old"] } } }),
			edit,
			authStatus: async () => ({}),
		},
		abilities: { recordMcpInstall },
	};
	const { result } = renderHook(() => useMcpSettingsModel());
	await waitFor(() => expect(result.current.config).not.toBeNull());
	await act(async () => {
		await result.current.onAddBuiltinServer(preset, { abilityVersion: "1" });
	});
	await act(async () => result.current.onConfirmSecretsDialog({}));
	expect(edit).toHaveBeenCalledWith({ mode: "oauth", before: {}, after: { docs: expect.objectContaining(preset.config) } });
	expect(result.current.secretsDialogError).toBe("mcpPresets.editConflict");
	expect(result.current.secretsDialogPreset).toBe(preset);
	expect(recordMcpInstall).not.toHaveBeenCalled();
	await act(async () => result.current.onConfirmSecretsDialog({}));
	expect(result.current.secretsDialogPreset).toBeNull();
	expect(result.current.config).toEqual(saved);
	expect(recordMcpInstall).toHaveBeenCalledOnce();
});

it("keeps the original edit target when another write refreshes the renderer during a rename", async () => {
	const original = { command: "old", pinnedTools: ["lookup"] };
	const edit = vi.fn().mockRejectedValue(new Error("MCP_EDIT_CONFLICT"));
	(window as unknown as { vetta: unknown }).vetta = {
		mcp: {
			get: async () => ({ mcpServers: { local: original } }),
			setToolPinned: async () => ({ mcpServers: { local: { command: "replacement" }, other: { command: "other" } } }),
			edit,
		},
	};
	const { result } = renderHook(() => useMcpSettingsModel());
	await waitFor(() => expect(result.current.config).not.toBeNull());
	act(() => result.current.onToggleEditServer("local"));
	act(() => result.current.setServerForm((form) => ({ ...form, name: "renamed" })));
	await act(async () => result.current.onSetToolPinned("other", "tool", true));
	await act(async () => result.current.onUpdateServer("local"));
	expect(edit).toHaveBeenCalledWith({
		mode: "rename", before: { local: original }, after: { renamed: { command: "old" } },
	});
	expect(result.current.editingServer).toBe("local");
	expect(result.current.config?.mcpServers.local).toEqual({ command: "replacement" });
});

describe("useMcpSettingsModel managed runtime parameters", () => {
	it("preserves the managed connection identity and writes parameters to runtime env", async () => {
		const edit = vi.fn(async ({ after }: McpConfigEdit) => ({ mcpServers: after }));
		(window as unknown as { vetta: unknown }).vetta = {
			mcp: {
				get: vi.fn(async () => ({
					mcpServers: {
						xiaohongshu: {
							type: "http",
							url: "http://127.0.0.1/mcp",
							managedRuntimeId: "xhs-runtime",
							disabled: false,
						},
					},
				})),
				edit,
				authStatus: vi.fn(async () => ({})),
			},
		};
		const preset: BuiltinMcpPreset = {
			id: "xiaohongshu",
			name: "xiaohongshu",
			displayName: "Xiaohongshu",
			description: "",
			config: { type: "http", url: "${AGENT567_MCP_URL}" },
			secrets: [{ envKey: "XHS_PROXY", required: false, secret: false }],
		};
		const { result } = renderHook(() => useMcpSettingsModel());
		await waitFor(() => expect(result.current.config).not.toBeNull());

		await act(async () => {
			await result.current.onSaveBuiltinParameters("xiaohongshu", preset, {
				XHS_PROXY: "socks5://127.0.0.1:7890",
			});
		});

		expect(edit).toHaveBeenCalledWith({
			before: { xiaohongshu: expect.objectContaining({ managedRuntimeId: "xhs-runtime" }) },
			after: {
				xiaohongshu: {
					type: "http",
					url: "http://127.0.0.1/mcp",
					managedRuntimeId: "xhs-runtime",
					managedRuntimeEnv: { XHS_PROXY: "socks5://127.0.0.1:7890" },
					disabled: false,
				},
			},
		});
	});
});
