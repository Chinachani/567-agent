import { type RefObject, useLayoutEffect, useState } from "react";

const MESSAGE_COLUMN = '[data-message-feed-layout-part="list"]';
const RAIL_LEFT_INSET = 12;
const RAIL_COLUMN_GAP = 8;

export function useMessageFeedRailVisibility(
	navigationRef: RefObject<HTMLElement | null>,
	triggerRef: RefObject<HTMLButtonElement | null>,
): boolean {
	const [visible, setVisible] = useState(false);
	useLayoutEffect(() => {
		const navigation = navigationRef.current;
		if (!navigation) return;
		const frame = navigation.closest<HTMLElement>("[data-message-feed-root]");
		if (!frame) {
			setVisible(true);
			return;
		}

		const viewport = frame.querySelector('[data-message-feed-layout-part="viewport"]') ?? frame;
		let column: HTMLElement | null = null;
		let columnHost: HTMLElement | null = null;
		const measure = () => {
			const bounds = navigation.getBoundingClientRect();
			// Reserve the inset used by the expanded layout even when the shared slot sits flush left.
			const railRight = Math.max(bounds.right, frame.getBoundingClientRect().left + RAIL_LEFT_INSET + bounds.width);
			const fits =
				column !== null && bounds.width > 0 && column.getBoundingClientRect().left >= railRight + RAIL_COLUMN_GAP;
			const trigger = triggerRef.current;
			const focused = navigation.ownerDocument.activeElement;
			if (!fits && focused !== trigger && navigation.contains(focused)) trigger?.focus({ preventScroll: true });
			setVisible(fits);
		};
		const resize = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : undefined;
		const syncColumn = () => {
			if (column && viewport.contains(column)) return;
			if (column) resize?.unobserve(column);
			if (columnHost && columnHost !== viewport) resize?.unobserve(columnHost);
			column = viewport.querySelector<HTMLElement>(MESSAGE_COLUMN);
			columnHost = column?.parentElement ?? null;
			if (column) resize?.observe(column);
			if (columnHost && columnHost !== viewport) resize?.observe(columnHost);
			measure();
		};
		// Virtuoso can insert or replace the column after the navigation has mounted.
		const mutations = new MutationObserver(syncColumn);
		mutations.observe(viewport, { childList: true, subtree: true });
		resize?.observe(frame);
		resize?.observe(navigation);
		if (viewport !== frame) resize?.observe(viewport);
		syncColumn();

		return () => {
			mutations.disconnect();
			resize?.disconnect();
		};
	}, [navigationRef, triggerRef]);
	return visible;
}
