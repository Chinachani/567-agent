// @vitest-environment jsdom
import { i18n, initI18n } from "@shared/i18n";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { RemotePairingState } from "../../../../preload/api-types/remote-pairing";

vi.mock("qrcode", () => ({
	default: { toString: async () => { throw new Error("svg generation failed"); } },
}));

import { RemotePairingSettings } from "./RemotePairingSettings";

afterEach(() => {
	cleanup();
	localStorage.removeItem("567.remote.relay_url");
	vi.restoreAllMocks();
});

it("keeps a new pairing when an older status read finishes late", async () => {
	initI18n();
	await i18n.changeLanguage("zh");
	const idle = { status: "idle", autoShareScreen: false, inputEnabled: false, inputSupported: true } as const;
	const connected = { ...idle, status: "connected", pairingId: "phone" } as const;
	let finishInitialRead!: (state: RemotePairingState) => void;
	const initialRead = new Promise<RemotePairingState>((resolve) => {
		finishInitialRead = resolve;
	});
	const getState = vi.fn(async () => connected as RemotePairingState).mockReturnValueOnce(initialRead);
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { remotePairing: { getState, create: async () => connected } },
	});
	const user = userEvent.setup();
	render(<RemotePairingSettings />);
	expect(screen.getByText("默认公共中继").closest("details")?.open).toBe(false);
	await user.click(screen.getByRole("button", { name: "生成二维码" }));
	await screen.findByText("已连接");
	await act(async () => finishInitialRead(idle));
	expect(screen.getByText("已连接")).toBeTruthy();
	expect(screen.getByRole("button", { name: "刷新二维码" })).toBeTruthy();
});

it("keeps the connection usable when IPC returns a failed preference change", async () => {
	initI18n();
	await i18n.changeLanguage("zh");
	const connected = { status: "connected", pairingId: "phone", autoShareScreen: false, inputEnabled: false, inputSupported: true } as const;
	const rejected = { ...connected, status: "error", errorCode: "operation_failed" } as const;
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { remotePairing: {
			getState: async () => connected,
			setInputEnabled: async () => rejected,
			setAutoShareScreen: async () => rejected,
		} },
	});
	const user = userEvent.setup();
	render(<RemotePairingSettings />);
	await screen.findByText("已连接");
	const input = screen.getByRole("switch", { name: "允许远程输入" });
	await user.click(input);
	expect((await screen.findByRole("alert")).textContent).toContain("远程输入尚未获准");
	await user.click(screen.getByRole("switch", { name: "自动共享屏幕" }));
	expect(await screen.findByText(/自动共享设置未能保存/)).toBeTruthy();
	expect(screen.getByText("已连接")).toBeTruthy();
	expect(input.getAttribute("aria-checked")).toBe("false");
	expect((input as HTMLButtonElement).disabled).toBe(false);
});

it("shows why remote input is unavailable and reports QR rendering errors", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: {
			remotePairing: {
				getState: async () => ({
					status: "ready",
					inviteUri: "agent567://pair?token=test",
					inputEnabled: false,
					inputSupported: false,
					inputSupportReason: "x11_display_unavailable",
				}),
				create: async () => { throw new Error("unused"); },
				setInputEnabled: async () => { throw new Error("unused"); },
				revoke: async () => ({ status: "idle", inputEnabled: false, inputSupported: false }),
			},
		},
	});

	render(<RemotePairingSettings />);

	expect(await screen.findByText(/Linux remote input requires an X11 or XWayland session/)).toBeTruthy();
	expect((await screen.findByRole("alert")).textContent).toContain("Couldn't generate the QR code");
});

it("Wayland input shows a pending system grant and recovers from cancellation without marking the connection failed", async () => {
    initI18n(); await i18n.changeLanguage("en");
    let deny!: (error: Error) => void;
    const status = { status: "connected", autoShareScreen: true, inputEnabled: false, inputSupported: true, inputPointerMode: "relative", pairingId: "paired", relayBaseUrl: "https://example.invalid" };
    Object.defineProperty(window, "agent567", { configurable: true, value: { remotePairing: {
        getState: async () => status,
        setInputEnabled: vi.fn(() => new Promise((_resolve, reject) => { deny = reject; })),
    } } });
    const user = userEvent.setup(); render(<RemotePairingSettings />);
    const input = await screen.findByRole("switch", { name: "Allow remote input" });
    await user.click(input);
    expect((input as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Confirm remote input permission/)).toBeTruthy();
    await act(async () => deny(new Error("cancelled")));
    expect((input as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole("alert").textContent).toContain("Screen viewing remains available");
});

it.each([
	{ language: "en", title: "Host your own relay", copyPrompt: "Copy AI prompt", copyCommands: "Copy preflight commands", copied: "Copied to clipboard.", failed: "Clipboard is unavailable" },
	{ language: "zh", title: "自部署中继", copyPrompt: "复制 AI 提示词", copyCommands: "复制预检命令", copied: "已复制到剪贴板。", failed: "无法访问剪贴板" },
])("shows localized relay guidance and copies only public instructions ($language)", async ({ language, title, copyPrompt, copyCommands, copied, failed }) => {
	initI18n();
	await i18n.changeLanguage(language);
	const relayBaseUrl = "https://private-relay.example.invalid";
	const create = vi.fn();
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: { remotePairing: {
			getState: async () => ({
				status: "ready",
				relayBaseUrl,
				inviteUri: "agent567://pair#test-bootstrap-secret",
				autoShareScreen: false,
				inputEnabled: false,
				inputSupported: false,
			}),
			create,
		} },
	});
	const user = userEvent.setup();
	const clipboardWrite = vi.spyOn(navigator.clipboard, "writeText");
	render(<RemotePairingSettings />);
	await screen.findByDisplayValue(relayBaseUrl);
	const summary = screen.getByText(title, { selector: "summary" });
	expect(summary.closest("details")?.open).toBe(false);
	await user.click(summary);
	await user.click(screen.getByRole("button", { name: copyCommands }));
	await waitFor(() => expect(screen.getByRole("status").textContent).toBe(copied));
	expect(await navigator.clipboard.readText()).toContain("deploy:dry --name my-567-relay");
	await user.click(screen.getByRole("button", { name: copyPrompt }));
	const prompt = await navigator.clipboard.readText();
	expect(prompt).toContain("apps/remote-relay/README.md");
	expect(prompt).toContain("/health");
	expect(prompt).not.toContain(relayBaseUrl);
	expect(prompt).not.toContain("test-bootstrap-secret");
	expect(create).not.toHaveBeenCalled();
	clipboardWrite.mockRejectedValueOnce(new Error("clipboard denied"));
	await user.click(screen.getByRole("button", { name: copyPrompt }));
	await waitFor(() => expect(screen.getByRole("status").textContent).toContain(failed));
	expect(screen.getByText(prompt)).toBeTruthy();
});

it("keeps the edited relay URL while users revoke the old pairing and generate a new code", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const idle = { status: "idle", autoShareScreen: false, inputEnabled: false, inputSupported: false } as const;
	let pairing: RemotePairingState = {
		...idle,
		status: "connected",
		pairingId: "old-pairing",
		relayBaseUrl: "https://old-relay.example.invalid",
	};
	const customRelay = "https://new-relay.example.invalid";
	const create = vi.fn(async (target: string) => {
		pairing = pairing.pairingId
			? { ...pairing, status: "error", errorCode: "relay_change_requires_revoke" }
			: { ...idle, status: "ready", pairingId: "new-pairing", relayBaseUrl: target };
		return pairing;
	});
	Object.defineProperty(window, "agent567", {
		configurable: true,
		value: {
			remotePairing: {
				getState: async () => pairing,
				create,
				revoke: async () => {
					pairing = idle;
					return pairing;
				},
			},
		},
	});
	const user = userEvent.setup();
	render(<RemotePairingSettings />);
	await user.click(screen.getByText("Relay settings"));
	const relayInput = await screen.findByDisplayValue(pairing.relayBaseUrl!);
	await user.clear(relayInput);
	await user.type(relayInput, customRelay);
	await user.click(screen.getByRole("button", { name: "Refresh QR code" }));
	expect((await screen.findByRole("alert")).textContent).toContain("Revoke the existing pairing");
	expect(screen.getByDisplayValue(customRelay)).toBe(relayInput);
	expect(localStorage.getItem("567.remote.relay_url")).toBeNull();
	await user.click(screen.getByRole("button", { name: "Keep current relay" }));
	expect(screen.getByDisplayValue("https://old-relay.example.invalid")).toBe(relayInput);
	await user.clear(relayInput);
	await user.type(relayInput, customRelay);
	await user.click(screen.getByRole("button", { name: "Revoke pairing" }));
	await screen.findByRole("button", { name: "Generate QR code" });
	expect(screen.queryByRole("alert")).toBeNull();
	await user.click(relayInput);
	await user.keyboard("{Enter}");
	await waitFor(() => expect(localStorage.getItem("567.remote.relay_url")).toBe(customRelay));
	expect(create).toHaveBeenLastCalledWith(customRelay);
});
