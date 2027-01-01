import {
	type BatchProject,
	conversationBucketCwd,
	conversationFilterTagId,
	conversationTagsAtom,
	defaultConversationFilterAtom,
	type Project,
	type SessionInfo,
	sidebarFilterAtom,
} from "@shared/store/atoms";
import { useAtomValue, useStore } from "jotai";
import { useEffect, useRef } from "react";
import { conversationTagIds } from "@/shared/conversation-tags";

interface WorkspaceNavigation {
	project: string;
	session: string;
	sessionOwner: string;
	pendingSession: string;
	projects: readonly Project[];
	batchProjects: readonly BatchProject[];
	sessionsMap: ReadonlyMap<string, readonly SessionInfo[]>;
	defaultCwd: string;
	imCwd: string;
	expandProject: (cwd: string) => void;
	expandBatchProject: (id: string) => void;
}

function ownerOfSession(session: string, sessionsMap: WorkspaceNavigation["sessionsMap"]) {
	for (const [cwd, entries] of sessionsMap) {
		if (entries.some((entry) => entry.path === session)) return cwd;
	}
	return "";
}

/** Follow a committed navigation once. A later list refresh must respect manual filtering and collapse. */
export function useSidebarWorkspaceFollow(input: WorkspaceNavigation): void {
	const store = useStore();
	const tags = useAtomValue(conversationTagsAtom);
	const navigation = useRef<{ key: string; done: boolean; filter: string; source: string } | null>(null);
	const {
		project,
		session,
		sessionOwner,
		pendingSession,
		projects,
		batchProjects,
		sessionsMap,
		defaultCwd,
		imCwd,
		expandBatchProject,
		expandProject,
	} = input;
	useEffect(() => {
		if (!project && !session && !pendingSession) {
			navigation.current = null;
			return;
		}
		const key = project ? `project:${project}` : `session:${session || pendingSession}`;
		const filter = store.get(sidebarFilterAtom);
		const source = store.get(defaultConversationFilterAtom);
		if (navigation.current?.key !== key) navigation.current = { key, done: false, filter, source };
		const current = navigation.current;
		if (current.done || pendingSession) return;

		// A task can run inside an ordinary project. Its session path, not the task cwd, identifies the batch.
		const batch = batchProjects.find((item) =>
			project ? item.id === project : item.tasks.some((task) => task.sessionPath === session),
		);
		if (batch) {
			current.done = true;
			if (filter !== current.filter) return;
			if (filter === "normal") store.set(sidebarFilterAtom, "all");
			if (session) expandBatchProject(batch.id);
			return;
		}
		// A worktree runs outside its history owner. Viewers have no active runtime, so use the loaded bucket.
		const owner = conversationBucketCwd(project || sessionOwner, defaultCwd);
		const knownOwner =
			owner && (owner === defaultCwd || owner === imCwd || projects.some((item) => item.cwd === owner));
		const cwd = project || (knownOwner ? owner : ownerOfSession(session, sessionsMap));
		if (!cwd) return;
		if (cwd === imCwd || cwd === defaultCwd) {
			if (source !== current.source) return;
			const tag = conversationFilterTagId(source);
			if (cwd === defaultCwd && tag && session) {
				// New chats inherit the current tag asynchronously. Only reveal known history outside that tag.
				if (!tags.tags.some((entry) => entry.id === tag) || !sessionsMap.has(cwd)) return;
				if (
					sessionsMap.get(cwd)?.some((entry) => entry.path === session) &&
					!conversationTagIds(tags, session).includes(tag)
				) {
					store.set(defaultConversationFilterAtom, "conversation");
				}
			} else if (cwd === imCwd && source !== "claw") store.set(defaultConversationFilterAtom, "claw");
			else if (cwd === defaultCwd && source === "claw") store.set(defaultConversationFilterAtom, "conversation");
			current.done = true;
			return;
		}
		if (!projects.some((item) => item.cwd === cwd && item.type === "normal")) return;
		current.done = true;
		if (filter !== current.filter) return;
		if (filter === "batch") store.set(sidebarFilterAtom, "all");
		if (session) expandProject(cwd);
	}, [
		project,
		session,
		sessionOwner,
		pendingSession,
		projects,
		batchProjects,
		sessionsMap,
		defaultCwd,
		imCwd,
		expandBatchProject,
		expandProject,
		store,
		tags,
	]);
}
