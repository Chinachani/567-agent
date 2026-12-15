import type { SessionContextMenuSession } from "@shared/store/atoms";
import {
	confirmDialogAtom,
	isTagConversationFilter,
	projectContextMenuAtom,
	runningSessionPathsAtom,
	sessionContextMenuAtom,
	sessionDisplayLabel,
} from "@shared/store/atoms";
import { showToast } from "@shared/store/toast-atoms";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useTranslation } from "react-i18next";
import type { ProjectsPanelModel } from "../components/sidebar/projects/panel/types";

export function useProjectsPanelMenusModel(model: ProjectsPanelModel) {
	const [contextMenu, setContextMenu] = useAtom(sessionContextMenuAtom);
	const [projectMenu, setProjectMenu] = useAtom(projectContextMenuAtom);
	const runningSessionPaths = useAtomValue(runningSessionPathsAtom);
	const store = useStore();
	const setConfirm = useSetAtom(confirmDialogAtom);
	const { t } = useTranslation("project");

	// projectSessions 只包含普通项目。默认区和 Claw 共用 defaultSessions，标签页不提供全量清空。
	const defaultScope =
		projectMenu?.project.isDefault && !isTagConversationFilter(model.defaultConversationFilter)
			? model.defaultConversationFilter
			: undefined;
	const showClear = defaultScope && !model.defaultSessionsLoading && model.defaultSessions.length > 0;
	const runningInScope = Boolean(
		defaultScope && model.defaultSessions.some((session) => runningSessionPaths.has(session.path)),
	);

	return {
		contextMenu,
		projectMenu,
		clearConversationDisabled: defaultScope === "conversation" && runningInScope,
		clearClawDisabled: defaultScope === "claw" && runningInScope,
		defaultScope,
		actions: {
			closeSessionMenu: () => setContextMenu(null),
			closeProjectMenu: () => setProjectMenu(null),
			deleteSession: (session: SessionContextMenuSession) => {
				setContextMenu(null);
				if (session.access?.delete === false || contextMenu?.allowMutations === false) return;
				const name = isAgentTeamSession(session) ? session.sessionTitle : sessionDisplayLabel(session);
				setConfirm({
					title: t("sidebar.dialogs.deleteSessionTitle"),
					message: t("sidebar.dialogs.deleteSessionMessage", { name }),
					confirmLabel: t("sidebar.dialogs.deleteConfirm"),
					variant: "danger",
					onConfirm: async () => {
						if (store.get(runningSessionPathsAtom).has(session.path)) {
							showToast({ variant: "error", message: t("contextMenu.clearConversationDisabled") });
							return;
						}
						try {
							await model.actions.deleteSession(session);
							await window.agent567.conversationTags.forgetConversations([session.path]);
						} catch {
							showToast({ variant: "error", message: t("manageSessions.operationFailed") });
						}
					},
				});
			},
			archiveProject: (cwd: string) => {
				setProjectMenu(null);
				model.actions.archiveProject(cwd);
			},
			removeProject: (cwd: string) => {
				setProjectMenu(null);
				model.actions.removeProject(cwd);
			},
			deleteProject: (cwd: string) => {
				setProjectMenu(null);
				model.actions.deleteProject(cwd);
			},
			clearConversation:
				showClear && defaultScope === "conversation"
					? (cwd: string) => {
							setProjectMenu(null);
							model.actions.clearConversation(cwd);
						}
					: undefined,
			clearClaw:
				showClear && defaultScope === "claw"
					? (cwd: string) => {
							setProjectMenu(null);
							model.actions.clearClaw(cwd);
						}
					: undefined,
			openClawSettings: () => {
				setProjectMenu(null);
				model.actions.openClawSettings();
			},
		},
	};
}

function isAgentTeamSession(
	session: SessionContextMenuSession,
): session is Extract<SessionContextMenuSession, { readonly kind: "agent-team" }> {
	return "kind" in session && session.kind === "agent-team";
}
