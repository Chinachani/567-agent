import { i18n } from "@shared/i18n";
import { ipcErrorMessage } from "@shared/lib/ipc-error";
import type { ChatConversationItem } from "@shared/store/atoms";
import { authUserAtom } from "@shared/store/auth-atoms";
import { useAtomValue } from "jotai";
import { type RefObject, useEffect, useRef } from "react";
import { buildChatHtmlDocument } from "../services/chat-html-export";

function nextPaint(): Promise<void> {
	return new Promise((resolve) => {
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
	});
}

function safeFileName(value: string): string {
	const normalized = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
	return `${normalized}.html`;
}

export interface ChatExportHostModel {
	rootRef: RefObject<HTMLDivElement | null>;
}

export function useChatExportHostModel({
	title,
	onFinished,
}: {
	messages: readonly ChatConversationItem[];
	title: string;
	onFinished: () => void;
}): ChatExportHostModel {
	const rootRef = useRef<HTMLDivElement>(null);
	const authUser = useAtomValue(authUserAtom);

	useEffect(() => {
		let cancelled = false;
		void (async () => {
			try {
				await document.fonts.ready;
				await nextPaint();
				const root = rootRef.current;
				if (!root || cancelled) return;
				const exportTitle = title.trim() || i18n.t("chat:chatExport.defaultSessionName");
				const html = await buildChatHtmlDocument(root, exportTitle, authUser?.nickname);
				if (cancelled) return;
				await window.agent567.dialog.saveHtml(safeFileName(exportTitle), html);
			} catch (error) {
				const reason = ipcErrorMessage(error);
				console.error(
					"[ChatExport] export failed",
					error instanceof Error && error.message === reason ? error : reason,
				);
				if (!cancelled) {
					const failureTitle = i18n.t("project:exportDialog.failedTitle");
					alert(error instanceof Error && reason ? `${failureTitle}\n${reason}` : failureTitle);
				}
			} finally {
				if (!cancelled) onFinished();
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [onFinished, title, authUser?.nickname]);

	return { rootRef };
}
