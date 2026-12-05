import { randomUUID, X509Certificate } from "node:crypto";
import { decodeRemoteInputMessage } from "@567agent/remote-desktop";
import { BrowserWindow, desktopCapturer, dialog, ipcMain, screen, session, webContents } from "electron";
import type { RemotePairingState } from "../../preload/api-types/remote-pairing.js";
import { mainT } from "../i18n/messages.js";
import { getAppLogger } from "../logger.js";
import {
	configureRemoteDesktopHostMediaPermissions,
	registerRemoteDesktopVideoPermission,
} from "../speech-input/media-permissions.js";
import { resolveDesktopRemoteDesktopHostPaths } from "./desktop-remote-desktop-host-paths.js";
import { createSystemInputAdapter, type SystemInputAdapter } from "./system-input.js";
import type { WaylandInputTokens } from "./wayland-input.js";

export interface DesktopRemoteDesktopHostOptions {
	readonly signalingUrl?: string;
	readonly pairingToken?: string;
	readonly signalingTarget?: string;
	readonly signalingTargets?: readonly string[];
	readonly inputEnabled: boolean;
	readonly autoShareScreen?: boolean;
	readonly waylandInputTokens?: WaylandInputTokens;
	readonly onAutoShareScreenChange?: (enabled: boolean) => Promise<void>;
	readonly onInputCapabilityChange?: (supported: boolean, reason?: RemotePairingState["inputSupportReason"]) => void;
	readonly appRoot: string;
	readonly isPackaged: boolean;
	readonly devServerUrl?: string;
}

export interface DesktopRemoteDesktopHostHandle {
	readonly sessionId: string;
	readonly inputSupported: boolean;
	readonly inputGranted?: boolean;
	readonly inputPointerMode?: "absolute" | "relative";
	readonly inputSupportReason?: RemotePairingState["inputSupportReason"];
	revokeInput(): void;
	grantInput(): Promise<void>;
	setAutoShareScreen(enabled: boolean): void;
	stop(): Promise<void>;
}

const log = getAppLogger("remote-desktop-host");
let activeHost: DesktopRemoteDesktopHostHandle | undefined;

/** Starts the hidden renderer only when an explicit relay target is configured. */
export async function startDesktopRemoteDesktopHost(
	options: DesktopRemoteDesktopHostOptions,
	dependencies?: {
		readonly input: SystemInputAdapter;
		readonly showDialog: (options: Electron.MessageBoxOptions) => Promise<Electron.MessageBoxReturnValue>;
	},
): Promise<DesktopRemoteDesktopHostHandle> {
	if (activeHost) return activeHost;
	const signalingTargets = options.signalingTargets ?? [
		options.signalingTarget ?? `${options.signalingUrl}#${options.pairingToken}`,
	];
	const sessionId = remoteDesktopSessionId(signalingTargets[0] ?? "") ?? `desktop-${randomUUID()}`;
	const input =
		dependencies?.input ?? createSystemInputAdapter({ enabled: false, waylandTokens: options.waylandInputTokens });
	const showCaptureDialog = dependencies?.showDialog ?? showRemoteDesktopDialog;
	input.setEnabled(false);
	const paths = resolveDesktopRemoteDesktopHostPaths(options);
	const hostSession = session.fromPartition(`vetta-remote-desktop-${sessionId}`);
	const pinnedOrigins = new Map(
		signalingTargets.flatMap((target) => {
			const fingerprint = readTargetFingerprint(target);
			const origin = readTargetOrigin(target);
			return fingerprint && origin ? [[origin, fingerprint] as const] : [];
		}),
	);
	const window = new BrowserWindow({
		show: false,
		width: 1280,
		height: 720,
		webPreferences: {
			session: hostSession,
			backgroundThrottling: false,
			contextIsolation: true,
			nodeIntegration: false,
			preload: paths.preloadPath,
		},
	});
	let autoShareScreen = options.autoShareScreen === true;
	const loadHostPage = (): Promise<void> => {
		const query = {
			targets: JSON.stringify(signalingTargets),
			sessionId,
			retainCapture: String(autoShareScreen),
			pointerMode: input.pointerMode ?? "absolute",
		};
		if (options.isPackaged) return window.loadFile(paths.pagePath, { query });
		const page = `${options.devServerUrl ?? "http://127.0.0.1:3020"}/remote-desktop-host.html`;
		return window.loadURL(`${page}?${new URLSearchParams(query)}`);
	};
	const updateCaptureRetention = () => {
		if (!window.isDestroyed())
			void window.webContents
				.executeJavaScript(
					`window.dispatchEvent(new CustomEvent("vetta:remote-desktop:retain-capture", { detail: ${autoShareScreen} }))`,
				)
				.catch((error: unknown) => log.warn("capture retention update failed", { sessionId, error }));
	};
	const unregisterHostMediaPermissions = configureRemoteDesktopHostMediaPermissions(hostSession);
	const onCertificateError = (
		event: Electron.Event,
		url: string,
		_error: string,
		certificate: Electron.Certificate,
		callback: (isTrusted: boolean) => void,
	): void => {
		let origin: string | undefined;
		try {
			origin = new URL(url).origin;
		} catch {
			log.warn("remote desktop signaling certificate rejected", { sessionId, reason: "invalid_origin" });
			callback(false);
			return;
		}
		const expectedFingerprint = pinnedOrigins.get(origin);
		let actualFingerprint: string | undefined;
		try {
			actualFingerprint = new X509Certificate(certificate.data).fingerprint256.replaceAll(":", "").toLowerCase();
		} catch {
			actualFingerprint = undefined;
		}
		const matches = expectedFingerprint !== undefined && actualFingerprint === expectedFingerprint;
		if (!matches) {
			log.warn("remote desktop signaling certificate rejected", {
				sessionId,
				origin,
				error: _error,
				pinnedOriginConfigured: expectedFingerprint !== undefined,
				fingerprintMatches: false,
			});
			callback(false);
			return;
		}
		event.preventDefault();
		callback(true);
	};
	window.webContents.on("certificate-error", onCertificateError);
	const unregisterVideoPermission = registerRemoteDesktopVideoPermission(window.webContents.id);
	window.webContents.on("console-message", (_event, levelOrDetails, legacyMessage) => {
		// Electron versions have emitted both the legacy (level, message) pair and
		// a details object. Normalize both so signaling errors keep their cause.
		const details =
			typeof levelOrDetails === "number" ? { level: levelOrDetails, message: legacyMessage ?? "" } : levelOrDetails;
		const fields = { sessionId, level: details.level };
		if (details.level >= 2) log.warn(`renderer: ${details.message}`, fields);
		else log.info(`renderer: ${details.message}`, fields);
	});
	let captureSourceSupportsRemoteInput = false;
	let captureSourceSelected = false;
	const onInput = (_event: Electron.IpcMainEvent, message: unknown): void => {
		if (_event.sender.id !== window.webContents.id) return;
		if (!captureSourceSupportsRemoteInput) {
			return;
		}
		try {
			input.apply(decodeRemoteInputMessage(message));
		} catch {
			log.warn("invalid remote desktop IPC input rejected", { sessionId });
		}
	};
	const onRequestCapture = (_event: Electron.IpcMainEvent, routeIndex: unknown): void => {
		if (_event.sender.id !== window.webContents.id) return;
		if (
			typeof routeIndex !== "number" ||
			!Number.isSafeInteger(routeIndex) ||
			routeIndex < 0 ||
			routeIndex >= signalingTargets.length
		) {
			log.warn("invalid remote desktop capture route rejected", { sessionId });
			return;
		}
		log.info("remote desktop peer is ready; requesting display capture", { sessionId, routeIndex });
		void window.webContents
			.executeJavaScript(
				`window.dispatchEvent(new CustomEvent("vetta:remote-desktop:capture-request", { detail: ${routeIndex} }))`,
				true,
			)
			.catch((error: unknown) => log.warn("remote desktop capture activation failed", { sessionId, error }));
	};
	ipcMain.on("vetta:remote-desktop:input", onInput);
	ipcMain.on("vetta:remote-desktop:request-capture", onRequestCapture);
	let displayMediaHandlerInstalled = false;
	let stopped = false;
	let rendererGone = false;
	let rendererRetry: ReturnType<typeof setTimeout> | undefined;
	let lastRendererRetry = -Infinity;
	let grantRevision = 0;
	const updateInputPermission = () => {
		if (stopped || rendererGone || window.isDestroyed()) return;
		const enabled = inputEnabled && input.supported && captureSourceSupportsRemoteInput && input.granted !== false;
		void window.webContents
			.executeJavaScript(
				`window.dispatchEvent(new CustomEvent("vetta:remote-desktop:input-permission", { detail: ${JSON.stringify({ enabled, pointerMode: input.pointerMode ?? "absolute" })} }))`,
			)
			.catch(() => log.warn("remote input permission update could not be delivered", { sessionId }));
	};
	let inputEnabled = false;
	const invalidateMapping = () => {
		input.setCaptureTarget?.(undefined);
		updateInputPermission();
	};
	if (input.setCaptureTarget) {
		screen.on("display-metrics-changed", invalidateMapping);
		screen.on("display-added", invalidateMapping);
		screen.on("display-removed", invalidateMapping);
	}
	const detachDisplayMapping = () => {
		if (!input.setCaptureTarget) return;
		screen.removeListener("display-metrics-changed", invalidateMapping);
		screen.removeListener("display-added", invalidateMapping);
		screen.removeListener("display-removed", invalidateMapping);
	};
	const unsubscribeInput = input.onGrantedChange?.(updateInputPermission);
	const pendingCapture = new Set<() => void>();
	const clearCaptureSource = () => {
		grantRevision++;
		captureSourceSelected = false;
		captureSourceSupportsRemoteInput = false;
		inputEnabled = false;
		input.setEnabled(false);
		input.setCaptureTarget?.(undefined);
		updateInputPermission();
		options.onInputCapabilityChange?.(false, "capture_source_not_selected");
	};
	const onRendererGone = (_event: Electron.Event, details: Electron.RenderProcessGoneDetails) => {
		rendererGone = true;
		for (const deny of pendingCapture) deny();
		clearCaptureSource();
		autoShareScreen = false; // A replacement renderer must ask for the screen again.
		if (
			!rendererRetry &&
			!stopped &&
			["crashed", "oom", "abnormal-exit"].includes(details.reason) &&
			performance.now() - lastRendererRetry >= 300_000
		) {
			lastRendererRetry = performance.now();
			rendererRetry = setTimeout(() => {
				rendererRetry = undefined;
				if (stopped || window.isDestroyed() || window.webContents.isDestroyed()) return;
				rendererGone = false;
				void loadHostPage().catch(() => {
					rendererGone = true;
					log.warn("remote desktop capture renderer restart failed", { sessionId });
				});
			}, 1000);
		}
	};
	window.webContents.on("render-process-gone", onRendererGone);
	try {
		// The hidden renderer must never silently capture the first screen. Ask for
		// explicit, per-session consent and let the user choose the source first.
		hostSession.setDisplayMediaRequestHandler((request, callback) => {
			let settled = false;
			const deny = () => {
				respond(null);
			};
			const respond = (streams: Electron.Streams | null): boolean => {
				if (settled) return false;
				settled = true;
				pendingCapture.delete(deny);
				try {
					// Electron accepts null as denial, although the 35.x declaration omits it.
					// An empty object takes the native "missing video" error path instead.
					Reflect.apply(callback, undefined, [streams]);
					return true;
				} catch (error) {
					log.warn("remote desktop capture response expired", { sessionId, error });
					return false;
				}
			};
			if (stopped || rendererGone || pendingCapture.size > 0) {
				deny();
				return;
			}
			pendingCapture.add(deny);
			const requestingWebContents = request.frame ? webContents.fromFrame(request.frame) : undefined;
			log.info("remote desktop display capture requested", {
				sessionId,
				webContentsMatches: requestingWebContents?.id === window.webContents.id,
				videoRequested: request.videoRequested,
				audioRequested: request.audioRequested,
			});
			if (requestingWebContents?.id !== window.webContents.id || !request.videoRequested || request.audioRequested) {
				log.warn("remote desktop display media request rejected", {
					sessionId,
					hasFrame: request.frame !== null,
					videoRequested: request.videoRequested,
					audioRequested: request.audioRequested,
				});
				respond(null);
				return;
			}
			void (async () => {
				if (!autoShareScreen) {
					const consent = await showCaptureDialog({
						type: "question",
						title: mainT("remoteDesktopCapture.title"),
						message: mainT("remoteDesktopCapture.message"),
						detail: mainT("remoteDesktopCapture.detail"),
						checkboxLabel: mainT("remoteDesktopCapture.rememberDevice"),
						checkboxChecked: false,
						buttons: [mainT("remoteDesktopCapture.allowOnce"), mainT("remoteDesktopCapture.cancel")],
						defaultId: 0,
						cancelId: 1,
					});
					if (consent.response !== 0 || settled || stopped || window.isDestroyed()) {
						respond(null);
						return;
					}
					if (consent.checkboxChecked) {
						autoShareScreen = true;
						updateCaptureRetention();
						await options.onAutoShareScreenChange?.(true);
					}
				}
				const sources = await desktopCapturer.getSources({ types: ["screen", "window"] });
				if (settled || stopped || window.isDestroyed()) {
					deny();
					return;
				}
				if (sources.length === 0) {
					log.warn("remote desktop screen capture source unavailable", { sessionId });
					await showCaptureDialog({
						type: "warning",
						title: mainT("remoteDesktopCapture.title"),
						message: mainT("remoteDesktopCapture.noSources"),
						buttons: [mainT("remoteDesktopCapture.cancel")],
					});
					respond(null);
					return;
				}
				const primaryDisplayId = String(screen.getPrimaryDisplay().id);
				const primaryScreen = sources.find(
					(source) => source.id.startsWith("screen:") && source.display_id === primaryDisplayId,
				);
				// PipeWire returns the single source the user already chose in the system picker.
				const systemSelectedSource =
					process.platform === "linux" &&
					(process.env.XDG_SESSION_TYPE === "wayland" || Boolean(process.env.WAYLAND_DISPLAY)) &&
					sources.length === 1;
				let source = systemSelectedSource ? sources[0] : autoShareScreen ? primaryScreen : undefined;
				if (!source) {
					const sourceChoice = await showCaptureDialog({
						type: "question",
						title: mainT("remoteDesktopCapture.chooseTitle"),
						message: mainT("remoteDesktopCapture.chooseMessage"),
						buttons: [
							mainT("remoteDesktopCapture.cancel"),
							...sources.map(
								(candidate, index) =>
									candidate.name.trim() || mainT("remoteDesktopCapture.sourceFallback", { index: index + 1 }),
							),
						],
						defaultId: 1,
						cancelId: 0,
					});
					source = sources[sourceChoice.response - 1];
				}
				if (settled || stopped || window.isDestroyed()) return deny();
				if (!source || !respond({ video: source })) {
					clearCaptureSource();
					deny();
					return;
				}
				captureSourceSelected = true;
				const primaryDisplay = screen.getPrimaryDisplay();
				const waylandSingleScreenWithoutDisplayId =
					systemSelectedSource && source.id.startsWith("screen:") && source.display_id.length === 0;
				const mapsToPrimaryDisplay =
					source.id.startsWith("screen:") &&
					(source.display_id === primaryDisplayId || waylandSingleScreenWithoutDisplayId);
				input.setCaptureTarget?.(mapsToPrimaryDisplay ? primaryDisplay.bounds : undefined);
				captureSourceSupportsRemoteInput = input.pointerMode === "relative" || mapsToPrimaryDisplay;
				if (!captureSourceSupportsRemoteInput) {
					grantRevision++;
					inputEnabled = false;
					input.setEnabled(false);
				}
				updateInputPermission();
				options.onInputCapabilityChange?.(
					input.supported && captureSourceSupportsRemoteInput,
					input.unsupportedReason ??
						(captureSourceSelected && !captureSourceSupportsRemoteInput ? "capture_source_read_only" : undefined),
				);
				log.info("remote desktop screen capture granted", {
					sessionId,
					sourceCount: sources.length,
					sourceKind: source.id.split(":")[0],
					displayMapped: Boolean(source.display_id),
					pointerMode: input.pointerMode ?? "absolute",
				});
			})().catch((error: unknown) => {
				log.warn("remote desktop screen capture request failed", { sessionId, error });
				respond(null);
			});
		});
		displayMediaHandlerInstalled = true;

		await loadHostPage();
	} catch (error) {
		stopped = true;
		clearTimeout(rendererRetry);
		input.setEnabled(false);
		unsubscribeInput?.();
		detachDisplayMapping();
		unregisterVideoPermission();
		unregisterHostMediaPermissions();
		window.webContents.removeListener("render-process-gone", onRendererGone);
		window.webContents.removeListener("certificate-error", onCertificateError);
		ipcMain.removeListener("vetta:remote-desktop:input", onInput);
		ipcMain.removeListener("vetta:remote-desktop:request-capture", onRequestCapture);
		if (displayMediaHandlerInstalled) hostSession.setDisplayMediaRequestHandler(null);
		if (!window.isDestroyed()) window.destroy();
		throw error;
	}
	log.info("remote desktop host started", { sessionId, inputEnabled: input.supported });

	const handle: DesktopRemoteDesktopHostHandle = {
		sessionId,
		get inputPointerMode() {
			return input.pointerMode ?? "absolute";
		},
		get inputGranted() {
			return !stopped && inputEnabled && captureSourceSupportsRemoteInput && input.granted !== false;
		},
		get inputSupported() {
			return input.supported && captureSourceSupportsRemoteInput;
		},
		get inputSupportReason() {
			return (
				input.unsupportedReason ??
				(captureSourceSelected && !captureSourceSupportsRemoteInput
					? "capture_source_read_only"
					: !captureSourceSelected
						? "capture_source_not_selected"
						: undefined)
			);
		},
		revokeInput() {
			grantRevision++;
			inputEnabled = false;
			input.setEnabled(false);
			updateInputPermission();
		},
		async grantInput() {
			if (!stopped && captureSourceSupportsRemoteInput) {
				const revision = ++grantRevision;
				await input.setEnabled(true);
				if (stopped || !captureSourceSupportsRemoteInput || revision !== grantRevision) return;
				inputEnabled = true;
				updateInputPermission();
			}
		},
		setAutoShareScreen(enabled) {
			autoShareScreen = enabled;
			updateCaptureRetention();
		},
		async stop() {
			if (stopped) return;
			stopped = true;
			clearTimeout(rendererRetry);
			unsubscribeInput?.();
			detachDisplayMapping();
			for (const deny of pendingCapture) deny();
			input.setEnabled(false);
			unregisterVideoPermission();
			unregisterHostMediaPermissions();
			window.webContents.removeListener("render-process-gone", onRendererGone);
			window.webContents.removeListener("certificate-error", onCertificateError);
			hostSession.setDisplayMediaRequestHandler(null);
			ipcMain.removeListener("vetta:remote-desktop:input", onInput);
			ipcMain.removeListener("vetta:remote-desktop:request-capture", onRequestCapture);
			if (!window.isDestroyed()) window.destroy();
			activeHost = undefined;
			log.info("remote desktop host stopped", { sessionId });
		},
	};
	activeHost = handle;
	return handle;
}

function readTargetFingerprint(target: string): string | undefined {
	const fragment = target.split("#")[1];
	if (!fragment) return undefined;
	const value = new URLSearchParams(fragment).get("fingerprint")?.toLowerCase();
	return value && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}

async function showRemoteDesktopDialog(options: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
	// The isolated capture process injects its parent-owned dialog bridge instead.
	const { getMainWindow } = await import("../window-manager.js");
	const parent = getMainWindow();
	return parent && !parent.isDestroyed() && parent.isVisible()
		? dialog.showMessageBox(parent, options)
		: dialog.showMessageBox(options);
}

function readTargetOrigin(target: string): string | undefined {
	try {
		return new URL(target.split("#")[0]!).origin;
	} catch {
		return undefined;
	}
}

export async function stopDesktopRemoteDesktopHost(): Promise<void> {
	await activeHost?.stop();
}

function remoteDesktopSessionId(target: string): string | undefined {
	return /\/v1\/desktop\/([A-Za-z0-9_-]{24,128})\/host(?:#|$)/.exec(target)?.[1];
}
