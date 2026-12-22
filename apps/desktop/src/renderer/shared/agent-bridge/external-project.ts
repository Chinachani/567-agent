import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { atom, useAtomValue, useStore } from "jotai";
import { selectAtom } from "jotai/utils";
import { useCallback, useEffect, useMemo } from "react";
import type { DesktopAgentScope, DesktopAgentSession } from "@/shared/agent-bridge-ipc";

export interface ExternalSession {
	readonly scope: DesktopAgentScope;
	readonly clientName: string;
	readonly session: DesktopAgentSession;
	readonly targetId: string;
}

interface NextPage {
	scope: DesktopAgentScope;
	clientName: string;
	cursor: string;
	loaded: number;
}

interface ProjectCatalog {
	readonly sessions: readonly ExternalSession[];
	readonly next: readonly NextPage[];
	readonly pages: ReadonlyMap<DesktopAgentScope["client"], number>;
	readonly fetchedAt: number;
	readonly loading: boolean;
	readonly failed: boolean;
}

const empty: ProjectCatalog = { sessions: [], next: [], pages: new Map(), fetchedAt: 0, loading: false, failed: false };
const projects = atom(new Map<string, ProjectCatalog>());
type Store = ReturnType<typeof useStore>;

export function externalSessionPath(targetId: string) {
	return `external:${targetId}`;
}

export function externalSessionRoute(cwd: string, targetId: string) {
	return { to: "/external/$cwd/$targetId" as const, params: { cwd: encodeURIComponent(cwd), targetId } };
}

function update(store: Store, cwd: string, patch: Partial<ProjectCatalog>) {
	store.set(projects, (previous) => {
		const next = new Map(previous);
		next.set(cwd, { ...(previous.get(cwd) ?? empty), ...patch });
		return next;
	});
}

export function rememberExternalSession(store: Store, value: ExternalSession) {
	const cwd = value.scope.project;
	const current = store.get(projects).get(cwd) ?? empty;
	update(store, cwd, { sessions: [value, ...current.sessions.filter((item) => item.targetId !== value.targetId)] });
}

async function loadProject(store: Store, cwd: string, mode: "open" | "refresh" | "more") {
	const api = window.agent567?.agentBridge;
	const previous = store.get(projects).get(cwd) ?? empty;
	if (!api || previous.loading || (mode === "open" && previous.fetchedAt && Date.now() - previous.fetchedAt < 60_000))
		return;
	update(store, cwd, { loading: true, failed: false });
	try {
		const more = mode === "more";
		const rows = new Map<string, ExternalSession>();
		if (more) {
			for (const row of previous.sessions) rows.set(row.targetId, row);
		}
		const next: NextPage[] = [];
		const pages = new Map(more ? previous.pages : undefined);
		let failed = false;
		function collect(scope: DesktopAgentScope, clientName: string, sessions: readonly DesktopAgentSession[]) {
			for (const session of sessions) {
				if (session.targetId)
					rows.set(session.targetId, { scope, clientName, session, targetId: session.targetId });
			}
		}

		async function readClient(scope: DesktopAgentScope, clientName: string, page?: NextPage, archive = false) {
			const { client, hostId } = scope;
			const depth = previous.pages.get(client) ?? 0;
			let cursor = page?.cursor;
			let count = page?.loaded ?? 0;
			const limit = Math.max(depth, count + 1);
			let partial = false;
			if (!archive) {
				// Refresh previously loaded pages using new cursors. Never reuse a cursor across refreshes.
				try {
					do {
						const result = await api.catalog(scope, cursor);
						collect(scope, clientName, result.sessions);
						count++;
						cursor = result.nextCursor;
					} while (cursor && count < limit);
				} catch {
					partial = true;
				}
				if (cursor) next.push({ scope, clientName, cursor, loaded: count });
				// Keep the old depth on failure, but resume at the actual cursor position.
				pages.set(client, partial ? Math.max(count, depth) : count);
			}
			if (hostId === null && !more) {
				try {
					collect(scope, clientName, await api.saved(scope));
				} catch {
					partial = true;
				}
			}
			if (partial) {
				failed = true;
				for (const row of previous.sessions) {
					if (row.scope.client !== client || row.scope.hostId !== hostId || rows.has(row.targetId)) continue;
					if (Boolean(row.session.historyOnly) === archive) rows.set(row.targetId, row);
				}
			}
		}

		const requests: Array<() => Promise<void>> = [];
		if (more) {
			for (const page of previous.next) {
				requests.push(() => readClient(page.scope, page.clientName, page));
			}
		} else {
			const sources = await api.sources();
			const project = sources.projects.find((source) => source.path === cwd);
			if (project) {
				const { hostId } = project;
				for (const client of sources.clients) {
					const { id, label, defaultCommand, detectedExecutable, configuredExecutable } = client;
					if (hostId === null && id === "codex" && defaultCommand && !detectedExecutable && !configuredExecutable)
						continue;
					requests.push(() => readClient({ project: cwd, hostId, client: id }, label));
				}
				if (hostId === null) {
					for (const { id, label } of sources.historyClients ?? []) {
						requests.push(() => readClient({ project: cwd, hostId, client: id }, label, undefined, true));
					}
				}
			}
		}
		// Each lookup may launch a client process or open an SSH channel.
		async function worker() {
			let request = requests.shift();
			while (request) {
				await request();
				request = requests.shift();
			}
		}
		await Promise.all(Array.from({ length: Math.min(3, requests.length) }, worker));
		const current = store.get(projects).get(cwd) ?? empty;
		// A branch created while a directory request was pending must remain addressable.
		if (current.sessions !== previous.sessions) {
			const original = new Set(previous.sessions);
			for (const item of current.sessions) {
				if (!original.has(item)) rows.set(item.targetId, item);
			}
		}
		update(store, cwd, { sessions: [...rows.values()], next, pages, fetchedAt: Date.now(), failed, loading: false });
	} catch {
		update(store, cwd, { loading: false, failed: true });
	}
}

export function useExternalProject(cwd: string, enabled: boolean) {
	const store = useStore();
	const selected = useMemo(() => selectAtom(projects, (map) => map.get(cwd) ?? empty), [cwd]);
	const state = useAtomValue(selected);
	useEffect(() => {
		if (!enabled || !cwd || !window.agent567?.agentBridge) return;
		let current = true;
		void waitForCommittedPaint().then(() => {
			if (current) void loadProject(store, cwd, "open");
		});
		return () => {
			current = false;
		};
	}, [cwd, enabled, store]);
	const refresh = useCallback(() => loadProject(store, cwd, "refresh"), [store, cwd]);
	const more = useCallback(() => loadProject(store, cwd, "more"), [store, cwd]);
	return { ...state, refresh, more };
}
