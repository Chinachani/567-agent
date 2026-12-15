import { useVirtualizer } from "@tanstack/react-virtual";
import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	type JSX,
	type ReactNode,
	type RefObject,
} from "react";
import { Button } from "@vetta-org/ui/button";
import { cn } from "@vetta-org/ui/utils";
import { CommandMenuRow } from "../overlays/CommandMenuRow";
import type { CommandMenuItemView } from "../overlays/command-menu-types";
import { SplashPanel } from "../overlays/SplashPanel";
import { SplashFooter, SplashInputHeader, SplashNotice, SplashStep, SplashTitleHeader } from "../overlays/SplashParts";

/**
 * 「管理会话」面板的纯展示层。整个流程在同一个 Splash 里完成，三个步骤只换头部与内容：
 * - list：搜索 + 会话列表，底栏是快捷键提示与「清空全部」；
 * - menu：选中会话的更多操作（也用来选标签），一个通用的操作列表；
 * - rename：重命名输入。
 * 键盘导航与快捷键由宿主负责，本组件只处理渲染与滚动跟随。
 */

export type ManageSessionsStep = "list" | "menu" | "rename";

export interface ManageSessionsMenuItemView {
	readonly id: string;
	readonly label: string;
	/** iconify 类名；有 dotColor 时以色点代替。 */
	readonly icon?: string;
	readonly dotColor?: string;
	readonly checked?: boolean;
	readonly danger?: boolean;
	readonly disabled?: boolean;
	readonly disabledReason?: string;
	/** 右侧的快捷键提示，例如 Control X。 */
	readonly shortcut?: string;
}

export interface ManageSessionsTabView {
	readonly id: string;
	readonly label: string;
	readonly dotColor?: string;
}

export interface ManageSessionsSplashViewLabels {
	readonly title: string;
	readonly searchPlaceholder: string;
	readonly searchLabel: string;
	readonly empty: string;
	readonly back: string;
	readonly renamePlaceholder: string;
	readonly renameLabel: string;
	readonly clearAll: string;
	readonly clearAllDisabled: string;
	readonly hintMore: string;
	readonly hintClose: string;
	readonly hintBack: string;
	readonly hintSelect: string;
	readonly hintRename: string;
	readonly save: string;
	readonly saving: string;
}

export interface ManageSessionsSplashViewProps {
	readonly open: boolean;
	readonly dialogRef?: RefObject<HTMLDivElement | null>;
	readonly step: ManageSessionsStep;
	readonly labels: ManageSessionsSplashViewLabels;
	/** 快捷键修饰键的显示名，mac 为 Control，其余为 Ctrl。 */
	readonly modifierLabel: string;
	readonly moreShortcutKeys?: readonly string[];
	readonly onClose: () => void;

	/** 置顶在列表上方的标签页；为空时不显示。 */
	readonly tabs: readonly ManageSessionsTabView[];
	readonly activeTabId: string;
	readonly onSelectTab: (id: string) => void;

	// list
	readonly query: string;
	readonly onQueryChange: (value: string) => void;
	readonly rows: readonly CommandMenuItemView[];
	readonly selectedId: string | null;
	readonly onHoverRow: (id: string) => void;
	readonly onOpenRow: (id: string) => void;
	readonly onMoreRow: (id: string) => void;
	readonly clearAllVisible: boolean;
	readonly clearAllDisabled: boolean;
	readonly clearAllDisabledReason?: string;
	readonly onClearAll: () => void;

	// menu
	readonly menuTitle: string;
	readonly menuItems: readonly ManageSessionsMenuItemView[];
	readonly menuActiveId: string | null;
	readonly onHoverMenuItem: (id: string) => void;
	readonly onSelectMenuItem: (id: string) => void;

	// rename
	readonly renameValue: string;
	readonly renamePending?: boolean;
	readonly renameError?: string;
	readonly onRenameChange: (value: string) => void;
	readonly onRenameSubmit: () => void;

	readonly onBack: () => void;
}

function Kbd({ children }: { children: ReactNode }): JSX.Element {
	return (
		<kbd className="rounded bg-foreground/[0.07] px-1 py-px font-sans text-[10px] font-medium text-foreground/70">
			{children}
		</kbd>
	);
}

function Hint({ keys, label }: { keys: readonly string[]; label: string }): JSX.Element {
	return (
		<span className="flex items-center gap-1 whitespace-nowrap">
			{keys.map((key) => (
				<Kbd key={key}>{key}</Kbd>
			))}
			<span>{label}</span>
		</span>
	);
}

/** 与 CommandMenuRow 操作行高度保持一致，窄窗下为第二行标题留出空间。 */
const ROW_HEIGHT = 44;
/** 会话不多时直接全量渲染（保留原生滚动与测试可见性），超过才开虚拟列表。 */
const VIRTUALIZE_THRESHOLD = 80;
const VIRTUAL_OVERSCAN = 8;
const LIST_FALLBACK_HEIGHT = 420;

const LIST_CLASS = "min-h-0 max-h-[min(420px,56vh)] overflow-y-auto overscroll-contain px-1.5 py-1.5";

function MenuRow({
	item,
	active,
	onHover,
	onSelect,
	registerRef,
}: {
	item: ManageSessionsMenuItemView;
	active: boolean;
	onHover: (id: string) => void;
	onSelect: (id: string) => void;
	registerRef: (id: string, element: HTMLButtonElement | null) => void;
}): JSX.Element {
	return (
		<button
			type="button"
			ref={(element) => registerRef(item.id, element)}
			role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
			aria-checked={item.checked}
			tabIndex={active ? 0 : -1}
			disabled={item.disabled}
			title={item.disabled ? item.disabledReason : item.label}
			onMouseMove={() => {
				if (!item.disabled) onHover(item.id);
			}}
			onClick={() => {
				if (!item.disabled) onSelect(item.id);
			}}
			className={cn(
				"relative flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left outline-none transition-colors",
				item.disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer",
				active && "bg-primary/10",
			)}
		>
			{item.dotColor ? (
				<span
					aria-hidden="true"
					className="size-2.5 shrink-0 rounded-full"
					style={{ backgroundColor: item.dotColor }}
				/>
			) : (
				<span
					aria-hidden="true"
					className={cn(
						item.icon,
						"size-4 shrink-0",
						item.danger ? "text-destructive" : active ? "text-foreground" : "text-muted-foreground",
					)}
				/>
			)}
			<span
				className={cn("min-w-0 flex-1 truncate text-[13px]", item.danger ? "text-destructive" : "text-foreground")}
			>
				{item.label}
			</span>
			{item.checked && (
				<span aria-hidden="true" className="icon-[solar--check-read-linear] size-4 shrink-0 text-primary" />
			)}
			{item.shortcut && <Kbd>{item.shortcut}</Kbd>}
		</button>
	);
}

interface VirtualRowsProps {
	readonly rows: readonly CommandMenuItemView[];
	readonly scrollElement: HTMLDivElement;
	readonly selectedId: string | null;
	readonly onHoverRow: (id: string) => void;
	readonly onOpenRow: (id: string) => void;
	readonly onMoreRow: (id: string) => void;
	readonly moreLabel: string;
	readonly registerRef: (id: string, element: HTMLButtonElement | null) => void;
}

/** 会话成百上千时，只挂载可视窗口里的几十行；悬停 / 方向键切换选中也只重渲染这几行。 */
function VirtualRows({
	rows,
	scrollElement,
	selectedId,
	onHoverRow,
	onOpenRow,
	onMoreRow,
	moreLabel,
	registerRef,
}: VirtualRowsProps): JSX.Element {
	const virtualizer = useVirtualizer({
		count: rows.length,
		getScrollElement: () => scrollElement,
		estimateSize: () => ROW_HEIGHT,
		getItemKey: useCallback((index: number) => rows[index]?.id ?? index, [rows]),
		overscan: VIRTUAL_OVERSCAN,
		initialRect: { width: 0, height: LIST_FALLBACK_HEIGHT },
	});
	const selectedIndex = useMemo(() => rows.findIndex((row) => row.id === selectedId), [rows, selectedId]);
	useEffect(() => {
		if (selectedIndex >= 0) virtualizer.scrollToIndex(selectedIndex, { align: "auto" });
	}, [selectedIndex, virtualizer]);

	return (
		<div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
			{virtualizer.getVirtualItems().map((item) => {
				const row = rows[item.index];
				if (!row) return null;
				return (
					<div
						key={item.key}
						className="absolute left-0 top-0 w-full"
						style={{ height: item.size, transform: `translateY(${item.start}px)` }}
					>
						<CommandMenuRow
							item={row}
							active={row.id === selectedId}
							suppressSelectionAnimation={false}
							onActivate={onOpenRow}
							onHover={onHoverRow}
							onMore={onMoreRow}
							moreLabel={moreLabel}
							registerRef={registerRef}
						/>
					</div>
				);
			})}
		</div>
	);
}

export function ManageSessionsSplashView(props: ManageSessionsSplashViewProps): JSX.Element {
	const {
		open,
		step,
		labels,
		modifierLabel,
		moreShortcutKeys,
		onClose,
		tabs,
		activeTabId,
		onSelectTab,
		query,
		onQueryChange,
		rows,
		selectedId,
		onHoverRow,
		onOpenRow,
		onMoreRow,
		clearAllVisible,
		clearAllDisabled,
		clearAllDisabledReason,
		onClearAll,
		menuTitle,
		menuItems,
		menuActiveId,
		onHoverMenuItem,
		onSelectMenuItem,
		renameValue,
		renamePending,
		renameError,
		onRenameChange,
		onRenameSubmit,
		onBack,
	} = props;
	const rowRefs = useRef(new Map<string, HTMLButtonElement>());
	const registerRef = useCallback((id: string, element: HTMLButtonElement | null) => {
		if (element) rowRefs.current.set(id, element);
		else rowRefs.current.delete(id);
	}, []);

	// 虚拟列表初次挂载的 layout effect 必须拿到实际滚动容器，尤其是从重命名返回时。
	const [list, setList] = useState<HTMLDivElement | null>(null);
	const searchRef = useRef<HTMLInputElement | null>(null);
	const renameRef = useRef<HTMLInputElement | null>(null);
	const listId = useId();
	useEffect(() => {
		if (!open || step === "menu") return;
		const frame = requestAnimationFrame(() => {
			if (step === "rename") {
				renameRef.current?.focus({ preventScroll: true });
				renameRef.current?.select();
			} else searchRef.current?.focus({ preventScroll: true });
		});
		return () => cancelAnimationFrame(frame);
	}, [open, step]);
	const followId = step === "menu" ? menuActiveId : step === "list" ? selectedId : null;
	// 与命令面板同理：用 nearest 且不带 smooth，连续按方向键时平滑滚动会排队堆积。
	// 虚拟列表里目标行可能没挂载，改由 VirtualRows 自己按下标滚动。
	useEffect(() => {
		if (!open || !followId) return;
		const row = rowRefs.current.get(followId);
		// 操作菜单交给原生按钮处理回车和空格，避免焦点与高亮分离。
		if (step === "menu") row?.focus({ preventScroll: true });
		if (step === "list" && rows.length > VIRTUALIZE_THRESHOLD) return;
		row?.scrollIntoView?.({ block: "nearest" });
	}, [open, followId, step, rows.length]);

	const showTabs = step === "list" && tabs.length > 1;
	const tabListRef = useRef<HTMLDivElement>(null);
	const activeTabIndex = tabs.findIndex((tab) => tab.id === activeTabId);
	useEffect(() => {
		if (!open || !showTabs) return;
		tabListRef.current?.children[activeTabIndex]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
	}, [open, showTabs, activeTabIndex]);
	const listHeader = (
		<>
			<SplashInputHeader
				icon="icon-[solar--magnifer-linear]"
				value={query}
				placeholder={labels.searchPlaceholder}
				label={labels.searchLabel}
				onChange={onQueryChange}
				inputRef={searchRef}
				autoFocus={false}
				inputProps={{
					role: "combobox",
					"aria-controls": listId,
					"aria-expanded": true,
					"aria-activedescendant": selectedId ? `command-menu-item-${selectedId}` : undefined,
				}}
				onSubmit={() => {
					if (selectedId) onOpenRow(selectedId);
				}}
			/>
			{showTabs && (
				<div
					ref={tabListRef}
					role="tablist"
					className="flex shrink-0 items-center gap-1 overflow-x-auto overscroll-contain px-3 pb-2"
					onWheel={(event) => {
						if (event.ctrlKey || event.shiftKey || event.deltaX) return;
						event.currentTarget.scrollLeft += event.deltaY;
					}}
				>
					{tabs.map((tab, index) => (
						<button
							key={tab.id}
							type="button"
							role="tab"
							tabIndex={tab.id === activeTabId ? 0 : -1}
							aria-selected={tab.id === activeTabId}
							title={tab.label}
							onClick={() => {
								onSelectTab(tab.id);
								searchRef.current?.focus({ preventScroll: true });
							}}
							onKeyDown={(event) => {
								if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
								event.preventDefault();
								const next = (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
								onSelectTab(tabs[next].id);
								const target = event.currentTarget.parentElement?.children[next];
								if (target instanceof HTMLElement) target.focus();
							}}
							className={cn(
								"flex max-w-full shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary",
								tab.id === activeTabId
									? "bg-primary/10 text-foreground"
									: "text-muted-foreground hover:bg-accent hover:text-foreground",
							)}
						>
							{tab.dotColor && (
								<span
									aria-hidden="true"
									className="size-2 rounded-full"
									style={{ backgroundColor: tab.dotColor }}
								/>
							)}
							<span className="truncate">{tab.label}</span>
						</button>
					))}
				</div>
			)}
		</>
	);
	const header =
		step === "list" ? (
			listHeader
		) : step === "rename" ? (
			<SplashInputHeader
				icon="icon-[solar--pen-2-linear]"
				value={renameValue}
				placeholder={labels.renamePlaceholder}
				label={labels.renameLabel}
				inputRef={renameRef}
				autoFocus={false}
				inputProps={{ readOnly: renamePending }}
				invalid={Boolean(renameError)}
				onChange={onRenameChange}
				onSubmit={onRenameSubmit}
				onBack={onBack}
				backLabel={labels.back}
			/>
		) : (
			<SplashTitleHeader title={menuTitle} variant="plain" onBack={onBack} backLabel={labels.back} />
		);

	const footer =
		step === "list" ? (
			// 窄窗口下提示与按钮整组换行，而不是把每个提示挤成两三行。
			<SplashFooter className="flex-wrap gap-x-3 gap-y-1 py-1.5">
				<Hint keys={moreShortcutKeys ?? [modifierLabel, "K"]} label={labels.hintMore} />
				<span className="ml-auto flex items-center gap-3 whitespace-nowrap">
					{clearAllVisible && (
						<button
							type="button"
							disabled={clearAllDisabled}
							title={clearAllDisabled ? clearAllDisabledReason : undefined}
							onClick={onClearAll}
							className="rounded px-1 text-destructive outline-none transition-colors hover:bg-destructive/10 focus-visible:bg-destructive/10 disabled:cursor-not-allowed disabled:text-muted-foreground/50 disabled:hover:bg-transparent"
						>
							{labels.clearAll}
						</button>
					)}
					<span>{labels.hintClose}</span>
				</span>
			</SplashFooter>
		) : step === "rename" ? (
			<SplashFooter>
				<span>{labels.hintBack}</span>
				<span className="ml-auto">{labels.hintRename}</span>
				<Button size="sm" disabled={renamePending || !renameValue.trim()} onClick={onRenameSubmit}>
					{renamePending ? labels.saving : labels.save}
				</Button>
			</SplashFooter>
		) : (
			<SplashFooter>
				<span>{labels.hintSelect}</span>
				<span className="ml-auto">{labels.hintBack}</span>
			</SplashFooter>
		);

	return (
		<SplashPanel
			dialogRef={props.dialogRef}
			open={open}
			onClose={onClose}
			label={labels.title}
			width="560px"
			header={header}
			footer={footer}
		>
			<SplashStep stepKey={step}>
				{step === "rename" && renameError && <SplashNotice tone="error">{renameError}</SplashNotice>}
				{step === "list" && (
					<div
						id={listId}
						ref={setList}
						role="listbox"
						aria-label={labels.title}
						className={cn(LIST_CLASS, "@container/manage-list")}
					>
						{rows.length > VIRTUALIZE_THRESHOLD
							? list && (
									<VirtualRows
										rows={rows}
										scrollElement={list}
										selectedId={selectedId}
										onHoverRow={onHoverRow}
										onOpenRow={onOpenRow}
										onMoreRow={onMoreRow}
										moreLabel={labels.hintMore}
										registerRef={registerRef}
									/>
								)
							: rows.map((row) => (
									<CommandMenuRow
										key={row.id}
										item={row}
										active={row.id === selectedId}
										suppressSelectionAnimation={false}
										onActivate={onOpenRow}
										onHover={onHoverRow}
										onMore={onMoreRow}
										moreLabel={labels.hintMore}
										registerRef={registerRef}
									/>
								))}
						{rows.length === 0 && (
							<div className="px-3 py-10 text-center text-[13px] text-muted-foreground">{labels.empty}</div>
						)}
					</div>
				)}
				{step === "menu" && (
					<div role="menu" aria-label={menuTitle} className={LIST_CLASS}>
						{menuItems.map((item) => (
							<MenuRow
								key={item.id}
								item={item}
								active={item.id === menuActiveId}
								onHover={onHoverMenuItem}
								onSelect={onSelectMenuItem}
								registerRef={registerRef}
							/>
						))}
					</div>
				)}
			</SplashStep>
		</SplashPanel>
	);
}
