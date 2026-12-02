// @vitest-environment jsdom
import { LiveThinkingView } from "@vetta-org/theme-ui/chat";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

describe("LiveThinkingView", () => {
	it("用 CSS grid 入场，而不是 motion 的 height:auto", () => {
		const { container } = render(<LiveThinkingView text="thinking..." />);
		const root = container.firstElementChild as HTMLElement | null;
		expect(root).not.toBeNull();
		expect(root?.className).toContain("grid");
		expect(root?.className).toContain("grid-rows-[0fr]");
		expect(root?.getAttribute("style") ?? "").not.toMatch(/height/i);
	});

	it("用平滑滚动跟随大段追加，用户上滑后保留位置，回到底部时继续跟随", async () => {
		vi.useFakeTimers();
		try {
			const view = render(<LiveThinkingView text="开始思考" />);
			const viewport = screen.getByTestId("live-thinking-viewport");
			let height = 100;
			let scrollTop = 0;
			Object.defineProperties(viewport, {
				clientHeight: { get: () => 100 },
				scrollHeight: { get: () => height },
				scrollTop: {
					get: () => scrollTop,
					set(value: number) {
						scrollTop = value;
						setTimeout(() => fireEvent.scroll(viewport), 0);
					},
				},
			});
			const animate = () => act(() => vi.runAllTimersAsync());
			height = 520;
			view.rerender(<LiveThinkingView text="大段追加" />);
			await act(() => vi.advanceTimersByTimeAsync(32));
			await animate();
			expect(scrollTop).toBe(420);
			scrollTop = 200;
			fireEvent.scroll(viewport);
			height = 680;
			view.rerender(<LiveThinkingView text="继续增加长段落" />);
			await animate();
			expect(scrollTop).toBe(200);
			scrollTop = 580;
			fireEvent.scroll(viewport);
			height = 750;
			view.rerender(<LiveThinkingView text="回到底部后的内容" />);
			await animate();
			expect(scrollTop).toBe(650);
		} finally {
			vi.useRealTimers();
		}
	});
});
