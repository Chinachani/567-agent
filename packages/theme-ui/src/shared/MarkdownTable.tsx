import { Button, Dialog, DialogContent, DialogTitle, DialogTrigger, DialogClose } from "@vetta-org/ui";
import { readTableCells, toTsv } from "./markdown-table-clipboard";
import {
	type CSSProperties,
	type JSX,
	type ReactNode,
	createContext,
	useContext,
	memo,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

/**
 * Markdown 表格的统一渲染壳。chat 气泡与 activity 预览共用同一份实现。
 *
 * 布局要点（与旧实现的根本差异）：旧版是 `overflow-x-auto` 外壳套 `w-full` 的
 * table —— `w-full` 把表宽钉死在容器上，横向滚动永远不触发，浏览器只能靠压缩
 * 列宽塞下所有列，宽表因此被挤成竖排。这里改成 `w-max min-w-full`：表按内容
 * 自然宽度排布，容器宽度始终等于正文栏（与文字左右对齐），超出部分横向滚动。
 */

export interface TableActions {
	expand: string;
	close: string;
	pin: string;
	unpin: string;
}
const ColumnPin = createContext<{
	column?: number;
	toggle: (column: number) => void;
	labels: Pick<TableActions, "pin" | "unpin">;
} | null>(null);

export interface MarkdownTableProps {
	children: ReactNode;
	labels?: { copy: string; copied: string } & Partial<TableActions>;
	/** 正文字号跟随宿主：chat 用 13px，activity 预览用 12px。 */
	fontSizeClass?: string;
}

interface OverflowState {
	readonly left: boolean;
	readonly right: boolean;
}

const NO_OVERFLOW: OverflowState = { left: false, right: false };

function cn(...parts: Array<string | false | null | undefined>): string {
	return parts.filter(Boolean).join(" ");
}

/** 逐帧合并的测量调度：流式追加行时每帧至多做一次布局读取。 */
function useFrameScheduler(run: () => void): () => void {
	const runRef = useRef(run);
	runRef.current = run;
	const frameRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
		};
	}, []);

	return useCallback(() => {
		if (frameRef.current !== null) return;
		frameRef.current = requestAnimationFrame(() => {
			frameRef.current = null;
			runRef.current();
		});
	}, []);
}

/** 观察横向滚动位置，用于两侧的可滚动阴影提示。 */
function useOverflowState(scrollRef: React.RefObject<HTMLDivElement | null>): OverflowState {
	const [overflow, setOverflow] = useState<OverflowState>(NO_OVERFLOW);

	const measure = useCallback(() => {
		const scroll = scrollRef.current;
		if (!scroll) return;
		const maxScroll = scroll.scrollWidth - scroll.clientWidth;
		const left = scroll.scrollLeft > 1;
		const right = maxScroll - scroll.scrollLeft > 1;
		setOverflow((previous) => (previous.left === left && previous.right === right ? previous : { left, right }));
	}, [scrollRef]);

	const schedule = useFrameScheduler(measure);

	useEffect(() => {
		const scroll = scrollRef.current;
		if (!scroll) return;

		schedule();
		const resizeObserver = new ResizeObserver(schedule);
		resizeObserver.observe(scroll);
		const table = scroll.querySelector("table");
		if (table) resizeObserver.observe(table);
		// 流式追加行会换掉 table 子树，尺寸变化不经过 ResizeObserver，靠 DOM 变更兜底。
		const mutationObserver = new MutationObserver(schedule);
		mutationObserver.observe(scroll, { childList: true, subtree: true, characterData: true });
		scroll.addEventListener("scroll", schedule, { passive: true });

		return () => {
			resizeObserver.disconnect();
			mutationObserver.disconnect();
			scroll.removeEventListener("scroll", schedule);
		};
	}, [scrollRef, schedule]);

	return overflow;
}

/**
 * 横向可滚动的阴影提示。用 inset box-shadow 而不是 mask 渐隐：
 * 表格有斑马纹与边框，mask 会把边框一起淡掉，看着像渲染缺陷。
 */
function overflowShadow(overflow: OverflowState): string | undefined {
	const shadows: string[] = [];
	if (overflow.left) shadows.push("inset 10px 0 8px -10px var(--md-table-shadow)");
	if (overflow.right) shadows.push("inset -10px 0 8px -10px var(--md-table-shadow)");
	return shadows.length > 0 ? shadows.join(", ") : undefined;
}

export const MarkdownTable = memo(function MarkdownTable({
	children,
	fontSizeClass = "text-[13px]",
	labels = { copy: "Copy table", copied: "Copied" },
}: MarkdownTableProps): JSX.Element {
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const overflow = useOverflowState(scrollRef);
	const [column, setColumn] = useState<number>();
	const pin =
		labels.pin && labels.unpin
			? {
					column,
					toggle: (index: number) => setColumn((previous) => (previous === index ? undefined : index)),
					labels: { pin: labels.pin, unpin: labels.unpin },
				}
			: null;
	const [copied, setCopied] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const version = useRef(0);
	useEffect(() => {
		version.current++;
		setCopied(false);
		return () => {
			version.current++;
			clearTimeout(timer.current);
		};
	}, [children]);
	const copy = async () => {
		const table = scrollRef.current?.querySelector("table");
		if (!table) return;
		const current = version.current;
		try {
			await navigator.clipboard.writeText(toTsv(readTableCells(table)));
			if (version.current !== current) return;
			setCopied(true);
			clearTimeout(timer.current);
			timer.current = setTimeout(() => setCopied(false), 1500);
		} catch {
			if (version.current === current) setCopied(false);
		}
	};

	return (
		<div className="my-3 min-w-0 max-w-full">
			<div className="mb-1 flex flex-wrap justify-end gap-1">
				{labels.expand && labels.close && (
					<Dialog>
						<DialogTrigger asChild>
							<Button variant="ghost" size="sm">
								<span aria-hidden className="icon-[solar--maximize-linear] size-3.5" />
								{labels.expand}
							</Button>
						</DialogTrigger>
						<DialogContent
							showCloseButton={false}
							aria-describedby={undefined}
							className="w-fit max-w-[95vw] gap-2 p-4"
						>
							<div className="flex items-center justify-between gap-2">
								<DialogTitle>{labels.expand}</DialogTitle>
								<DialogClose asChild>
									<Button size="sm" variant="ghost">
										{labels.close}
									</Button>
								</DialogClose>
							</div>
							<div className="max-h-[80vh] min-w-0 overflow-auto">
								<table className="md-table w-max min-w-full border-separate border-spacing-0 text-left text-[14px] [&_td]:max-w-[75ch] [&_th]:max-w-[75ch]">
									{children}
								</table>
							</div>
						</DialogContent>
					</Dialog>
				)}
				<Button
					variant="ghost"
					size="sm"
					onClick={() => void copy()}
					aria-label={copied ? labels.copied : labels.copy}
				>
					<span
						className={copied ? "icon-[solar--check-read-linear] size-3.5" : "icon-[solar--copy-linear] size-3.5"}
					/>
					{copied ? labels.copied : labels.copy}
				</Button>
			</div>
			<div className="md-table-shadow-host relative" data-md-table-frame="">
				<div
					ref={scrollRef}
					className="max-h-[70vh] overflow-auto overscroll-x-contain"
					style={{ boxShadow: overflowShadow(overflow) }}
				>
					<ColumnPin.Provider value={pin}>
						<table
							className={cn(
								"md-table w-max min-w-full border-separate border-spacing-0 text-left",
								fontSizeClass,
							)}
						>
							{children}
						</table>
					</ColumnPin.Provider>
				</div>
			</div>
		</div>
	);
});

export function MarkdownTableHead({ children }: { children: ReactNode }): JSX.Element {
	return <thead>{children}</thead>;
}

export function MarkdownTableBody({ children }: { children: ReactNode }): JSX.Element {
	return <tbody>{children}</tbody>;
}

export function MarkdownTableRow({ children }: { children: ReactNode }): JSX.Element {
	return <tr className="group/row">{children}</tr>;
}

/**
 * 单元格排版：
 * - `max-w-[34ch]`：短单元格取自然宽度不折行，只有长文本到 34ch 才换行。
 * - `word-break: normal` 保持中文按词语和标点自然换行；`overflow-wrap: anywhere` 只在
 *   长 URL、代码或其它无空格字段撑破单元格时提供断点，避免文字覆盖相邻列。
 * - `style` 必须透传：remark-gfm 把 `|---:|` 的对齐信息放在这里，丢了数字列就没法右对齐。
 */
const CELL_CLASS = "max-w-[34ch] px-3 py-2 align-top first:pl-1 last:pr-1 [overflow-wrap:anywhere] [word-break:normal]";

interface CellProps {
	children: ReactNode;
	style?: CSSProperties;
	column?: number;
}

export function MarkdownTableHeaderCell({ children, style, column }: CellProps): JSX.Element {
	const pin = useContext(ColumnPin);
	const pinned = column !== undefined && pin?.column === column;
	return (
		<th
			style={style}
			className={cn(
				CELL_CLASS,
				"sticky top-0 z-[2] whitespace-normal bg-background font-semibold text-foreground",
				pinned && "left-0 z-[3] border-r border-border",
			)}
		>
			{children}
			{pin && column !== undefined && (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={pinned ? pin.labels.unpin : pin.labels.pin}
					aria-pressed={pinned}
					onClick={() => pin.toggle(column)}
				>
					<span
						aria-hidden
						className={cn("icon-[solar--pin-linear] size-3.5", pinned ? "text-primary" : "text-muted-foreground")}
					/>
				</Button>
			)}
		</th>
	);
}

export function MarkdownTableCell({ children, style, column }: CellProps): JSX.Element {
	const pin = useContext(ColumnPin);
	return (
		<td
			style={style}
			className={cn(
				CELL_CLASS,
				"border-t border-border/60 text-foreground",
				column !== undefined &&
					pin?.column === column &&
					"sticky left-0 z-[1] border-r border-border bg-background",
			)}
		>
			{children}
		</td>
	);
}
