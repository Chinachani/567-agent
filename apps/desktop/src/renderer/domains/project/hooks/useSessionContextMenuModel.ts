import { openSessionWindow } from "@shared/lib/open-session-window";
import type { SessionContextMenuSession } from "@shared/store/atoms";
import {
	automationCreateRequestAtom,
	conversationBucketCwd,
	conversationTagEditorAtom,
	conversationTagsAtom,
	defaultConversationCwdAtom,
	pinnedSessionPathsAtom,
	renamingSessionPathAtom,
	runningSessionPathsAtom,
	sessionDisplayLabel,
	setSessionPinnedAtom,
} from "@shared/store/atoms";
import { useNavigate } from "@tanstack/react-router";
import type { SessionContextMenuViewProps } from "@vetta-org/theme-ui/project";
import type { ContextMenuNode } from "@vetta-org/theme-ui/shared";
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { conversationTagIds } from "../../../../shared/conversation-tags";

const isMac = navigator.platform.toUpperCase().includes("MAC");

export function useSessionContextMenuModel(
	session: SessionContextMenuSession,
	allowMutations: boolean,
	canTag: boolean,
	onClose: () => void,
	onDelete: (session: SessionContextMenuSession) => void,
): Omit<SessionContextMenuViewProps, "x" | "y"> {
	const { t } = useTranslation(["project", "chat"]);
	const setRenamingSessionPath = useSetAtom(renamingSessionPathAtom);
	const pinnedSessionPaths = useAtomValue(pinnedSessionPathsAtom);
	const running = useAtomValue(runningSessionPathsAtom).has(session.path);
	const setSessionPinned = useSetAtom(setSessionPinnedAtom);
	const tags = useAtomValue(conversationTagsAtom);
	const openTagEditor = useSetAtom(conversationTagEditorAtom);
	const requestAutomation = useSetAtom(automationCreateRequestAtom);
	const defaultCwd = useAtomValue(defaultConversationCwdAtom);
	const navigate = useNavigate();
	const pinned = pinnedSessionPaths.has(session.path);

	const handleRename = useCallback(() => {
		setRenamingSessionPath(session.path);
		onClose();
	}, [onClose, session.path, setRenamingSessionPath]);

	const handleOpenInFolder = useCallback(() => {
		void window.agent567.shell.showInFolder(session.cwd);
		onClose();
	}, [onClose, session.cwd]);

	const handleDelete = useCallback(() => {
		onDelete(session);
	}, [onDelete, session]);
	const handleTogglePin = useCallback(() => {
		setSessionPinned({ path: session.path, pinned: !pinned });
		onClose();
	}, [onClose, pinned, session.path, setSessionPinned]);

	const automationItem = useMemo<ContextMenuNode | undefined>(() => {
		if (!allowMutations || session.access?.resume !== true || ("kind" in session && session.kind === "agent-team"))
			return undefined;
		return {
			kind: "item",
			id: "create-automation",
			label: t("contextMenu.createAutomation"),
			iconClassName: "icon-[solar--clock-circle-linear]",
			onSelect: () => {
				requestAutomation({
					name: sessionDisplayLabel(session),
					runMode: "same-session",
					projectCwd: conversationBucketCwd(session.cwd, defaultCwd),
					sessionPath: session.path,
				});
				void navigate({ to: "/automation" });
				onClose();
			},
		};
	}, [allowMutations, session, defaultCwd, requestAutomation, navigate, onClose, t]);
	const tagItems = useMemo<readonly ContextMenuNode[] | undefined>(() => {
		if (!canTag) return undefined;
		const assigned = new Set(conversationTagIds(tags, session.path));
		const items: ContextMenuNode[] = [
			{
				kind: "item",
				id: "tag-new",
				label: t("contextMenu.tags.new"),
				iconClassName: "icon-[solar--add-circle-linear]",
				onSelect: () => {
					openTagEditor({ mode: "create", sessionPath: session.path });
					onClose();
				},
			},
		];
		// 一个标签都没有时不画分割线与「管理标签…」——没东西可管。
		if (tags.tags.length > 0) {
			items.push({ kind: "separator", id: "tag-sep" });
			for (const tag of tags.tags) {
				const checked = assigned.has(tag.id);
				items.push({
					kind: "item",
					id: `tag-${tag.id}`,
					label: tag.name,
					dotColor: tag.color,
					checked,
					onSelect: () => {
						void window.agent567.conversationTags.assign({
							sessionPath: session.path,
							tagId: tag.id,
							assigned: !checked,
						});
						onClose();
					},
				});
			}
			items.push({ kind: "separator", id: "tag-manage-sep" });
			items.push({
				kind: "item",
				id: "tag-manage",
				label: t("contextMenu.tags.manage"),
				iconClassName: "icon-[solar--settings-linear]",
				onSelect: () => {
					openTagEditor({ mode: "manage" });
					onClose();
				},
			});
		}
		return [
			{
				kind: "submenu",
				id: "tags",
				label: t("contextMenu.tags.label"),
				iconClassName: "icon-[solar--tag-linear]",
				items,
			},
		];
	}, [canTag, onClose, openTagEditor, session.path, t, tags]);
	const extraItems = useMemo(() => {
		const items: ContextMenuNode[] = [...(tagItems ?? []), ...(automationItem ? [automationItem] : [])];
		if (!("kind" in session && session.kind === "agent-team") && session.access?.readHistory !== false) {
			items.unshift({
				kind: "item",
				id: "open-session-window",
				label: t("chat:workbenchLayout.popOut"),
				iconClassName: "icon-[solar--window-frame-linear]",
				onSelect: () => {
					onClose();
					void openSessionWindow(conversationBucketCwd(session.cwd, defaultCwd), session.path);
				},
			});
		}
		return items;
	}, [tagItems, automationItem, session, defaultCwd, t, onClose]);

	return {
		canDelete: allowMutations && session.access?.delete !== false && !running,
		canRename: allowMutations && session.access?.rename !== false,
		extraItems,
		labels: {
			pin: pinned ? t("contextMenu.unpin") : t("contextMenu.pin"),
			rename: t("contextMenu.rename"),
			openInFolder: isMac ? t("contextMenu.openInFinder") : t("contextMenu.openInExplorer"),
			delete: t("contextMenu.delete"),
		},
		onClose,
		onDelete: handleDelete,
		onOpenInFolder: handleOpenInFolder,
		onRename: handleRename,
		onTogglePin: handleTogglePin,
	};
}
