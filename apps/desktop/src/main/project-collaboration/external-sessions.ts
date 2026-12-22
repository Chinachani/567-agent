import type { DesktopAgentScope, DesktopAgentSession } from "../../shared/agent-bridge-ipc.js";
import type { ProjectCollaborationCandidate } from "../../shared/project-collaboration.js";
import type { DesktopAgentBridge } from "../agent-bridge/desktop-agent-bridge.js";
import { samePath } from "../conversations/session-paths.js";
import { mainT } from "../i18n/index.js";
import { splitLongMessages } from "./catalog.js";

type Bridge = Pick<DesktopAgentBridge, "sources" | "catalog" | "saved" | "history" | "status" | "runCollaboration">;
type DiscoverySources = Awaited<ReturnType<Bridge["sources"]>>;
interface Discovery {
	candidates: ProjectCollaborationCandidate[];
	errors: string[];
}

function discoverySourceKey(sources: DiscoverySources): string {
	return JSON.stringify({
		clients: sources.clients
			.map((client) => ({
				id: client.id,
				label: client.label,
				pluginId: client.pluginId,
				defaultCommand: client.defaultCommand,
				configuredExecutable: client.configuredExecutable,
				detectedExecutable: client.detectedExecutable,
				installation: client.installation,
			}))
			.sort((first, second) => first.id.localeCompare(second.id)),
		historyClients: [...(sources.historyClients ?? [])].sort((first, second) => first.id.localeCompare(second.id)),
		hosts: [...sources.hosts]
			.map((host) => ({ id: host.id, label: host.label }))
			.sort((first, second) => first.id.localeCompare(second.id)),
		projects: [...sources.projects]
			.map((project) => ({ path: project.path, name: project.name, hostId: project.hostId }))
			.sort((first, second) => first.path.localeCompare(second.path)),
	});
}

export function isExternalCollaborationSession(id: string): boolean {
	return id.startsWith("external:");
}

/** Discovery is shared across status refreshes; selections are reissued before execution. */
export class ExternalCollaborationSessions {
	private readonly cache = new Map<string, { sourceKey: string; until: number; value: Promise<Discovery> }>();
	constructor(readonly bridge: Bridge) {}

	async list(cwd: string, refresh = false): Promise<Discovery> {
		const sources = await this.bridge.sources();
		const sourceKey = discoverySourceKey(sources);
		const cached = this.cache.get(cwd);
		if (
			!refresh &&
			cached?.sourceKey === sourceKey &&
			(cached.until === Number.POSITIVE_INFINITY || cached.until > Date.now())
		)
			return cached.value;
		const value = this.discover(cwd, sources);
		const entry = { sourceKey, until: Number.POSITIVE_INFINITY, value };
		this.cache.set(cwd, entry);
		void value.then(
			(discovery) => {
				if (discovery.errors.length > 0) {
					if (this.cache.get(cwd) === entry) this.cache.delete(cwd);
					return;
				}
				entry.until = Date.now() + 30_000;
			},
			() => {
				if (this.cache.get(cwd) === entry) this.cache.delete(cwd);
			},
		);
		if (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value ?? "");
		return value;
	}

	private async discover(cwd: string, sources: DiscoverySources): Promise<Discovery> {
		const project = sources.projects.find((entry) => samePath(entry.path, cwd));
		if (project?.hostId !== undefined && project.hostId !== null)
			throw new Error(mainT("agentBridge.projectHostMismatch"));
		// ProjectCollaborationService already validated the directory against the registered
		// project list. Keep discovery usable while the bridge source snapshot catches up.
		const projectPath = project?.path ?? cwd;
		const candidates = new Map<string, ProjectCollaborationCandidate>();
		const errors: string[] = [];
		const clients = [
			...sources.clients.map((client) => ({ ...client, archive: false })),
			...(sources.historyClients ?? []).map((client) => ({ ...client, archive: true })),
		];
		const collect = (scope: DesktopAgentScope, clientName: string, sessions: readonly DesktopAgentSession[]) => {
			for (const session of sessions) {
				if (!session.targetId) continue;
				const sessionId = `external:${session.targetId}`;
				const sendable = !session.readOnly && !session.historyOnly && session.sendable !== false;
				candidates.set(sessionId, {
					sessionId,
					path: sessionId,
					title: session.title || session.displayId,
					preview: "",
					modifiedAt: session.updatedAt ?? 0,
					model: session.model ?? null,
					state: sendable ? "idle" : "unavailable",
					canCoordinate: false,
					allowedAccess: sendable ? (scope.client === "codex" ? ["read", "write"] : ["write"]) : [],
					external: { scope, session, clientName },
				});
			}
		};
		const read = async (client: (typeof clients)[number]) => {
			const scope: DesktopAgentScope = { project: projectPath, hostId: null, client: client.id };
			let failed = false;
			if (!client.archive) {
				try {
					let cursor: string | undefined;
					let pages = 0;
					do {
						const page = await this.bridge.catalog(scope, cursor);
						collect(scope, client.label, page.sessions);
						cursor = page.nextCursor;
						pages++;
					} while (cursor && pages < 20);
					if (cursor) failed = true;
				} catch {
					failed = true;
				}
			}
			try {
				collect(scope, client.label, await this.bridge.saved(scope));
			} catch {
				failed = true;
			}
			if (failed) errors.push(client.label);
		};
		let cursor = 0;
		const worker = async () => {
			while (cursor < clients.length) await read(clients[cursor++]);
		};
		await Promise.all(Array.from({ length: Math.min(3, clients.length) }, worker));
		return { candidates: [...candidates.values()].sort((a, b) => b.modifiedAt - a.modifiedAt), errors };
	}

	async resolve(cwd: string, id: string, refresh = false): Promise<ProjectCollaborationCandidate> {
		const sources = await this.bridge.sources();
		const discovery = await this.list(cwd, refresh);
		const candidate = discovery.candidates.find((entry) => entry.sessionId === id);
		if (!candidate?.external) throw new Error(mainT("projectCollaborationExternalMissing"));
		const enabled = sources.clients.some((client) => client.id === candidate.external?.scope.client);
		if (!enabled || candidate.state === "unavailable") throw new Error(mainT("agentBridge.archiveReadOnly"));
		return candidate;
	}

	async history(cwd: string, id: string, cursor: number, limit: number) {
		const candidate = await this.resolve(cwd, id, true);
		const external = candidate.external!;
		const history = await this.bridge.history(external.scope, external.session.selectionId);
		const entries = splitLongMessages(
			history.messages
				.filter((message) => message.role === "user" || message.role === "assistant")
				.map((message, index) => ({
					id: String(index),
					role: message.role as "user" | "assistant",
					text: message.text ?? "",
					timestamp: message.at ?? 0,
				})),
		);
		if (
			!Number.isSafeInteger(cursor) ||
			cursor < 0 ||
			cursor > entries.length ||
			!Number.isSafeInteger(limit) ||
			limit < 1 ||
			limit > 100
		)
			throw new Error("Invalid history page");
		let next = cursor;
		let size = 0;
		while (next < entries.length && next - cursor < limit) {
			const length = entries[next].text.length;
			if (next > cursor && size + length > 32_000) break;
			size += length;
			next++;
		}
		return { entries: entries.slice(cursor, next), nextCursor: next < entries.length ? next : null };
	}
}
