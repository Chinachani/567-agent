import { randomUUID } from "node:crypto";
import type { CapabilityAccessHandle, CapabilityAccessSessionFactory } from "@vetta-org/capability-sdk";
import { CAPABILITY_ERROR_CODES, CapabilityError, FOUNDATION_STORAGE_CAPABILITIES } from "@vetta-org/capability-sdk";
import type { PluginAccessChange } from "../../../plugins/plugin-access-changes.js";
import { type PluginAgentSettingsMethods, pluginAgentSettingsMethods } from "./domain/agent-settings.js";
import { type PluginAiMethods, pluginAiMethods } from "./domain/ai.js";
import { type PluginBatchTaskMethods, pluginBatchTaskMethods } from "./domain/batch-task.js";
import { type PluginDownloadMethods, pluginDownloadMethods } from "./domain/download.js";
import { type PluginGeneralSettingsMethods, pluginGeneralSettingsMethods } from "./domain/general-settings.js";
import { type PluginImMethods, pluginImMethods } from "./domain/im.js";
import { type PluginKnowledgeMethods, pluginKnowledgeMethods } from "./domain/knowledge.js";
import { type PluginMcpMethods, pluginMcpMethods } from "./domain/mcp.js";
import { type PluginMediaMethods, pluginMediaMethods } from "./domain/media.js";
import { type PluginModelMethods, pluginModelMethods } from "./domain/model.js";
import { type PluginOcrMethods, pluginOcrMethods } from "./domain/ocr.js";
import { type PluginProjectMethods, pluginProjectMethods } from "./domain/project.js";
import { type PluginSchedulerMethods, pluginSchedulerMethods } from "./domain/scheduler.js";
import { type PluginSessionMethods, pluginSessionMethods } from "./domain/session.js";
import { type PluginShortcutMethods, pluginShortcutMethods } from "./domain/shortcut.js";
import { type PluginSkillMethods, pluginSkillMethods } from "./domain/skill.js";
import { type PluginUpdaterMethods, pluginUpdaterMethods } from "./domain/updater.js";
import { type PluginWebhookMethods, pluginWebhookMethods } from "./domain/webhook.js";
import { type PluginArtifactMethods, pluginArtifactMethods } from "./foundation/artifacts.js";
import { type PluginBrowserMethods, pluginBrowserMethods } from "./foundation/browser.js";
import { type PluginFilesystemMethods, pluginFilesystemMethods } from "./foundation/filesystem.js";
import { type PluginGatewayMethods, pluginGatewayMethods } from "./foundation/gateway.js";
import { type PluginJobMethods, pluginJobMethods } from "./foundation/jobs.js";
import { type PluginNetworkMethods, pluginNetworkMethods } from "./foundation/network.js";
import { type PluginStorageMethods, pluginStorageMethods } from "./foundation/storage.js";
import { buildPluginCapabilityGrants } from "./grants.js";
import {
	type BrowserSessionPermission,
	PLUGIN_CAPABILITY_PERMISSIONS,
	PLUGIN_ID_PATTERN,
	type PluginCapabilityAdapterOptions,
	type PluginCapabilityRequirement,
	type PluginCapabilitySession,
	type PluginCapabilitySessionAccess,
} from "./types.js";

const CLEANUP_MS = 5_000;
const FILE_GRANTS = new Set([
	FOUNDATION_STORAGE_CAPABILITIES.LIST.id,
	FOUNDATION_STORAGE_CAPABILITIES.READ_FILE.id,
	FOUNDATION_STORAGE_CAPABILITIES.READ_SNAPSHOT.id,
	FOUNDATION_STORAGE_CAPABILITIES.COMMIT.id,
]);

export interface PluginCapabilityAdapter
	extends PluginArtifactMethods,
		PluginBrowserMethods,
		PluginFilesystemMethods,
		PluginJobMethods,
		PluginNetworkMethods,
		PluginGatewayMethods,
		PluginStorageMethods,
		PluginAiMethods,
		PluginAgentSettingsMethods,
		PluginGeneralSettingsMethods,
		PluginImMethods,
		PluginMediaMethods,
		PluginOcrMethods,
		PluginModelMethods,
		PluginMcpMethods,
		PluginProjectMethods,
		PluginSessionMethods,
		PluginSkillMethods,
		PluginShortcutMethods,
		PluginDownloadMethods,
		PluginUpdaterMethods,
		PluginBatchTaskMethods,
		PluginSchedulerMethods,
		PluginWebhookMethods,
		PluginKnowledgeMethods {}

/** Internal Plugin-system adapter. Plugin authors consume host-exposed capability APIs instead. */
export class PluginCapabilityAdapter implements PluginCapabilitySessionAccess {
	private readonly sessionIdsByPlugin = new Map<string, Set<string>>();
	private readonly sessions = new Map<string, PluginCapabilitySession>();

	constructor(
		private readonly access: CapabilityAccessSessionFactory,
		private readonly options: PluginCapabilityAdapterOptions,
	) {}

	openSession(pluginId: string, ownerId = "direct"): string {
		if (!PLUGIN_ID_PATTERN.test(pluginId)) throw new Error(`Invalid plugin id: ${pluginId}`);
		if (!ownerId.trim()) throw new Error("Plugin capability session owner id is required");
		const resolved = this.options.resolvePermissions(pluginId);
		if (!resolved)
			throw new CapabilityError(CAPABILITY_ERROR_CODES.ACCESS_DENIED, "Plugin is disabled or not installed");
		// 同一 renderer 文档内的新旧 activation 需要重叠到事务式发布完成；新文档则没有
		// 机会替旧文档执行 cleanup，打开首个 session 时直接回收其遗留授权。
		for (const existingSessionId of this.sessionIdsByPlugin.get(pluginId) ?? []) {
			const existing = this.sessions.get(existingSessionId);
			if (existing && (existing.cleanup || existing.ownerId !== ownerId)) this.closeSession(existingSessionId);
		}
		const permissions = new Set(resolved);
		const official = this.options.isOfficialPlugin(pluginId);
		const sessionId = randomUUID();
		const grants = buildPluginCapabilityGrants(pluginId, permissions, official);
		const access = this.access.createSession({
			subject: {
				id: `system-adapter:plugin:${pluginId}`,
				sessionId,
			},
			grants,
		});
		this.sessions.set(sessionId, { access, permissions, official, ownerId, pluginId, browserSessions: new Map() });
		const pluginSessionIds = this.sessionIdsByPlugin.get(pluginId) ?? new Set<string>();
		pluginSessionIds.add(sessionId);
		this.sessionIdsByPlugin.set(pluginId, pluginSessionIds);
		return sessionId;
	}

	/** Narrow only sessions already open at the transition. Repeated stop notifications
	 * and subsequent permission edits can shrink this set but never restart its clock. */
	updateAccess(change: PluginAccessChange): void {
		const deadline = performance.now() + CLEANUP_MS;
		const expiresAt = Date.now() + CLEANUP_MS;
		for (const id of [...(this.sessionIdsByPlugin.get(change.pluginId) ?? [])]) {
			const session = this.sessions.get(id);
			if (!session) continue;
			if (change.kind === "installed" || (session.cleanup && change.kind === "replaced")) {
				this.closeSession(id);
				continue;
			}
			const stopping = change.kind === "stopped" || Boolean(session.cleanup);
			const retained = new Set(
				change.permissions.filter(
					(permission) =>
						session.permissions.has(permission) &&
						(!stopping ||
							permission === PLUGIN_CAPABILITY_PERMISSIONS.STORAGE_READ ||
							permission === PLUGIN_CAPABILITY_PERMISSIONS.STORAGE_WRITE),
				),
			);
			if (stopping && !retained.size) {
				this.closeSession(id);
				continue;
			}
			if ((!stopping || session.cleanup) && retained.size === session.permissions.size) continue;
			const official = !stopping && session.official;
			const grants = buildPluginCapabilityGrants(session.pluginId, retained, official);
			// Retire the old handle, including requests that were already waiting for storage.
			// A retained client reference must never carry filesystem or official grants into cleanup.
			const access = this.access.createSession({
				subject: session.access.subject,
				grants: stopping ? grants.filter((grant) => FILE_GRANTS.has(grant.capabilityId)) : grants,
				...(stopping ? { expiresAt: session.cleanup?.expiresAt ?? expiresAt } : {}),
			});
			const cleanup =
				session.cleanup ??
				(stopping
					? {
							deadline,
							expiresAt,
							timer: setTimeout(() => this.closeSession(id), Math.ceil(deadline - performance.now())),
						}
					: undefined);
			cleanup?.timer.unref();
			const released: string[] = [];
			for (const [browserId, permission] of session.browserSessions) {
				if (retained.has(PLUGIN_CAPABILITY_PERMISSIONS.BROWSER_READ) && retained.has(permission)) continue;
				session.browserSessions.delete(browserId);
				released.push(browserId);
			}
			this.sessions.set(id, {
				...session,
				permissions: retained,
				official,
				access,
				cleanup,
			});
			session.access.revoke();
			if (released.length) this.options.onBrowserSessionsReleased?.(session.pluginId, released);
		}
	}

	closeSession(sessionId: string): void {
		const session = this.sessions.get(sessionId);
		if (!session) return;
		const browserSessionIds = [...session.browserSessions.keys()];
		session.browserSessions.clear();
		if (session.cleanup) clearTimeout(session.cleanup.timer);
		this.sessions.delete(sessionId);
		const pluginSessionIds = this.sessionIdsByPlugin.get(session.pluginId);
		pluginSessionIds?.delete(sessionId);
		session.access.revoke();
		if (pluginSessionIds?.size === 0) {
			this.sessionIdsByPlugin.delete(session.pluginId);
			this.options.onSessionClosed?.(session.pluginId);
		}
		if (browserSessionIds.length > 0) {
			this.options.onBrowserSessionsReleased?.(session.pluginId, browserSessionIds);
		}
	}

	dispose(): void {
		for (const sessionId of [...this.sessions.keys()]) this.closeSession(sessionId);
	}

	assertOfficialSession(sessionId: string): void {
		this.session(sessionId, { official: true });
	}

	pluginIdForSession(sessionId: string, requirement: PluginCapabilityRequirement = {}): string {
		return this.session(sessionId, requirement).pluginId;
	}

	client(sessionId: string, requirement: PluginCapabilityRequirement): CapabilityAccessHandle["client"] {
		return this.session(sessionId, requirement).access.client;
	}

	browserAllowedHosts(pluginId: string): readonly string[] {
		return this.options.resolveBrowserAllowedHosts?.(pluginId) ?? [];
	}

	claimBrowserSession(
		owner: PluginCapabilitySession,
		browserSessionId: string,
		permission: BrowserSessionPermission,
	): void {
		const sessionId = owner.access.subject.sessionId;
		const candidates = this.sessionIdsByPlugin.get(owner.pluginId) ?? [];
		try {
			// Only the original access handle may publish the result of an asynchronous create.
			if (this.session(sessionId, { permission }) !== owner)
				throw new CapabilityError(CAPABILITY_ERROR_CODES.SESSION_REVOKED, "Browser creation grant changed");
			if (permission !== PLUGIN_CAPABILITY_PERMISSIONS.BROWSER_READ)
				this.session(sessionId, { permission: PLUGIN_CAPABILITY_PERMISSIONS.BROWSER_READ });
		} catch (error) {
			// A persistent profile may already have been reclaimed by a replacement activation.
			if (![...candidates].some((id) => this.sessions.get(id)?.browserSessions.has(browserSessionId)))
				this.options.onBrowserSessionsReleased?.(owner.pluginId, [browserSessionId]);
			throw error;
		}
		for (const id of candidates) this.sessions.get(id)?.browserSessions.delete(browserSessionId);
		owner.browserSessions.set(browserSessionId, permission);
	}

	assertBrowserSessionOwned(sessionId: string, browserSessionId: string): PluginCapabilitySession {
		const session = this.session(sessionId, { permission: PLUGIN_CAPABILITY_PERMISSIONS.BROWSER_READ });
		const permission = session.browserSessions.get(browserSessionId);
		if (!permission) {
			throw new CapabilityError(
				CAPABILITY_ERROR_CODES.ACCESS_DENIED,
				"Browser session is not owned by this activation",
			);
		}
		if (permission !== PLUGIN_CAPABILITY_PERMISSIONS.BROWSER_READ) this.session(sessionId, { permission });
		return session;
	}

	releaseBrowserSession(sessionId: string, browserSessionId: string): void {
		this.session(sessionId, {}).browserSessions.delete(browserSessionId);
	}

	session(sessionId: string, requirement: PluginCapabilityRequirement): PluginCapabilitySession {
		const session = this.sessions.get(sessionId);
		if (!session || session.access.isRevoked()) {
			throw new CapabilityError(CAPABILITY_ERROR_CODES.SESSION_REVOKED, "Plugin capability session is not active");
		}
		if (session.cleanup) {
			if (performance.now() >= session.cleanup.deadline || Date.now() >= session.cleanup.expiresAt) {
				this.closeSession(sessionId);
				throw new CapabilityError(CAPABILITY_ERROR_CODES.SESSION_REVOKED, "Plugin cleanup expired");
			}
			if (
				!requirement.storageFile ||
				requirement.official ||
				!requirement.permission ||
				!session.permissions.has(requirement.permission)
			) {
				throw new CapabilityError(
					CAPABILITY_ERROR_CODES.ACCESS_DENIED,
					"Only previously granted plugin file storage is available during cleanup",
				);
			}
			return session;
		}
		if (requirement.official && (!session.official || !this.options.isOfficialPlugin(session.pluginId))) {
			throw new CapabilityError(CAPABILITY_ERROR_CODES.ACCESS_DENIED, "Plugin official capability access denied");
		}
		if (
			requirement.permission !== undefined &&
			(!session.permissions.has(requirement.permission) ||
				!this.options.resolvePermissions(session.pluginId)?.includes(requirement.permission))
		) {
			throw new CapabilityError(
				CAPABILITY_ERROR_CODES.ACCESS_DENIED,
				`Plugin capability permission denied: ${requirement.permission}`,
			);
		}
		return session;
	}
}

Object.assign(
	PluginCapabilityAdapter.prototype,
	pluginArtifactMethods,
	pluginBrowserMethods,
	pluginFilesystemMethods,
	pluginJobMethods,
	pluginNetworkMethods,
	pluginGatewayMethods,
	pluginStorageMethods,
	pluginAiMethods,
	pluginAgentSettingsMethods,
	pluginGeneralSettingsMethods,
	pluginImMethods,
	pluginMediaMethods,
	pluginOcrMethods,
	pluginModelMethods,
	pluginMcpMethods,
	pluginProjectMethods,
	pluginSessionMethods,
	pluginSkillMethods,
	pluginShortcutMethods,
	pluginDownloadMethods,
	pluginUpdaterMethods,
	pluginBatchTaskMethods,
	pluginSchedulerMethods,
	pluginWebhookMethods,
	pluginKnowledgeMethods,
);
