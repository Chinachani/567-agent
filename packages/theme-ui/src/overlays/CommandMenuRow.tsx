import { motion } from "motion/react";
import { memo, type JSX } from "react";
import { Button } from "@vetta-org/ui/button";
import { ConversationTagDotsView } from "../project/ConversationTagDotsView";
import { cn } from "@vetta-org/ui";
import type { CommandMenuHighlightRange, CommandMenuItemView } from "./command-menu-types";

/**
 * 结果行。选中态由**静态 CSS 背景**表达，只有 2px 的左侧指示条参与 layout 动画
 * ——对齐 `chat/AtPanelView` 的既有做法：整行背景每次都做布局动画在低端机上代价过高。
 */

/** 把命中区间渲染成高亮片段；区间由调用方保证已排序且互不重叠。 */
function Highlighted({ text, ranges }: { text: string; ranges: readonly CommandMenuHighlightRange[] }): JSX.Element {
	if (ranges.length === 0) return <>{text}</>;
	const nodes: JSX.Element[] = [];
	let cursor = 0;
	for (const [index, range] of ranges.entries()) {
		if (range.start > cursor) {
			nodes.push(<span key={`plain-${index}`}>{text.slice(cursor, range.start)}</span>);
		}
		nodes.push(
			<span key={`hit-${index}`} className="text-primary">
				{text.slice(range.start, range.end)}
			</span>,
		);
		cursor = range.end;
	}
	if (cursor < text.length) nodes.push(<span key="plain-tail">{text.slice(cursor)}</span>);
	return <>{nodes}</>;
}

export interface CommandMenuRowProps {
	readonly item: CommandMenuItemView;
	readonly active: boolean;
	/** 结果集刚变化时抑制指示条的位移动画，避免逐击键抖动。 */
	readonly suppressSelectionAnimation: boolean;
	readonly onActivate: (id: string) => void;
	readonly onMore?: (id: string) => void;
	readonly moreLabel?: string;
	readonly onHover: (id: string) => void;
	readonly registerRef: (id: string, element: HTMLButtonElement | null) => void;
}

export const CommandMenuRow = memo(function CommandMenuRow({
	item,
	active,
	suppressSelectionAnimation,
	onActivate,
	onHover,
	onMore,
	moreLabel,
	registerRef,
}: CommandMenuRowProps): JSX.Element {
	const disabled = Boolean(item.disabled);
	const tooltip = onMore && item.subtitle ? `${item.title} · ${item.subtitle}` : item.title;
	return (
		<div className="group relative flex w-full items-center rounded-lg" role="presentation">
			<button
				type="button"
				ref={(element) => registerRef(item.id, element)}
				role="option"
				tabIndex={onMore ? -1 : undefined}
				id={`command-menu-item-${item.id}`}
				aria-selected={active}
				aria-disabled={disabled || undefined}
				title={disabled ? item.disabledReason : tooltip}
				disabled={disabled}
				onMouseMove={() => {
					if (!disabled) onHover(item.id);
				}}
				onClick={() => {
					if (!disabled) onActivate(item.id);
				}}
				className={cn(
					"relative flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left outline-none transition-colors",
					onMore && "h-[44px]",
					item.subtitle && "@max-[30rem]/command-list:h-12",
					disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer",
				)}
				style={{
					background: active ? "color-mix(in srgb, var(--primary) 9%, transparent)" : "transparent",
				}}
			>
				{active && (
					<motion.span
						layoutId="command-menu-active-marker"
						// 结果重算时 layout 动画会把指示条从旧行“弹”到新行，逐击键播放既抖又费；
						// 只有用户主动上下移动选中项时才让它滑动。
						layout={!suppressSelectionAnimation}
						transition={
							suppressSelectionAnimation ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 32 }
						}
						className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-primary"
					/>
				)}
				{item.tagColors?.length ? (
					<ConversationTagDotsView colors={item.tagColors} />
				) : (
					<span
						aria-hidden="true"
						className={cn(item.icon, "size-4 shrink-0", active ? "text-foreground" : "text-muted-foreground")}
					/>
				)}
				<span className="flex min-w-0 flex-1 items-baseline gap-2 @max-[30rem]/command-list:flex-col @max-[30rem]/command-list:items-stretch @max-[30rem]/command-list:gap-0">
					{/*
					 * 标题不参与收缩（shrink-0），只受 max-w 约束：标题和副标题都可收缩时，
					 * flex 会按内容等比压缩，一条长描述能把名字挤成两三个字。让副标题先让位。
					 */}
					<span
						className={cn(
							"shrink-0 truncate text-[13px] text-foreground",
							item.subtitle ? "max-w-[60%] @max-[30rem]/command-list:max-w-full" : "max-w-full",
							onMore &&
								"min-w-0 max-w-full shrink @max-[25rem]/manage-list:line-clamp-2 @max-[25rem]/manage-list:whitespace-normal @max-[25rem]/manage-list:text-balance @max-[25rem]/manage-list:wrap-anywhere @max-[25rem]/manage-list:leading-4",
						)}
					>
						<Highlighted text={item.title} ranges={item.titleHighlights} />
					</span>
					{item.subtitle && (
						<span
							className={cn(
								"min-w-0 flex-1 truncate text-[11px] text-muted-foreground @max-[30rem]/command-list:flex-none",
								onMore && "ml-auto flex-none @max-[25rem]/manage-list:hidden",
							)}
						>
							<Highlighted text={item.subtitle} ranges={item.subtitleHighlights ?? []} />
						</span>
					)}
				</span>
				{item.badge && (
					<span className="shrink-0 rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
						{item.badge}
					</span>
				)}
			</button>
			{onMore && moreLabel && !disabled && (
				<Button
					variant="ghost"
					size="icon-xs"
					tabIndex={active ? 0 : -1}
					className={cn(
						"mr-1 shrink-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
						!active && "opacity-0",
					)}
					aria-label={`${moreLabel}: ${item.title}`}
					title={moreLabel}
					onClick={() => onMore(item.id)}
				>
					<span aria-hidden="true" className="icon-[solar--menu-dots-linear] size-4" />
				</Button>
			)}
		</div>
	);
});
