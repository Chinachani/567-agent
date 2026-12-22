export type PluginExternalAgentClient = "codex" | "dsh" | "pi" | "claude" | "opencode" | "antigravity";

export interface PluginExternalAgentScope {
	readonly hostId: string | null;
	readonly project: string;
	readonly client: PluginExternalAgentClient;
}

export interface PluginExternalAgentSession {
	readonly selectionId: string;
	readonly displayId: string;
	readonly title?: string;
	readonly updatedAt?: number;
	readonly section?: { readonly id: string; readonly name: string };
	readonly model?: string;
	readonly modelProvider?: string;
	readonly sendable?: boolean;
	readonly readOnly?: boolean;
}

export interface PluginExternalAgentCatalog {
	readonly sessions: readonly PluginExternalAgentSession[];
	readonly nextCursor?: string;
}

export interface PluginExternalAgentDelivery {
	readonly requestId: string;
	readonly sessionId?: string;
	readonly status: string;
	readonly prompt: string;
	readonly updatedAt: number;
	readonly text?: string;
	readonly toolName?: string;
	readonly errorMessage?: string;
	readonly errorCode?: string;
}

export interface PluginExternalAgentHistory {
	readonly externalSessionId: string;
	readonly cwd: string;
	readonly model?: string;
	readonly modelProvider?: string;
	readonly messages: readonly { readonly role: "user" | "assistant" | "tool" | "thinking"; readonly text: string; readonly at?: number }[];
	readonly truncated: boolean;
	/** False means the session was selected but its optional context could not be read. */
	readonly historyAvailable?: boolean;
	readonly historyError?: string;
}

export interface PluginExternalAgentSources {
	readonly clients: readonly { readonly id: PluginExternalAgentClient; readonly label: string; readonly pluginId?: string }[];
	readonly hosts: readonly { readonly id: string; readonly label: string }[];
	readonly projects: readonly { readonly path: string; readonly name?: string; readonly hostId: string | null }[];
}

export interface PluginExternalAgentApi {
	sources(): Promise<PluginExternalAgentSources>;
	catalog(scope: PluginExternalAgentScope, cursor?: string): Promise<PluginExternalAgentCatalog>;
	create(scope: PluginExternalAgentScope): Promise<PluginExternalAgentSession>;
	/** Validate that a selected session is currently eligible for sending without starting a turn. */
	assertSendReady(scope: PluginExternalAgentScope, selectionId: string): Promise<void>;
	send(input: {
		scope: PluginExternalAgentScope;
		selectionId: string;
		requestId: string;
		prompt: string;
		checkedUnconfirmedRequestId?: string;
	}): Promise<PluginExternalAgentDelivery>;
	status(scope: PluginExternalAgentScope, selectionId: string, requestId?: string): Promise<PluginExternalAgentDelivery | null>;
	history(scope: PluginExternalAgentScope, selectionId: string): Promise<PluginExternalAgentHistory>;
}
