import { readPreference, removePreference, writePreference } from "@shared/lib/local-preferences";
import {
	activityPanelOpenAtom,
	focusInputRequestAtom,
	type WorkbenchView,
	workbenchViewAtom,
} from "@shared/store/atoms";
import { useAtom, useStore } from "jotai";
import { createContext, useContext, useLayoutEffect, useMemo } from "react";

interface WorkbenchLayout {
	view: WorkbenchView;
	select: (view: WorkbenchView) => void;
}

const LayoutContext = createContext<WorkbenchLayout | null>(null);
export const WorkbenchLayoutProvider = LayoutContext.Provider;
export const useWorkbenchLayout = () => useContext(LayoutContext);

/** Only conversation hosts own a layout. Project and viewer panels retain their normal dock. */
export function useConversationWorkbench(sessionPath: string | null): WorkbenchLayout {
	const store = useStore();
	const [view, select] = useAtom(workbenchViewAtom);
	const key = sessionPath ? `agent567-workbench:${sessionPath}` : null;
	useLayoutEffect(() => {
		const saved = key ? readPreference(key) : null;
		if (saved === "chat" || saved === "panel") {
			store.set(activityPanelOpenAtom, true);
			select(saved);
		} else {
			select("split");
		}
		return () => select("split");
	}, [key, select, store]);

	useLayoutEffect(() => {
		// During a scope change the committed render still describes the previous session.
		if (!key || view !== store.get(workbenchViewAtom)) return;
		if (view === "split") removePreference(key);
		else writePreference(key, view === "chat" ? "chat" : "panel");
	}, [key, view, store]);
	return useMemo(
		() => ({
			view,
			select(next: WorkbenchView) {
				select(next);
				if (next === "floating" || next === "chat") store.set(focusInputRequestAtom, (count) => count + 1);
			},
		}),
		[view, select, store],
	);
}

/** Move the existing feed and composer together, preserving drafts, queue and scroll ownership. */
export function conversationColumnClass(view: WorkbenchView): string {
	switch (view) {
		case "panel":
			return "hidden";
		case "chat":
			return "absolute inset-x-0 bottom-0 top-10 z-20 flex flex-col overflow-hidden bg-background";
		case "floating":
			return "absolute bottom-2 right-2 z-20 flex h-[min(75%,40rem)] w-[min(32rem,calc(100%-1rem))] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-md";
		case "split":
			return "flex flex-1 flex-col";
	}
}
