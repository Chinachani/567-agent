import { Input } from "@shared/components/ui/input";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@shared/components/ui/tooltip";
import { MessageTimeline } from "@vetta-org/theme-ui/chat";
import { type MouseEvent, type RefObject, useEffect, useId, useMemo, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { MessageFeedNavigation, useMessageFeedNavigationContext } from "./MessageFeedNavigation";
import {
	buildMessageFeedNavigationMarkers,
	buildMessageFeedNavigationRows,
	selectMessageFeedNavigationMarkers,
} from "./navigationMarkers";
import {
	buildMessageFeedNavigationOutline,
	findActiveMessageFeedNavigationTurnIndex,
	type MessageFeedNavigationLabels,
	type MessageFeedNavigationTurn,
} from "./navigationModel";
import { useMessageFeedRailVisibility } from "./useMessageFeedRailVisibility";

export interface MessageFeedNavigationRecipeProps {
	readonly activeItemIndex: number;
	readonly labels: MessageFeedNavigationLabels;
	readonly onNavigate: (itemIndex: number) => void;
	readonly turns: readonly MessageFeedNavigationTurn[];
}

interface DateAnchor {
	readonly day: number;
	readonly revision: number;
	readonly showDate: boolean;
}

/**
 * Desktop's standard message-outline recipe. It is intentionally assembled from
 * public behavior and visual primitives, so another feed can replace or reorder
 * any region without adding switches to the primitives.
 */
export function MessageFeedNavigationRecipe(props: MessageFeedNavigationRecipeProps): JSX.Element {
	const [anchor, setAnchor] = useState<DateAnchor>();
	const panelRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const openerRef = useRef<HTMLButtonElement | null>(null);
	const rememberOpener = (event: MouseEvent<HTMLButtonElement>) => {
		openerRef.current = event.currentTarget;
	};
	const handleOpenChange = (open: boolean) => {
		if (open) return;
		setAnchor(undefined);
		const focused = document.activeElement;
		if (focused === document.body || panelRef.current?.contains(focused)) {
			const opener = openerRef.current;
			opener?.focus({ preventScroll: true });
			if (document.activeElement !== opener) triggerRef.current?.focus({ preventScroll: true });
		}
	};

	return (
		<MessageFeedNavigation.Root onOpenChange={handleOpenChange}>
			<MessageFeedNavigationRecipeContent
				{...props}
				anchor={anchor}
				panelRef={panelRef}
				triggerRef={triggerRef}
				onTrigger={rememberOpener}
				onDateClick={(event, day) => {
					rememberOpener(event);
					setAnchor((previous) => ({ day, revision: (previous?.revision ?? 0) + 1, showDate: true }));
				}}
				onOutlineNavigate={(index) => {
					setAnchor((previous) => (previous?.showDate ? { ...previous, showDate: false } : previous));
					props.onNavigate(index);
				}}
			/>
		</MessageFeedNavigation.Root>
	);
}

function MessageFeedNavigationRecipeContent({
	activeItemIndex,
	labels,
	onNavigate,
	turns,
	anchor,
	panelRef,
	triggerRef,
	onTrigger,
	onDateClick,
	onOutlineNavigate,
}: MessageFeedNavigationRecipeProps & {
	readonly anchor?: DateAnchor;
	readonly panelRef: RefObject<HTMLDivElement | null>;
	readonly triggerRef: RefObject<HTMLButtonElement | null>;
	readonly onTrigger: (event: MouseEvent<HTMLButtonElement>) => void;
	readonly onDateClick: (event: MouseEvent<HTMLButtonElement>, day: number) => void;
	readonly onOutlineNavigate: (index: number) => void;
}): JSX.Element {
	const { open, query, setOpen, setQuery } = useMessageFeedNavigationContext("MessageFeedNavigationRecipe");
	const panelId = useId();
	const navigationRef = useRef<HTMLElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const showRail = useMessageFeedRailVisibility(navigationRef, triggerRef);
	const [focusedMarkerId, setFocusedMarkerId] = useState<string>();
	const outline = useMemo(() => buildMessageFeedNavigationOutline(turns, ""), [turns]);
	const { dates, markers } = useMemo(() => buildMessageFeedNavigationMarkers(outline), [outline]);
	const rows = useMemo(() => {
		if (!open) return [];
		return buildMessageFeedNavigationRows(query ? buildMessageFeedNavigationOutline(turns, query) : outline, dates);
	}, [dates, open, outline, query, turns]);
	const activeTurnNumber = turns[findActiveMessageFeedNavigationTurnIndex(turns, activeItemIndex)]?.turnNumber;
	const activeItem = outline.find((item) => item.turnNumber === activeTurnNumber);
	const activeDate = activeItem?.day !== undefined ? dates.get(activeItem.day) : undefined;
	const activeMarkerId = markers.some((marker) => marker.id === activeItem?.id)
		? activeItem?.id
		: activeDate?.id;
	const openerMarkerId = anchor ? dates.get(anchor.day)?.id : undefined;
	const ticks = useMemo(
		() => (showRail ? selectMessageFeedNavigationMarkers(markers, [activeMarkerId, focusedMarkerId, openerMarkerId]) : []),
		[activeMarkerId, focusedMarkerId, markers, openerMarkerId, showRail],
	);
	const anchorIndex = anchor?.showDate ? rows.findIndex((row) => row.date?.day === anchor.day) : -1;
	const activeVisibleIndex = rows.findIndex(({ item }) => item.turnNumber === activeTurnNumber);
	const initialRowIndex = query ? 0 : Math.max(0, anchorIndex >= 0 ? anchorIndex : activeVisibleIndex);
	const fallbackPreview = (preview: string): string => preview || labels.emptyRequest;
	const dateDetails = (date: { firstTimestamp: number; lastTimestamp: number; count: number }) => {
		const first = labels.formatTime(date.firstTimestamp);
		const last = labels.formatTime(date.lastTimestamp);
		return labels.dayDetails(date.count, first === last ? first : `${first} – ${last}`);
	};

	useEffect(() => {
		if (open) searchRef.current?.focus({ preventScroll: true });
	}, [anchor?.revision, open]);

	return (
		<MessageFeedNavigation.Dismissable asChild>
			<MessageTimeline.Root className="static">
				<MessageFeedNavigation.State asChild>
					<MessageTimeline.Navigation ref={navigationRef} aria-label={labels.open}>
						<MessageFeedNavigation.Trigger asChild>
							<MessageTimeline.Trigger
								ref={triggerRef}
								onClick={onTrigger}
								aria-label={labels.open}
								aria-controls={open ? panelId : undefined}
								title={labels.open}
							/>
						</MessageFeedNavigation.Trigger>
						<TooltipProvider delayDuration={160}>
							<MessageTimeline.Rail count={ticks.length} hidden={!showRail}>
								{ticks.map((tick, index) => {
									const preview =
										tick.kind === "date"
											? labels.viewDay(labels.formatDay(tick.day), tick.count)
											: fallbackPreview(tick.item.preview);
									return (
										<Tooltip key={tick.id} disableHoverableContent>
											<TooltipTrigger asChild>
												<MessageTimeline.Tick
													index={index}
													count={ticks.length}
													data-kind={tick.kind}
													aria-label={tick.kind === "date" ? preview : labels.jumpTo(preview)}
													aria-current={tick.id === activeMarkerId ? "location" : undefined}
													aria-expanded={tick.kind === "date" ? open && anchor?.day === tick.day : undefined}
													aria-controls={tick.kind === "date" && open ? panelId : undefined}
													onFocus={() => setFocusedMarkerId(tick.id)}
													onBlur={() => setFocusedMarkerId((focused) => (focused === tick.id ? undefined : focused))}
													onClick={(event) => {
														if (tick.kind === "question") {
															onNavigate(tick.item.targetItemIndex);
															return;
														}
														onDateClick(event, tick.day);
														setQuery("");
														setOpen(true);
													}}
												/>
											</TooltipTrigger>
											<MessageFeedNavigation.Preview>
												<TooltipContent
													side="right"
													sideOffset={6}
													collisionPadding={8}
													showArrow={false}
													className="block w-72 max-w-[var(--radix-tooltip-content-available-width)] rounded-xl border border-border/50 bg-popover px-2.5 py-2 text-start text-[12px] leading-snug text-popover-foreground shadow-md data-[kind=date]:w-80"
													data-kind={tick.kind}
												>
													{tick.kind === "date" ? (
														<>
															<span className="block truncate font-medium">{labels.formatDay(tick.day)}</span>
															<span className="mt-0.5 block text-[11px] text-muted-foreground">{dateDetails(tick)}</span>
															<ul className="mt-2 space-y-1">
																{tick.previewItems.map((item) => (
																	<li key={item.id} className="flex items-baseline gap-2">
																		{item.timestamp !== undefined && (
																			<span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
																				{labels.formatTime(item.timestamp)}
																			</span>
																		)}
																		<span className="truncate">{fallbackPreview(item.preview)}</span>
																	</li>
																))}
															</ul>
														</>
													) : (
														<>
															<span className="block truncate font-medium">{preview}</span>
															{tick.item.replyPreview && (
																<span className="mt-1 line-clamp-3 break-words text-muted-foreground">
																	{tick.item.replyPreview}
																</span>
															)}
														</>
													)}
												</TooltipContent>
											</MessageFeedNavigation.Preview>
										</Tooltip>
									);
								})}
							</MessageTimeline.Rail>
						</TooltipProvider>
					</MessageTimeline.Navigation>
				</MessageFeedNavigation.State>

				<MessageFeedNavigation.Content>
					<MessageTimeline.PanelPositioner>
						<MessageTimeline.Panel id={panelId} ref={panelRef}>
							<MessageTimeline.PanelHeader>
								<MessageTimeline.PanelHeading>
									<MessageTimeline.Title asChild>
										<h2>{labels.title}</h2>
									</MessageTimeline.Title>
									<MessageTimeline.Count asChild>
										<span>{labels.count(turns.length)}</span>
									</MessageTimeline.Count>
									<MessageFeedNavigation.Close asChild>
										<MessageTimeline.Close aria-label={labels.close} title={labels.close} />
									</MessageFeedNavigation.Close>
								</MessageTimeline.PanelHeading>
								<MessageFeedNavigation.Search asChild>
									<Input
										ref={searchRef}
										type="search"
										placeholder={labels.searchPlaceholder}
										aria-label={labels.searchLabel}
										className="h-7 text-[12px]"
									/>
								</MessageFeedNavigation.Search>
							</MessageTimeline.PanelHeader>
							<MessageTimeline.Body>
								{rows.length > 0 ? (
									<Virtuoso
										key={query ? `search-${query}` : (anchor?.revision ?? 0)}
										data={rows}
										className="h-full overflow-x-hidden"
										initialTopMostItemIndex={initialRowIndex}
										computeItemKey={(_index, row) => row.item.id}
										itemContent={(_index, { item, date }) => (
											<>
												{date && (
													<div
														data-selected={anchor?.showDate && date.day === anchor.day ? "true" : undefined}
														className="rounded-md px-2.5 pt-2.5 pb-1 text-muted-foreground data-[selected=true]:bg-accent data-[selected=true]:text-foreground"
													>
														<h3 className="text-[12px] font-medium">{labels.formatDay(date.day)}</h3>
														<p className="text-[11px] text-muted-foreground">{dateDetails(date)}</p>
													</div>
												)}
												<MessageTimeline.Entry
													aria-current={item.turnNumber === activeTurnNumber ? "location" : undefined}
													onClick={() => onOutlineNavigate(item.targetItemIndex)}
												>
													<span className="flex w-full items-baseline gap-2">
														{item.timestamp !== undefined && (
															<span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
																{labels.formatTime(item.timestamp)}
															</span>
														)}
														<MessageTimeline.EntryPreview>{fallbackPreview(item.preview)}</MessageTimeline.EntryPreview>
													</span>
													{item.matchPreview ? (
														<MessageTimeline.EntryMatch>{item.matchPreview}</MessageTimeline.EntryMatch>
													) : null}
												</MessageTimeline.Entry>
											</>
										)}
									/>
								) : (
									<MessageTimeline.Empty>{labels.noResults}</MessageTimeline.Empty>
								)}
							</MessageTimeline.Body>
						</MessageTimeline.Panel>
					</MessageTimeline.PanelPositioner>
				</MessageFeedNavigation.Content>
			</MessageTimeline.Root>
		</MessageFeedNavigation.Dismissable>
	);
}
