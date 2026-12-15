import { beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopRemotePairingService } from "./desktop-remote-pairing-service.js";

const mocks = vi.hoisted(() => ({
	config: {} as Record<string, unknown>,
	readDesktopConfig: vi.fn(),
	updateDesktopConfig: vi.fn(),
	localRelay: undefined as unknown,
	startDesktopRemoteAccess: vi.fn(),
	startDesktopRemoteDesktopHost: vi.fn(),
	createDesktopRemoteCertificate: vi.fn(),
}));

vi.mock("../config/desktop-config-store.js", () => ({
	readDesktopConfig: mocks.readDesktopConfig,
	updateDesktopConfig: mocks.updateDesktopConfig,
}));
vi.mock("../credentials/desktop-credential-vault.js", () => ({ getDesktopCredentialVault: vi.fn() }));
vi.mock("../conversations/session-draft-store.js", () => ({
	getDesktopSessionDraftStore: () => ({ clearAppliedTransfers: vi.fn() }),
}));
vi.mock("./desktop-local-relay.js", () => ({ getDesktopLocalRelay: () => mocks.localRelay }));
vi.mock("./desktop-local-relay-certificate.js", () => ({
	createDesktopLocalRelayCertificate: mocks.createDesktopRemoteCertificate,
	isDesktopLocalRelayCertificateAuthority: (certificate: string) => certificate === "local-cert",
}));
vi.mock("./desktop-remote-access-service.js", () => ({
	startDesktopRemoteAccess: mocks.startDesktopRemoteAccess,
	stopDesktopRemoteAccess: vi.fn(),
}));
vi.mock("./desktop-remote-desktop-service.js", () => ({
	startDesktopRemoteDesktopHost: mocks.startDesktopRemoteDesktopHost,
	stopDesktopRemoteDesktopHost: vi.fn(),
}));

describe("DesktopRemotePairingService.restore", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.localRelay = undefined;
		mocks.config = {
			remoteControl: { pairingId: "pairing", relayBaseUrl: "wss://relay.example", inputEnabled: true },
		};
		mocks.readDesktopConfig.mockImplementation(async () => mocks.config);
		mocks.updateDesktopConfig.mockImplementation(
			async (updater: (config: Record<string, unknown>) => Record<string, unknown>) => {
				mocks.config = updater(mocks.config);
				return mocks.config;
			},
		);
	});

	it("revoking the pairing while the system input dialog is open cannot revive input or its saved configuration", async () => {
		mocks.localRelay = {
			getLanIp: () => "192.168.1.20",
			getLanUrl: () => "https://192.168.1.20:18789",
			getLoopbackUrl: () => "https://localhost:18789",
			start: vi.fn(),
			stop: vi.fn(),
		};
		mocks.createDesktopRemoteCertificate.mockResolvedValue({
			certificate: "local-cert",
			privateKey: "local-key",
			fingerprint: "a".repeat(64),
		});
		let allow!: () => void;
		mocks.startDesktopRemoteDesktopHost.mockResolvedValue({
			inputSupported: true,
			grantInput: () =>
				new Promise<void>((resolve) => {
					allow = resolve;
				}),
			revokeInput: vi.fn(),
		});
		const service = new DesktopRemotePairingService(
			{
				appRoot: "/app",
				isPackaged: true,
				conversationCwd: "/conversation",
				defaultRelayBaseUrl: "https://relay.example",
			},
			{ isAvailable: () => true, get: () => undefined, put: vi.fn(), remove: vi.fn() },
		);
		await service.create();
		const granting = service.setInputEnabled(true);
		await service.revoke();
		allow();
		expect(await granting).toMatchObject({ status: "idle", inputEnabled: false });
		expect((await mocks.readDesktopConfig()).remoteControl).toBeUndefined();
	});

	it("reports undecryptable saved credentials without an unhandled rejection or deleting them", async () => {
		const vault = {
			isAvailable: vi.fn(() => true),
			get: vi.fn(() => {
				throw new Error("safeStorage decrypt failed");
			}),
			put: vi.fn(),
			remove: vi.fn(),
		};
		const service = new DesktopRemotePairingService(
			{ appRoot: "/app", isPackaged: true, conversationCwd: "/conversation" },
			vault,
		);

		await expect(service.restore()).resolves.toBeUndefined();
		expect(service.getState()).toMatchObject({
			status: "error",
			inputPermissionEnabled: true,
			inputEnabled: false,
			inputSupported: false,
		});
		expect(service.getState().error).toContain("create a new pairing");
		expect(vault.remove).not.toHaveBeenCalled();
		expect(vault.put).not.toHaveBeenCalled();
	});

	it("connects to both cloud and certificate-pinned LAN relay routes", async () => {
		const canInteract = vi.fn(() => false);
		mocks.localRelay = {
			canInteract,
			getLanIp: () => "192.168.1.20",
			getLanUrl: () => "https://192.168.1.20:18789",
			getLoopbackUrl: () => "https://localhost:18789",
			start: vi.fn(),
			stop: vi.fn(),
		};
		mocks.createDesktopRemoteCertificate.mockResolvedValue({
			certificate: "local-cert",
			privateKey: "local-key",
			fingerprint: "a".repeat(64),
		});
		mocks.startDesktopRemoteDesktopHost.mockResolvedValue({
			inputSupported: false,
			inputSupportReason: "x11_display_unavailable",
		});
		const service = new DesktopRemotePairingService(
			{
				appRoot: "/app",
				isPackaged: true,
				conversationCwd: "/conversation",
				defaultRelayBaseUrl: "https://relay.example",
			},
			{ isAvailable: () => true, get: () => undefined, put: vi.fn(), remove: vi.fn() },
		);

		await service.create();
		expect(service.getState()).toMatchObject({
			inputSupported: false,
			inputSupportReason: "x11_display_unavailable",
		});

		const accessOptions = mocks.startDesktopRemoteAccess.mock.calls[0]?.[0];
		expect(accessOptions.controlTargets).toHaveLength(2);
		expect(accessOptions.controlTargets[0].target).toContain("wss://relay.example/v1/relay/");
		expect(accessOptions.controlTargets[1].target).toContain("wss://localhost:18789/v1/relay/");
		expect(accessOptions.controlTargets[1].webSocketCaCertificate).toBe("local-cert");
		const hostOptions = mocks.startDesktopRemoteDesktopHost.mock.calls[0]?.[0];
		expect(hostOptions.signalingTargets).toHaveLength(2);
		expect(hostOptions.signalingTargets[0]).toContain("wss://relay.example/v1/desktop/");
		expect(hostOptions.signalingTargets[1]).toContain("fingerprint=");
		const [cloud, lan] = accessOptions.controlTargets;
		expect(cloud.canInteract("pc", "phone")).toBe(true);
		expect(lan.canInteract("pc", "phone")).toBe(false);
		expect(canInteract).toHaveBeenCalledWith(accessOptions.pairingId, "pc", "phone");
		canInteract.mockReturnValue(true);
		expect(lan.canInteract("pc", "phone")).toBe(true);
		await service.revoke();
		expect(cloud.canInteract("pc", "phone")).toBe(false);
		expect(lan.canInteract("pc", "phone")).toBe(false);
	});

	it("persists a newly created pairing so a new service can restore it", async () => {
		let lanIp = "192.168.1.20";
		const start = vi.fn();
		const stop = vi.fn();
		mocks.localRelay = {
			getLanIp: () => lanIp,
			getLanUrl: () => `https://${lanIp}:18789`,
			getLoopbackUrl: () => "https://localhost:18789",
			start,
			stop,
		};
		mocks.createDesktopRemoteCertificate.mockResolvedValue({
			certificate: "local-cert",
			privateKey: "local-key",
			fingerprint: "a".repeat(64),
		});
		mocks.startDesktopRemoteDesktopHost.mockResolvedValue({ inputSupported: false, setAutoShareScreen: vi.fn() });
		const storedCredentials = new Map<string, string>();
		const vault = {
			isAvailable: () => true,
			get: vi.fn((ref: { name: string }) => storedCredentials.get(ref.name)),
			put: vi.fn((ref: { name: string }, value: string) => storedCredentials.set(ref.name, value)),
			remove: vi.fn((ref: { name: string }) => storedCredentials.delete(ref.name)),
		};
		const options = {
			appRoot: "/app",
			isPackaged: true,
			conversationCwd: "/conversation",
			defaultRelayBaseUrl: "https://relay.example",
		};
		const creator = new DesktopRemotePairingService(options, vault);
		const created = await creator.create();
		const initialInvite = new URL(created.inviteUri!);
		expect(initialInvite.searchParams.has("bootstrap")).toBe(true);
		const desktopSecret = storedCredentials.get("desktop-secret");
		const { onResumeSecret } = start.mock.calls[0][1];
		onResumeSecret("phone-resume-secret");
		lanIp = "192.168.1.38";
		const stops = stop.mock.calls.length;
		const refreshed = await creator.create();
		const updateInvite = new URL(refreshed.inviteUri!);
		expect(refreshed).toMatchObject({ pairingId: created.pairingId, inviteResumeOnly: true });
		expect(updateInvite.searchParams.get("lan")).toBe("https://192.168.1.38:18789");
		expect(updateInvite.searchParams.get("lanFingerprint")).toBe(initialInvite.searchParams.get("lanFingerprint"));
		expect(updateInvite.searchParams.has("bootstrap")).toBe(false);
		expect(updateInvite.searchParams.has("resume")).toBe(false);
		expect(storedCredentials.get("desktop-secret")).toBe(desktopSecret);
		expect(storedCredentials.get("mobile-resume-secret")).toBe("phone-resume-secret");
		expect(stop).toHaveBeenCalledTimes(stops);
		for (const [address, errorCode] of [
			["https://another-relay.example", "relay_change_requires_revoke"],
			["http://invalid.example", "invalid_relay_url"],
		]) {
			const result = await creator.create(address).catch((error) => creator.reportOperationError(error));
			expect(result).toMatchObject({ status: "error", errorCode });
			expect(creator.getState()).toEqual(refreshed);
		}
		expect(creator.reportOperationError(new Error("cancelled"), "preference").status).toBe("error");
		expect(creator.getState()).toEqual(refreshed);

		expect(await mocks.readDesktopConfig()).toMatchObject({
			remoteControl: {
				pairingId: created.pairingId,
				relayBaseUrl: "https://relay.example",
				inputEnabled: false,
			},
		});

		mocks.startDesktopRemoteDesktopHost.mockResolvedValue({ inputSupported: false, setAutoShareScreen: vi.fn() });
		await creator.setAutoShareScreen(true);
		const saved = mocks.startDesktopRemoteDesktopHost.mock.lastCall?.[0].waylandScreenTokens;
		await saved.replace("selection-a");
		expect(vault.put).toHaveBeenCalledWith(
			expect.objectContaining({ ownerId: created.pairingId, name: "wayland-screen-restore" }),
			"selection-a",
			expect.anything(),
		);
		const restored = new DesktopRemotePairingService(options, vault);
		await restored.restore();
		expect(restored.getState()).toMatchObject({ status: "ready", pairingId: created.pairingId });
		expect(start.mock.lastCall?.[1]).toMatchObject({ resumeSecret: "phone-resume-secret" });
		const restoredInvite = await restored.create();
		expect(restoredInvite.inviteUri).toBe(refreshed.inviteUri);
		const selection = mocks.startDesktopRemoteDesktopHost.mock.lastCall?.[0].waylandScreenTokens;
		expect(await selection.read()).toBe("selection-a");
		await selection.replace("selection-b");
		expect(await selection.read()).toBe("selection-b");
		await restored.setAutoShareScreen(false);
		await selection.replace("late-selection");
		expect(await selection.read()).toBeNull();
		await restored.setAutoShareScreen(true);
		await selection.replace("selection-c");
		await restored.revoke();
		expect(await selection.read()).toBeNull();
	});
});
