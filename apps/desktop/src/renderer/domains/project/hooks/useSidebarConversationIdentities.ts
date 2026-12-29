import { sessionDisplayLabel } from "@shared/store/atoms";
import { useMemo } from "react";
import {
	type SidebarConversationIdentity,
	type SidebarConversationInfo,
	sidebarConversationIdentity,
} from "../services/sidebar-conversation-projection";

interface SessionIdentity extends SidebarConversationIdentity {
	displayLabel: string;
}

function titleKey(title: string): string {
	return title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** 用完整列表分配展示编号，置顶、筛选与展开不参与编号。编辑时仍使用 label。 */
export function useSidebarConversationIdentities(
	sessions: readonly SidebarConversationInfo[],
	untitledTeamLabel: string,
) {
	return useMemo(() => {
		const identities = new Map<SidebarConversationInfo, SessionIdentity>();
		const byTitle = new Map<string, SessionIdentity[]>();
		for (const session of sessions) {
			const identity = sidebarConversationIdentity(session, {
				conversationLabel: session.kind === "conversation" ? sessionDisplayLabel(session) : undefined,
				untitledTeamLabel,
			});
			const entry = { ...identity, displayLabel: identity.label };
			identities.set(session, entry);
			const key = titleKey(entry.label);
			const group = byTitle.get(key);
			if (group) group.push(entry);
			else byTitle.set(key, [entry]);
		}
		for (const [title, group] of byTitle) {
			if (group.length < 2) continue;
			group.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
			let number = 1;
			for (const entry of group) {
				while (byTitle.has(`${number} · ${title}`)) number++;
				entry.displayLabel = `${number} · ${entry.label}`;
				number++;
			}
		}
		return identities;
	}, [sessions, untitledTeamLabel]);
}
