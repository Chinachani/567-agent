import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import type { RemoteConnectionState } from "@567agent/remote-control";
import type { RemotePairingState } from "../../preload/api-types/remote-pairing.js";
import type { RemotePairingErrorCode } from "../../shared/remote-pairing-ipc.js";
import { type DesktopConfig, readDesktopConfig, updateDesktopConfig } from "../config/desktop-config-store.js";
import { getDesktopSessionDraftStore } from "../conversations/session-draft-store.js";
import type { CredentialVault } from "../credentials/credential-vault.js";
import { getDesktopCredentialVault } from "../credentials/desktop-credential-vault.js";
import { getAppLogger } from "../logger.js";
import { getDesktopLocalRelay } from "./desktop-local-relay.js";
import {
	createDesktopLocalRelayCertificate,
	type DesktopLocalRelayCertificate,
	isDesktopLocalRelayCertificateAuthority,
} from "./desktop-local-relay-certificate.js";
import { startDesktopRemoteAccess, stopDesktopRemoteAccess } from "./desktop-remote-access-service.js";
import {
	type DesktopRemoteDesktopHostHandle,
	startDesktopRemoteDesktopHost,
	stopDesktopRemoteDesktopHost,
} from "./desktop-remote-desktop-service.js";
import { RemotePairingError, remotePairingErrorCode } from "./remote-pairing-errors.js";

const log = getAppLogger("remote-pairing");
const CREDENTIAL_NAMESPACE = "remote-control";
const CREDENTIAL_OWNER = "desktop";
const CREDENTIAL_NAME = "desktop-secret";
const LOCAL_RELAY_CERT_CREDENTIAL = "local-relay-tls";
const MOBILE_RESUME_CREDENTIAL = "mobile-resume-secret";
const MOBILE_BOOTSTRAP_CREDENTIAL = "mobile-bootstrap-secret";

interface SavedMobileBootstrap {
	readonly secret: string;
	readonly claimed: boolean;
}

export interface DesktopRemotePairingServiceOptions {
	readonly appRoot: string;
	readonly isPackaged: boolean;
	readonly devServerUrl?: string;
	readonly conversationCwd: string;
	readonly defaultRelayBaseUrl?: string;
}

export interface DesktopRemotePairingState {
	readonly status: "idle" | "ready" | "connected" | "error";
	readonly relayBaseUrl?: string;
	readonly pairingId?: string;
	readonly inviteUri?: string;
	readonly inviteResumeOnly?: boolean;
	readonly autoShareScreen: boolean;
	readonly inputEnabled: boolean;
	readonly inputPermissionEnabled?: boolean;
	readonly inputSupported: boolean;
	readonly inputPointerMode?: "absolute" | "relative";
	readonly inputSupportReason?: RemotePairingState["inputSupportReason"];
	readonly pairingWarnings?: RemotePairingState["pairingWarnings"];
	readonly error?: string;
	readonly errorCode?: RemotePairingErrorCode;
}

export class DesktopRemotePairingService {
	private readonly vault: Pick<CredentialVault, "isAvailable" | "get" | "put" | "remove">;
	private state: DesktopRemotePairingState = {
		status: "idle",
		autoShareScreen: false,
		inputEnabled: false,
		inputSupported: false,
	};
	private host: DesktopRemoteDesktopHostHandle | undefined;
	private localRelayCertificate: DesktopLocalRelayCertificate | undefined;
	private certificateChangedForUpgrade = false;
	private connectionState: RemoteConnectionState = "idle";
	private inputRequest = 0;
	private bootstrap: SavedMobileBootstrap | undefined;
	private creating: Promise<DesktopRemotePairingState> | undefined;

	constructor(
		private readonly options: DesktopRemotePairingServiceOptions,
		vault: Pick<CredentialVault, "isAvailable" | "get" | "put" | "remove"> = getDesktopCredentialVault(),
	) {
		this.vault = vault;
	}

	getState(): DesktopRemotePairingState {
		return {
			...this.state,
			inputPermissionEnabled: this.state.inputEnabled,
			inputSupported: this.host?.inputSupported === true,
			inputPointerMode: this.host?.inputPointerMode,
			inputEnabled:
				this.state.inputEnabled && this.host?.inputSupported === true && this.host.inputGranted !== false,
			inputSupportReason: this.host?.inputSupportReason ?? this.state.inputSupportReason,
		};
	}

	reportOperationError(error: unknown, scope: "pairing" | "preference" = "pairing"): DesktopRemotePairingState {
		const errorCode = remotePairingErrorCode(error);
		log.warn("remote pairing operation failed", {
			errorCode,
			error: error instanceof Error ? error.stack : String(error),
		});
		// A rejected edit or system permission dialog does not change the live connection.
		if (scope === "preference" || errorCode === "invalid_relay_url" || errorCode === "relay_change_requires_revoke") {
			return { ...this.getState(), status: "error", errorCode };
		}
		this.state = { ...this.state, status: "error", errorCode };
		return this.getState();
	}

	async restore(): Promise<void> {
		const config = await readDesktopConfig();
		const remote = config.remoteControl;
		const relay = normalizeRelayBaseUrl(remote?.relayBaseUrl);
		let secret: string | undefined;
		try {
			secret = this.readDesktopSecret();
		} catch (error) {
			const message = "Saved remote pairing credentials could not be decrypted; create a new pairing.";
			this.state = {
				status: "error",
				relayBaseUrl: relay,
				pairingId: remote?.pairingId,
				autoShareScreen: remote?.autoShareScreen === true,
				inputEnabled: remote?.inputEnabled === true,
				inputSupported: false,
				error: message,
				errorCode: remotePairingErrorCode(error),
			};
			log.warn("remote pairing credentials could not be restored; stored data was preserved", {
				error: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		if (!remote?.pairingId || !relay || !secret) return;
		this.state = {
			status: "ready",
			relayBaseUrl: relay,
			pairingId: remote.pairingId,
			autoShareScreen: remote.autoShareScreen === true,
			inputEnabled: remote.inputEnabled === true,
			inputSupported: false,
		};
		try {
			const localRelay = getDesktopLocalRelay();
			const lanIp = localRelay.getLanIp();
			this.localRelayCertificate = await this.getLocalRelayCertificate(lanIp);
			const resumeSecret = this.readMobileResumeSecret();
			this.bootstrap = this.readMobileBootstrap();
			if (resumeSecret) this.markBootstrapClaimed();
			this.state = {
				...this.state,
				pairingWarnings: [
					...(this.certificateChangedForUpgrade ? ["certificate_changed" as const] : []),
					...(lanIp === "127.0.0.1" ? ["lan_unavailable" as const] : []),
				],
			};
			await localRelay.start(this.localRelayCertificate, {
				pairingId: remote.pairingId,
				desktopSecret: secret,
				resumeSecret,
				bootstrapSecret: this.bootstrap?.secret,
				onResumeSecret: (resume) => this.storeMobileResumeSecret(resume),
			});
			const activeUrl = localRelay.getLoopbackUrl();
			await this.startActive(
				activeUrl,
				remote.pairingId,
				secret,
				remote.inputEnabled === true,
				this.bootstrap?.secret,
				this.localRelayCertificate,
				relay,
				remote.autoShareScreen === true,
			);
			if (remote.relayBaseUrl !== relay) {
				await this.persistRemoteConfig({ relayBaseUrl: relay });
			}
			this.state = {
				...this.state,
				status: this.connectionState === "online" ? "connected" : this.state.status,
				// Keep the user's persisted permission preference even while no
				// capture source is selected; getState derives the effective value.
				inputEnabled: remote.inputEnabled === true,
				autoShareScreen: remote.autoShareScreen === true,
				inputSupported: this.host?.inputSupported === true,
				inputPointerMode: this.host?.inputPointerMode,
				inputSupportReason: this.host?.inputSupportReason,
			};
			log.info("remote pairing restored", { pairingId: remote.pairingId });
		} catch (error) {
			this.state = {
				status: "error",
				relayBaseUrl: relay,
				pairingId: remote.pairingId,
				autoShareScreen: remote.autoShareScreen === true,
				inputEnabled: remote.inputEnabled === true,
				inputSupported: false,
				error: error instanceof Error ? error.message : String(error),
				errorCode: remotePairingErrorCode(error),
			};
			log.warn("remote pairing restore failed", { error: this.state.error });
		}
	}

	async create(relayBaseUrl?: string): Promise<DesktopRemotePairingState> {
		if (this.creating) return this.creating;
		const task = this.createOrRefresh(relayBaseUrl);
		this.creating = task;
		try {
			return await task;
		} finally {
			if (this.creating === task) this.creating = undefined;
		}
	}

	private async createOrRefresh(relayBaseUrl?: string): Promise<DesktopRemotePairingState> {
		const relay = normalizeRelayBaseUrl(relayBaseUrl ?? this.state.relayBaseUrl ?? this.options.defaultRelayBaseUrl);
		if (!relay) throw new RemotePairingError("invalid_relay_url", "Invalid remote relay URL");
		if (!this.vault.isAvailable())
			throw new RemotePairingError("secure_storage_unavailable", "Secure credential storage is unavailable");
		if (!this.state.pairingId) {
			const saved = (await readDesktopConfig()).remoteControl;
			if (saved?.pairingId && this.readDesktopSecret()) await this.restore();
		}
		if (this.state.pairingId) {
			if (this.state.relayBaseUrl !== relay) {
				throw new RemotePairingError(
					"relay_change_requires_revoke",
					"Revoke the existing pairing before changing relays",
				);
			}
			if (!this.localRelayCertificate) throw new Error("Desktop pairing could not be restored");
			return this.refreshInvite();
		}
		const localRelay = getDesktopLocalRelay();
		const lanIp = localRelay.getLanIp();
		this.certificateChangedForUpgrade = false;
		// Validate the saved certificate before revoking a working pairing. An
		// unreadable identity must be reset explicitly, not rotated on every launch.
		const certificate = await this.getLocalRelayCertificate(lanIp);
		await this.revoke(false);
		const pairingId = randomBytes(24).toString("base64url");
		const desktopSecret = randomBytes(32).toString("base64url");
		const bootstrapSecret = randomBytes(32).toString("base64url");
		this.vault.put(
			{ namespace: CREDENTIAL_NAMESPACE, ownerId: CREDENTIAL_OWNER, name: CREDENTIAL_NAME },
			desktopSecret,
			{ kind: "remote-desktop", consumer: "desktop" },
		);
		this.storeMobileBootstrap({ secret: bootstrapSecret, claimed: false });
		// Keep the local relay identity stable across pairing resets. Mobile clients
		// pin this certificate fingerprint; rotating it here strands saved pairings.
		this.localRelayCertificate = certificate;
		await localRelay.start(this.localRelayCertificate, {
			pairingId,
			desktopSecret,
			bootstrapSecret,
			onResumeSecret: (resumeSecret) => this.storeMobileResumeSecret(resumeSecret),
		});
		const loopbackUrl = localRelay.getLoopbackUrl();
		await this.persistRemoteConfig({ relayBaseUrl: relay, pairingId, inputEnabled: false });
		this.state = {
			status: "ready",
			relayBaseUrl: relay,
			pairingId,
			autoShareScreen: false,
			inputEnabled: false,
			inputSupported: false,
		};
		await this.startActive(
			loopbackUrl,
			pairingId,
			desktopSecret,
			false,
			bootstrapSecret,
			this.localRelayCertificate,
			relay,
			false,
		);
		this.state = {
			...this.state,
			inputSupported: this.host?.inputSupported === true,
			inputPointerMode: this.host?.inputPointerMode,
			inputSupportReason: this.host?.inputSupportReason,
			pairingWarnings: [
				...(this.certificateChangedForUpgrade ? (["certificate_changed"] as const) : []),
				...(lanIp === "127.0.0.1" ? (["lan_unavailable"] as const) : []),
			],
		};
		log.info("remote pairing created", { pairingId, host: hostname() });
		return this.refreshInvite();
	}

	private refreshInvite(): DesktopRemotePairingState {
		const { pairingId, relayBaseUrl } = this.state;
		if (!pairingId || !relayBaseUrl || !this.localRelayCertificate) throw new Error("Desktop pairing is unavailable");
		const bootstrap = this.bootstrap?.claimed === false ? this.bootstrap.secret : undefined;
		this.state = {
			...this.state,
			status: this.connectionState === "online" ? "connected" : "ready",
			error: undefined,
			errorCode: undefined,
			inviteResumeOnly: bootstrap === undefined,
			inviteUri: buildInviteUri(
				relayBaseUrl,
				pairingId,
				bootstrap,
				getDesktopLocalRelay().getLanUrl(),
				this.localRelayCertificate.fingerprint,
			),
		};
		return this.getState();
	}

	async resetCertificate(relayBaseUrl?: string): Promise<DesktopRemotePairingState> {
		const relay = normalizeRelayBaseUrl(relayBaseUrl ?? this.options.defaultRelayBaseUrl);
		if (!relay) throw new RemotePairingError("invalid_relay_url", "Invalid remote relay URL");
		if (!this.vault.isAvailable())
			throw new RemotePairingError("secure_storage_unavailable", "Secure credential storage is unavailable");
		await this.revoke();
		this.vault.remove({
			namespace: CREDENTIAL_NAMESPACE,
			ownerId: CREDENTIAL_OWNER,
			name: LOCAL_RELAY_CERT_CREDENTIAL,
		});
		this.certificateChangedForUpgrade = false;
		this.localRelayCertificate = undefined;
		log.info("local relay certificate reset by user");
		return this.create(relay);
	}

	async setInputEnabled(enabled: boolean): Promise<DesktopRemotePairingState> {
		const request = ++this.inputRequest;
		const host = this.host;
		const pairingId = this.state.pairingId;
		const effective = enabled && host?.inputSupported === true;
		if (effective) {
			try {
				await host?.grantInput();
			} catch (error) {
				if (request !== this.inputRequest) return this.getState();
				throw error;
			}
		} else {
			this.host?.revokeInput();
			this.vault.remove({
				namespace: CREDENTIAL_NAMESPACE,
				ownerId: this.state.pairingId ?? CREDENTIAL_OWNER,
				name: "wayland-input-restore",
			});
		}
		if (request !== this.inputRequest || host !== this.host) return this.getState();
		this.state = { ...this.state, inputEnabled: effective };
		await updateDesktopConfig((config) =>
			request === this.inputRequest && config.remoteControl?.pairingId === pairingId
				? { ...config, remoteControl: { ...config.remoteControl, inputEnabled: effective } }
				: config,
		);
		return this.getState();
	}

	async setAutoShareScreen(enabled: boolean): Promise<DesktopRemotePairingState> {
		if (!this.state.pairingId) throw new Error("请先配对手机");
		this.host?.setAutoShareScreen(enabled);
		if (!enabled)
			this.vault.remove({
				namespace: CREDENTIAL_NAMESPACE,
				ownerId: this.state.pairingId,
				name: "wayland-screen-restore",
			});
		await this.persistRemoteConfig({ autoShareScreen: enabled });
		this.state = { ...this.state, autoShareScreen: enabled };
		log.info("remote screen auto-share preference changed", { enabled });
		return this.getState();
	}

	async revoke(clearCredential = true): Promise<void> {
		++this.inputRequest;
		if (this.state.pairingId)
			this.vault.remove({
				namespace: CREDENTIAL_NAMESPACE,
				ownerId: this.state.pairingId,
				name: "wayland-input-restore",
			});
		if (this.state.pairingId)
			this.vault.remove({
				namespace: CREDENTIAL_NAMESPACE,
				ownerId: this.state.pairingId,
				name: "wayland-screen-restore",
			});
		await stopDesktopRemoteAccess();
		await stopDesktopRemoteDesktopHost();
		await getDesktopLocalRelay().stop();
		if (clearCredential) {
			try {
				getDesktopSessionDraftStore().clearAppliedTransfers(
					this.state.pairingId ? `${this.state.pairingId}:` : undefined,
				);
			} catch {
				// Revocation must continue even if draft receipt cleanup hits an I/O error.
			}
		}
		this.host = undefined;
		this.connectionState = "idle";
		this.vault.remove({ namespace: CREDENTIAL_NAMESPACE, ownerId: CREDENTIAL_OWNER, name: MOBILE_RESUME_CREDENTIAL });
		this.vault.remove({
			namespace: CREDENTIAL_NAMESPACE,
			ownerId: CREDENTIAL_OWNER,
			name: MOBILE_BOOTSTRAP_CREDENTIAL,
		});
		this.bootstrap = undefined;
		if (clearCredential)
			this.vault.remove({ namespace: CREDENTIAL_NAMESPACE, ownerId: CREDENTIAL_OWNER, name: CREDENTIAL_NAME });
		await updateDesktopConfig((config) => (config.remoteControl ? { ...config, remoteControl: undefined } : config));
		this.state = { status: "idle", autoShareScreen: false, inputEnabled: false, inputSupported: false };
		log.info("remote pairing revoked");
	}

	private async startActive(
		relay: string,
		pairingId: string,
		desktopSecret: string,
		inputEnabled: boolean,
		bootstrapSecret?: string,
		localRelayCertificate?: DesktopLocalRelayCertificate,
		cloudRelay?: string,
		autoShareScreen = false,
	): Promise<void> {
		const cloudParams = new URLSearchParams({
			pairing: desktopSecret,
			...(bootstrapSecret ? { bootstrap: bootstrapSecret } : {}),
		});
		const lanParams = new URLSearchParams(cloudParams);
		if (localRelayCertificate) lanParams.set("fingerprint", localRelayCertificate.fingerprint);
		const lanWebSocketRelay = toWebSocketBaseUrl(relay);
		const cloudWebSocketRelay = cloudRelay ? toWebSocketBaseUrl(cloudRelay) : undefined;
		const controlTargets = [
			...(cloudWebSocketRelay
				? [
						{
							target: `${cloudWebSocketRelay}/v1/relay/${pairingId}/desktop#${cloudParams.toString()}`,
							// The cloud relay authenticates both peers before acknowledging this pairing.
							canInteract: () => this.state.pairingId === pairingId,
							allowSessionMigrationTransfer: false,
						},
					]
				: []),
			{
				target: `${lanWebSocketRelay}/v1/relay/${pairingId}/desktop#${lanParams.toString()}`,
				webSocketCaCertificate: localRelayCertificate?.certificate,
				canInteract: (connectionId: string, peerDeviceId: string) =>
					this.state.pairingId === pairingId &&
					getDesktopLocalRelay().canInteract(pairingId, connectionId, peerDeviceId),
				allowSessionMigrationTransfer: Boolean(localRelayCertificate?.certificate),
			},
		];
		const signalingTargets = [
			...(cloudWebSocketRelay
				? [`${cloudWebSocketRelay}/v1/desktop/${pairingId}/host#${cloudParams.toString()}`]
				: []),
			`${lanWebSocketRelay}/v1/desktop/${pairingId}/host#${lanParams.toString()}`,
		];
		await startDesktopRemoteAccess({
			pairingId,
			controlTargets,
			conversationCwd: this.options.conversationCwd,
			onStateChange: (state) => {
				if (this.state.pairingId === pairingId) this.handleConnectionState(state);
			},
		});
		const screenRef = {
			namespace: CREDENTIAL_NAMESPACE,
			ownerId: pairingId,
			name: "wayland-screen-restore",
		} as const;
		this.host = await startDesktopRemoteDesktopHost({
			waylandScreenTokens: {
				read: async () => this.vault.get(screenRef) ?? null,
				replace: async (value) => {
					if (this.state.pairingId !== pairingId || !this.state.autoShareScreen) return;
					if (value) this.vault.put(screenRef, value, { kind: "wayland-screen", consumer: "desktop" });
					else this.vault.remove(screenRef);
				},
			},
			signalingTargets,
			inputEnabled,
			waylandInputTokens: {
				read: () =>
					this.vault.get({ namespace: CREDENTIAL_NAMESPACE, ownerId: pairingId, name: "wayland-input-restore" }),
				write: (value) =>
					this.vault.put(
						{ namespace: CREDENTIAL_NAMESPACE, ownerId: pairingId, name: "wayland-input-restore" },
						value,
						{ kind: "wayland-input", consumer: "desktop" },
					),
				clear: () =>
					this.vault.remove({
						namespace: CREDENTIAL_NAMESPACE,
						ownerId: pairingId,
						name: "wayland-input-restore",
					}),
			},
			appRoot: this.options.appRoot,
			isPackaged: this.options.isPackaged,
			devServerUrl: this.options.devServerUrl,
			autoShareScreen,
			onAutoShareScreenChange: async (enabled) => {
				await this.persistRemoteConfig({ autoShareScreen: enabled });
				this.state = { ...this.state, autoShareScreen: enabled };
			},
			onInputCapabilityChange: (supported, reason) => {
				if (supported && this.state.inputEnabled)
					void Promise.resolve(this.host?.grantInput()).catch(() => {
						this.state = { ...this.state, inputEnabled: false };
						log.warn("remote input permission was not granted");
					});
				else if (!supported) this.host?.revokeInput();
				this.state = {
					...this.state,
					inputSupported: supported,
					inputSupportReason: reason,
				};
			},
		});
	}

	private handleConnectionState(state: RemoteConnectionState): void {
		this.connectionState = state;
		if (state === "online") {
			this.markBootstrapClaimed();
			this.state = { ...this.state, status: "connected", error: undefined, errorCode: undefined };
			if (this.state.inviteUri) this.refreshInvite();
			return;
		}
		if (state === "connecting" || state === "reconnecting" || state === "recovering") {
			this.state = { ...this.state, status: "ready", error: undefined, errorCode: undefined };
			return;
		}
		if (state === "failed") {
			this.state = { ...this.state, status: "error", error: "远程连接失败", errorCode: "operation_failed" };
		}
	}

	private readDesktopSecret(): string | undefined {
		return this.readCredential(CREDENTIAL_NAME);
	}

	private readCredential(name: string): string | undefined {
		if (!this.vault.isAvailable())
			throw new RemotePairingError("secure_storage_unavailable", "Secure credential storage is unavailable");
		try {
			return this.vault.get({ namespace: CREDENTIAL_NAMESPACE, ownerId: CREDENTIAL_OWNER, name });
		} catch (error) {
			throw new RemotePairingError("credentials_unreadable", "Saved remote pairing credentials could not be read", {
				cause: error,
			});
		}
	}

	private async persistRemoteConfig(patch: NonNullable<DesktopConfig["remoteControl"]>): Promise<void> {
		await updateDesktopConfig((config) => {
			return { ...config, remoteControl: { ...config.remoteControl, ...patch } };
		});
	}

	private async getLocalRelayCertificate(ipAddress: string): Promise<DesktopLocalRelayCertificate> {
		const ref = { namespace: CREDENTIAL_NAMESPACE, ownerId: CREDENTIAL_OWNER, name: LOCAL_RELAY_CERT_CREDENTIAL };
		const stored = this.readCredential(LOCAL_RELAY_CERT_CREDENTIAL);
		if (stored) {
			let parsed: DesktopLocalRelayCertificate;
			try {
				parsed = JSON.parse(stored) as DesktopLocalRelayCertificate;
			} catch (error) {
				throw new RemotePairingError("credentials_unreadable", "Saved local relay certificate is malformed", {
					cause: error,
				});
			}
			if (
				!parsed ||
				typeof parsed.certificate !== "string" ||
				typeof parsed.privateKey !== "string" ||
				typeof parsed.fingerprint !== "string" ||
				!parsed.certificate ||
				!parsed.privateKey ||
				!parsed.fingerprint
			) {
				throw new RemotePairingError("credentials_unreadable", "Saved local relay certificate is incomplete");
			}
			if (isDesktopLocalRelayCertificateAuthority(parsed.certificate)) return parsed;
			this.certificateChangedForUpgrade = true;
		}
		const generated = await createDesktopLocalRelayCertificate(ipAddress);
		this.vault.put(ref, JSON.stringify(generated), { kind: "remote-relay-tls", consumer: "desktop" });
		return generated;
	}

	private readMobileResumeSecret(): string | undefined {
		return this.readCredential(MOBILE_RESUME_CREDENTIAL);
	}

	private readMobileBootstrap(): SavedMobileBootstrap | undefined {
		const saved = this.readCredential(MOBILE_BOOTSTRAP_CREDENTIAL);
		if (!saved) return undefined;
		const value = JSON.parse(saved) as Partial<SavedMobileBootstrap> | null;
		if (
			typeof value?.claimed !== "boolean" ||
			typeof value.secret !== "string" ||
			!/^[A-Za-z0-9_-]{32,256}$/.test(value.secret)
		) {
			throw new RemotePairingError("credentials_unreadable", "Saved mobile bootstrap credential is malformed");
		}
		return { secret: value.secret, claimed: value.claimed };
	}

	private storeMobileBootstrap(bootstrap: SavedMobileBootstrap): void {
		this.vault.put(
			{ namespace: CREDENTIAL_NAMESPACE, ownerId: CREDENTIAL_OWNER, name: MOBILE_BOOTSTRAP_CREDENTIAL },
			JSON.stringify(bootstrap),
			{ kind: "remote-mobile-bootstrap", consumer: "desktop" },
		);
		this.bootstrap = bootstrap;
	}

	private markBootstrapClaimed(): void {
		if (!this.bootstrap || this.bootstrap.claimed) return;
		const claimed = { ...this.bootstrap, claimed: true };
		this.bootstrap = claimed;
		try {
			this.storeMobileBootstrap(claimed);
		} catch {
			log.warn("Could not save claimed status for the mobile bootstrap");
		}
	}

	private storeMobileResumeSecret(secret: string): void {
		this.vault.put(
			{ namespace: CREDENTIAL_NAMESPACE, ownerId: CREDENTIAL_OWNER, name: MOBILE_RESUME_CREDENTIAL },
			secret,
			{ kind: "remote-mobile-resume", consumer: "desktop-local-relay" },
		);
		this.markBootstrapClaimed();
	}
}

function normalizeRelayBaseUrl(value: string | undefined): string | undefined {
	if (!value) return undefined;
	try {
		const parsed = new URL(value.trim());
		if (parsed.protocol !== "https:" && parsed.protocol !== "wss:") return undefined;
		const protocol = parsed.protocol === "wss:" ? "https:" : parsed.protocol;
		return `${protocol}//${parsed.host}${parsed.pathname}`.replace(/\/$/, "");
	} catch {
		return undefined;
	}
}

function toWebSocketBaseUrl(value: string): string {
	const parsed = new URL(value);
	if (parsed.protocol === "https:") parsed.protocol = "wss:";
	if (parsed.protocol !== "wss:") throw new Error("中继地址必须使用 HTTPS/WSS");
	return `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/$/, "");
}

function buildInviteUri(
	relay: string,
	pairingId: string,
	bootstrap?: string,
	lanUrl?: string,
	lanFingerprint?: string,
): string {
	const webRelay = relay.replace(/^ws/, "http");
	const params = new URLSearchParams({
		relay: webRelay,
		pairingId,
		...(bootstrap ? { bootstrap } : {}),
		...(lanUrl ? { lan: lanUrl } : {}),
		...(lanFingerprint ? { lanFingerprint } : {}),
	});
	return `agent567://pair?${params.toString()}`;
}
