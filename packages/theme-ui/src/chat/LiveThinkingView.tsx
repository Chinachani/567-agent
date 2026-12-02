import type { CSSProperties, JSX } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

/** 卡片内滚动窗口高度（px）。用户可以手动查看完整思考内容。 */
const VIEWPORT_HEIGHT = 168;
/** 上下渐隐高度（px）。 */
const FADE_SIZE = 16;
/** 每帧向目标位置逼近的比例，越小拖尾越长。 */
const SCROLL_EASING = 0.14;

function prefersReducedMotion(): boolean {
	return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 思考文本追加时追随底部，用户手动上滑后暂停，回到底部后恢复追随。 */
function useTrailingScrollToBottom(el: HTMLDivElement | null, text: string): boolean {
	const [overflowing, setOverflowing] = useState(false);
	const [followTail, setFollowTail] = useState(true);
	const programmaticTop = useRef<number | undefined>(undefined);

	useEffect(() => {
		if (!el) {
			setOverflowing(false);
			setFollowTail(true);
			return;
		}

		const updateOverflow = (): void => {
			const target = Math.max(0, el.scrollHeight - el.clientHeight);
			setOverflowing(target > 1);
			if (el.scrollTop === programmaticTop.current) return;
			programmaticTop.current = undefined;
			setFollowTail(target - el.scrollTop <= FADE_SIZE + 8);
		};
		updateOverflow();
		el.addEventListener("scroll", updateOverflow, { passive: true });
		return () => {
			el.removeEventListener("scroll", updateOverflow);
			programmaticTop.current = undefined;
		};
	}, [el]);

	useEffect(() => {
		if (!el) return;
		let frame = 0;
		const setTop = (top: number) => {
			el.scrollTop = top;
			programmaticTop.current = el.scrollTop;
		};
		const step = (): void => {
			const target = Math.max(0, el.scrollHeight - el.clientHeight);
			const delta = target - el.scrollTop;
			if (Math.abs(delta) <= 1 || prefersReducedMotion()) {
				setTop(target);
				return;
			}
			const before = el.scrollTop;
			setTop(before + delta * SCROLL_EASING);
			if (el.scrollTop === before) {
				setTop(target);
				return;
			}
			frame = requestAnimationFrame(step);
		};
		const update = () => {
			setOverflowing(el.scrollHeight - el.clientHeight > 1);
			cancelAnimationFrame(frame);
			if (followTail) frame = requestAnimationFrame(step);
		};
		const resize = typeof ResizeObserver === "function" ? new ResizeObserver(update) : undefined;
		resize?.observe(el);
		if (el.firstElementChild) resize?.observe(el.firstElementChild);
		update();
		return () => {
			resize?.disconnect();
			cancelAnimationFrame(frame);
		};
	}, [el, followTail, text]);

	return overflowing;
}

export interface LiveThinkingViewProps {
	/** 正在追加的思考正文。 */
	readonly text: string;
}

/**
 * 正在进行中的思考卡片：渲染在该 thinking block 原本所在的位置（可能在某个阶段组内），
 * 正文在卡片内的固定高度窗口里随流式内容缓动上滚、上下边缘渐隐。思考结束后由宿主
 * 换回原位的折叠条。
 *
 * 入场用 CSS `grid-template-rows` 过渡，避免 motion 的 `height: auto` 每帧写内联高度、
 * 再触发消息列表 ResizeObserver。
 */
export function LiveThinkingView({ text }: LiveThinkingViewProps): JSX.Element {
	const [el, setEl] = useState<HTMLDivElement | null>(null);
	const [expanded, setExpanded] = useState(false);
	const setRef = useCallback((node: HTMLDivElement | null) => setEl(node), []);
	const overflowing = useTrailingScrollToBottom(el, text);

	useEffect(() => {
		const frame = requestAnimationFrame(() => setExpanded(true));
		return () => cancelAnimationFrame(frame);
	}, []);

	const maskImage = overflowing
		? `linear-gradient(to bottom, transparent 0, black ${FADE_SIZE}px, black calc(100% - ${FADE_SIZE}px), transparent 100%)`
		: undefined;
	const viewportStyle: CSSProperties = {
		maxHeight: `min(${VIEWPORT_HEIGHT}px, 40vh)`,
		...(maskImage ? { WebkitMaskImage: maskImage, maskImage } : undefined),
	};

	return (
		<div
			className={`grid overflow-hidden pt-1 transition-[grid-template-rows,opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
				expanded ? "grid-rows-[1fr] translate-y-0 opacity-100" : "grid-rows-[0fr] translate-y-2 opacity-0"
			}`}
		>
			<div className="min-h-0 overflow-hidden">
				<div
					ref={setRef}
					data-testid="live-thinking-viewport"
					tabIndex={0}
					className="min-w-0 max-w-full overflow-y-auto overscroll-contain rounded-xl bg-muted/25 px-3 py-2 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
					style={viewportStyle}
				>
					<div className="whitespace-pre-wrap [overflow-wrap:anywhere] text-[12px] leading-[1.6] text-muted-foreground">
						{text}
					</div>
				</div>
			</div>
		</div>
	);
}
