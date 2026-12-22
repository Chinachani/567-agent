import type { MessageFeedNavigationOutlineItem } from "./navigationModel";

const QUESTIONS_PER_DAY = 12;
const MAX_RAIL_MARKERS = 12;
const RECENT_QUESTIONS = 3;

interface DateMarker {
	readonly kind: "date";
	readonly id: string;
	readonly day: number;
	readonly count: number;
	readonly previewItems: readonly MessageFeedNavigationOutlineItem[];
	readonly firstTimestamp: number;
	readonly lastTimestamp: number;
}

type RailMarker =
	| DateMarker
	| { readonly kind: "question"; readonly id: string; readonly item: MessageFeedNavigationOutlineItem };

export function buildMessageFeedNavigationMarkers(items: readonly MessageFeedNavigationOutlineItem[]) {
	const datesWithItems = new Map<number, MessageFeedNavigationOutlineItem[]>();
	for (const item of items) {
		if (item.day === undefined) continue;
		const dayItems = datesWithItems.get(item.day);
		if (dayItems) dayItems.push(item);
		else datesWithItems.set(item.day, [item]);
	}

	const recentIds = new Set(items.slice(-RECENT_QUESTIONS).map((item) => item.id));
	const dates = new Map<number, DateMarker>();
	const markers: RailMarker[] = [];
	for (const item of items) {
		const { day } = item;
		const dayItems = day === undefined ? undefined : datesWithItems.get(day);
		if (day === undefined || !dayItems || dayItems.length <= QUESTIONS_PER_DAY) {
			markers.push({ kind: "question", id: item.id, item });
		} else if (!dates.has(day)) {
			let firstTimestamp = dayItems[0].timestamp ?? day;
			let lastTimestamp = firstTimestamp;
			for (const { timestamp } of dayItems) {
				if (timestamp === undefined) continue;
				firstTimestamp = Math.min(firstTimestamp, timestamp);
				lastTimestamp = Math.max(lastTimestamp, timestamp);
			}
			const marker: DateMarker = {
				kind: "date",
				id: `date-${day}`,
				day,
				count: dayItems.length,
				previewItems: dayItems.slice(0, 5),
				firstTimestamp,
				lastTimestamp,
			};
			dates.set(day, marker);
			markers.push(marker);
		}
		if (dayItems && dayItems.length > QUESTIONS_PER_DAY && recentIds.has(item.id)) {
			markers.push({ kind: "question", id: item.id, item });
		}
	}
	return { dates, markers };
}

export function buildMessageFeedNavigationRows(
	items: readonly MessageFeedNavigationOutlineItem[],
	dates: ReadonlyMap<number, DateMarker>,
) {
	return items.map((item, index) => ({
		item,
		date: item.day !== undefined && items[index - 1]?.day !== item.day ? dates.get(item.day) : undefined,
	}));
}

function takeSpread<T>(items: readonly T[], count: number): readonly T[] {
	if (items.length <= count) return items;
	return Array.from({ length: count }, (_, index) => items[Math.floor(((index + 0.5) * items.length) / count)]);
}

export function selectMessageFeedNavigationMarkers(
	markers: readonly RailMarker[],
	retainedIds: readonly (string | undefined)[],
) {
	if (markers.length <= MAX_RAIL_MARKERS) return markers;

	const first = markers[0];
	const last = markers[markers.length - 1];
	const candidates = markers.slice(1, -1);
	const slots = MAX_RAIL_MARKERS - 2;
	const dates = takeSpread(
		candidates.filter((marker) => marker.kind === "date"),
		slots,
	);
	const questions = takeSpread(
		candidates.filter((marker) => marker.kind === "question"),
		slots - dates.length,
	);
	const ids = new Set([first.id, last.id]);
	for (const marker of candidates) {
		if (retainedIds.includes(marker.id)) ids.add(marker.id);
	}
	// Preserve direct access to recent requests even when their day is grouped.
	for (const marker of markers.filter((marker) => marker.kind === "question").slice(-RECENT_QUESTIONS)) {
		ids.add(marker.id);
	}
	for (const { id } of [...dates, ...questions]) {
		if (ids.size === MAX_RAIL_MARKERS) break;
		ids.add(id);
	}
	return markers.filter(({ id }) => ids.has(id));
}
