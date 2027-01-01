import { join } from "node:path";
import { getAgent567HomePath } from "@567agent/action-rpc";
import { McpDeviceCodeRequestError, runMcpBrowserOAuthFlow } from "@567agent/runtime-mcp";
import type { McpOAuthStateStore, McpOAuthStoredState } from "@567agent/runtime-mcp/auth";
import {
	createMcpBrowserOAuthSdkSession,
	FileMcpOAuthStateStore,
	McpOAuthProvider,
	runMcpDeviceAuthorizationFlow,
} from "@567agent/runtime-node/mcp";
import type { McpHttpServerConfigData } from "../../preload/api-types/mcp.js";
import { mainT } from "../i18n/index.js";
import { openExternalUrl } from "../open-external.js";
import { createDeviceCodePresentation, createOAuthCallbackSession } from "./mcp-oauth-host-ui.js";

const CLIENT_NAME = "567 Agent";
const CLIENT_VERSION = "1.0.0";
const DEFAULT_TIMEOUT_MS = 60_000;
const AUTH_WAIT_TIMEOUT_MS = 5 * 60_000;
const DEVICE_FLOW_FALLBACK_ISSUER = "https://github.com/login/oauth";

export interface DesktopMcpBrowserLoginOptions {
	readonly serverName: string;
	readonly serverUrl: string;
	readonly oauthClientId?: string;
	/** 默认 Streamable HTTP；`type: "sse"` 的服务器传 `"sse"`。 */
	readonly transport?: "streamable-http" | "sse";
}

export interface DesktopMcpDeviceLoginOptions {
	readonly serverName: string;
	readonly serverUrl: string;
	readonly clientId: string;
	readonly scopes?: string;
}

export interface DesktopMcpOAuthServiceOptions {
	readonly authDirectory: string;
	readonly openUrl: (url: string) => void | Promise<void>;
	readonly browserFlow?: typeof runMcpBrowserOAuthFlow;
	readonly deviceFlow?: typeof runMcpDeviceAuthorizationFlow;
}

/** Desktop-owned interactive OAuth UX around the transport-neutral runtime flows. */
export class DesktopMcpOAuthService {
	private readonly store: FileMcpOAuthStateStore;
	private readonly browserFlow: typeof runMcpBrowserOAuthFlow;
	private readonly deviceFlow: typeof runMcpDeviceAuthorizationFlow;

	constructor(private readonly options: DesktopMcpOAuthServiceOptions) {
		this.store = new FileMcpOAuthStateStore({ authDirectory: options.authDirectory });
		this.browserFlow = options.browserFlow ?? runMcpBrowserOAuthFlow;
		this.deviceFlow = options.deviceFlow ?? runMcpDeviceAuthorizationFlow;
	}

	/** First-time auth must not touch the named credential until the settings queue accepts the new server. */
	async prepareInstall(serverName: string, server: McpHttpServerConfigData): Promise<() => () => void> {
		let pending: McpOAuthStoredState | undefined;
		const staging: McpOAuthStateStore = {
			load: () => pending,
			save: (_, state) => {
				pending = state;
			},
			clear: () => {
				pending = undefined;
			},
			hasTokens: () => Boolean(pending?.tokens?.access_token || pending?.tokens?.refresh_token),
		};
		const serverUrl = server.url.trim();
		const clientId = server.oauthClientId?.trim();
		if (server.oauthDeviceFlow) {
			if (!clientId) throw new Error("Missing oauthClientId for device flow");
			await this.loginDevice({ serverName, serverUrl, clientId, scopes: server.oauthScopes }, staging);
		} else {
			await this.loginBrowser({ serverName, serverUrl, oauthClientId: clientId }, staging);
		}
		return () => {
			if (!pending) return () => {};
			const previous = this.store.load(serverName);
			this.store.save(serverName, pending);
			return () => {
				if (previous) this.store.save(serverName, previous);
				else this.store.clear(serverName);
			};
		};
	}

	async loginBrowser(options: DesktopMcpBrowserLoginOptions, store: McpOAuthStateStore = this.store): Promise<void> {
		await this.browserFlow({
			serverName: options.serverName,
			serverUrl: options.serverUrl,
			authTimeoutMs: AUTH_WAIT_TIMEOUT_MS,
			createCallbackSession: createOAuthCallbackSession,
			openUrl: this.options.openUrl,
			createOAuthSession: ({ redirectUri, onRedirect }) => {
				const serverName = options.serverName.trim();
				const serverUrl = options.serverUrl.trim();
				const provider = new McpOAuthProvider({
					serverName,
					serverUrl,
					redirectUri,
					onRedirect,
					store,
					clientName: CLIENT_NAME,
					clientId: options.oauthClientId,
				});
				return createMcpBrowserOAuthSdkSession({
					url: new URL(serverUrl),
					transport: options.transport,
					authProvider: provider,
					clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
					timeout: DEFAULT_TIMEOUT_MS,
				});
			},
		});
	}

	async loginDevice(options: DesktopMcpDeviceLoginOptions, store: McpOAuthStateStore = this.store): Promise<void> {
		try {
			await this.deviceFlow({
				serverName: options.serverName,
				serverUrl: options.serverUrl,
				clientId: options.clientId,
				scopes: options.scopes,
				fallbackIssuer: DEVICE_FLOW_FALLBACK_ISSUER,
				store,
				createPresentation: createDeviceCodePresentation,
				openUrl: this.options.openUrl,
			});
		} catch (error) {
			if (error instanceof McpDeviceCodeRequestError && error.status === 422) {
				throw new Error(mainT("mcpOAuth.deviceFlowDisabled", { details: error.bodyPreview }));
			}
			throw error;
		}
	}

	logout(serverName: string): void {
		this.store.clear(serverName);
	}

	hasAuth(serverName: string): boolean {
		return this.store.hasTokens(serverName);
	}
}

let desktopMcpOAuthService: DesktopMcpOAuthService | undefined;

export function getDesktopMcpOAuthService(): DesktopMcpOAuthService {
	desktopMcpOAuthService ??= new DesktopMcpOAuthService({
		authDirectory: join(getAgent567HomePath(), "agent", "mcp-auth"),
		openUrl: openExternalUrl,
	});
	return desktopMcpOAuthService;
}
