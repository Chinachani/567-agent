// @vitest-environment jsdom

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createConversationAgentMessage, createConversationUserMessage } from "@shared/conversation";
import { MessageFeed, MessageFeedLayout } from "@vetta-org/theme-ui/chat";
import { Fragment, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MessageTimeline } from "./MessageTimeline";
import type { ChatConversationItem } from "./types";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		i18n: { language: "en-US" },
		t: (key: string, values?: Record<string, unknown>) => {
			const labels: Record<string, string> = {
				"messageList.navigation.title": "Questions",
				"messageList.navigation.count": `${values?.count}`,
				"messageList.navigation.open": "View questions",
				"messageList.navigation.close": "Close question list",
				"messageList.navigation.searchLabel": "Search questions",
				"messageList.navigation.searchPlaceholder": "Search questions",
				"messageList.navigation.noResults": "No matching questions",
				"messageList.navigation.jumpTo": `Jump to ${values?.preview}`,
				"messageList.navigation.emptyUser": "(No text)",
				"messageList.navigation.viewDay": `View ${values?.count} questions from ${values?.date}`,
				"messageList.navigation.dayDetails": `${values?.timeRange} · ${values?.count} questions`,
			};
			return labels[key] ?? key;
		},
	}),
}));

vi.mock("@shared/shortcuts", () => ({
	useShortcutScope: () => undefined,
}));

vi.mock("react-virtuoso", () => ({
	Virtuoso: ({
		data,
		itemContent,
		initialTopMostItemIndex,
		computeItemKey,
	}: {
		data: Array<{ item: { id: string } }>;
		itemContent: (index: number, entry: { item: { id: string } }) => ReactNode;
		initialTopMostItemIndex: number;
		computeItemKey: (index: number, entry: { item: { id: string } }) => string;
	}) => (
		<div data-testid="question-list" data-initial-item={data[initialTopMostItemIndex]?.item.id}>
			{data.map((entry, index) => (
				<Fragment key={computeItemKey(index, entry)}>{itemContent(index, entry)}</Fragment>
			))}
		</div>
	),
}));

function conversation(turns: number, timestampAt?: (index: number) => number | undefined): ChatConversationItem[] {
	return Array.from({ length: turns }).flatMap((_, index) => [
		createConversationUserMessage({
			id: `user-${index}`,
			text: index === 5 ? "Find the launch plan" : `Question ${index}`,
			timestamp: timestampAt?.(index),
		}),
		createConversationAgentMessage({ id: `assistant-${index}`, text: `Answer ${index}`, blocks: [] }),
	]);
}

describe("MessageTimeline", () => {
	it("stays hidden below the long-conversation threshold", () => {
		render(<MessageTimeline activeMessageIndex={0} messages={conversation(7)} onNavigate={vi.fn()} />);
		expect(screen.queryByRole("button", { name: "View questions" })).toBeNull();
	});

	it("keeps the question list closed until the outline is opened", () => {
		render(<MessageTimeline activeMessageIndex={0} messages={conversation(8)} onNavigate={vi.fn()} />);

		expect(screen.getByRole("button", { name: "View questions" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Jump to Question 0" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Question 0" })).toBeNull();
		expect(screen.queryByRole("searchbox", { name: "Search questions" })).toBeNull();
	});

	it("uses the message column's left gutter and keeps the outline usable as the gutter changes", async () => {
		let columnLeft = 148;
		const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
			this: HTMLElement,
		) {
			if (this.hasAttribute("data-message-feed-root")) return new DOMRect(100, 0, 800, 600);
			if (this.getAttribute("data-message-feed-layout-part") === "list") {
				return new DOMRect(columnLeft, 0, 800 - 2 * (columnLeft - 100), 600);
			}
			if (this.matches('nav[aria-label="View questions"]')) return new DOMRect(100, 0, 24, 24);
			return new DOMRect();
		});
		let resizeColumn: (() => void) | undefined;
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(private readonly onResize: () => void) {}
				observe(target: Element) {
					if (target.getAttribute("data-message-feed-layout-part") === "list") resizeColumn = this.onResize;
				}
				unobserve() {}
				disconnect() {}
			},
		);
		const user = userEvent.setup();
		const onNavigate = vi.fn();
		const messages = conversation(8);
		const feed = (withColumn: boolean) => (
			<MessageFeed.Root>
				<MessageFeedLayout.Frame>
					<MessageFeedLayout.Viewport>
						{withColumn && <MessageFeedLayout.List>Messages</MessageFeedLayout.List>}
					</MessageFeedLayout.Viewport>
					<MessageFeedLayout.LeftRail>
						<MessageFeedLayout.RailContent>
							<MessageTimeline activeMessageIndex={0} messages={messages} onNavigate={onNavigate} />
						</MessageFeedLayout.RailContent>
					</MessageFeedLayout.LeftRail>
				</MessageFeedLayout.Frame>
			</MessageFeed.Root>
		);
		try {
			const { rerender, unmount } = render(feed(false));
			const trigger = screen.getByRole("button", { name: "View questions" });
			const tickName = "Jump to Question 0";
			expect(screen.queryByRole("button", { name: tickName })).toBeNull();

			rerender(feed(true));
			await screen.findByRole("button", { name: tickName });
			await user.tab();
			await user.tab();
			expect(document.activeElement).toBe(screen.getByRole("button", { name: tickName }));

			columnLeft = 130;
			act(() => resizeColumn?.());
			expect(screen.queryByRole("button", { name: tickName })).toBeNull();
			expect(document.activeElement).toBe(trigger);
			await user.keyboard("{Enter}");
			const search = screen.getByRole("searchbox", { name: "Search questions" });
			await user.type(search, "Answer 5");
			await user.click(screen.getByRole("button", { name: "Find the launch plan Answer 5" }));
			expect(onNavigate).toHaveBeenCalledWith(11);

			columnLeft = 148;
			act(() => resizeColumn?.());
			expect(screen.getByRole("button", { name: tickName })).toBeTruthy();
			expect(screen.getByRole("searchbox", { name: "Search questions" })).toBe(search);
			expect((search as HTMLInputElement).value).toBe("Answer 5");

			rerender(feed(false));
			await waitFor(() => expect(screen.queryByRole("button", { name: tickName })).toBeNull());
			unmount();
		} finally {
			rect.mockRestore();
			vi.unstubAllGlobals();
		}
	});

	it("shows user questions rather than a turn-by-turn role list", async () => {
		render(<MessageTimeline activeMessageIndex={0} messages={conversation(8)} onNavigate={vi.fn()} />);
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "View questions" }));

		expect(screen.getByRole("button", { name: "Question 0" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Find the launch plan" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Answer 0" })).toBeNull();
		expect(screen.queryByText("Turn 1")).toBeNull();
	});

	it("filters by full conversation text and jumps to the matching message without closing", async () => {
		const onNavigate = vi.fn();
		render(<MessageTimeline activeMessageIndex={0} messages={conversation(8)} onNavigate={onNavigate} />);
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "View questions" }));
		await user.type(screen.getByRole("searchbox", { name: "Search questions" }), "Answer 5");

		const match = screen.getByRole("button", { name: "Find the launch plan Answer 5" });
		expect(match).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Question 1" })).toBeNull();

		await user.click(match);
		expect(onNavigate).toHaveBeenCalledWith(11);
		expect(screen.getByRole("searchbox", { name: "Search questions" })).toBeTruthy();
	});

	it("previews the question and its saved reply when a rail dot receives keyboard focus", async () => {
		const question =
			"请帮我检查登录页提交后白屏的问题，控制台会出现 hydration mismatch，并对照最近一次改动里表单校验、错误边界和路由守卫的先后顺序，给出可以落地的修复建议。";
		const messages = Array.from({ length: 8 }).flatMap((_, index) => [
			createConversationUserMessage({ id: `user-${index}`, text: index === 0 ? question : `Question ${index}` }),
			createConversationAgentMessage({ id: `assistant-${index}`, text: index === 0 ? "已找到登录后白屏的原因。" : `Answer ${index}`, blocks: [] }),
		]);
		render(<MessageTimeline activeMessageIndex={0} messages={messages} onNavigate={vi.fn()} />);
		const user = userEvent.setup();
		await user.tab();
		await user.tab();

		const preview = await screen.findByRole("tooltip");
		expect(preview.textContent).toContain("请帮我检查登录页提交后白屏的问题");
		expect(preview.textContent).toContain("已找到登录后白屏的原因。");
	});

	it("previews an unanswered question without borrowing another turn’s reply", async () => {
		render(<MessageTimeline activeMessageIndex={0} messages={conversation(8).filter(({ id }) => id !== "assistant-0")} onNavigate={vi.fn()} />);
		await userEvent.hover(screen.getByRole("button", { name: "Jump to Question 0" }));
		expect((await screen.findByRole("tooltip")).textContent).toBe("Question 0");
	});

	it("jumps from a rail tick without opening the outline list", async () => {
		const onNavigate = vi.fn();
		render(<MessageTimeline activeMessageIndex={0} messages={conversation(8)} onNavigate={onNavigate} />);

		await userEvent.click(screen.getByRole("button", { name: "Jump to Question 0" }));
		expect(onNavigate).toHaveBeenCalledWith(0);
		expect(screen.queryByRole("searchbox", { name: "Search questions" })).toBeNull();
	});

	it("closes the outline from the panel close button", async () => {
		render(<MessageTimeline activeMessageIndex={0} messages={conversation(8)} onNavigate={vi.fn()} />);
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "View questions" }));
		expect(screen.getByRole("searchbox", { name: "Search questions" })).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "Close question list" }));
		expect(screen.queryByRole("searchbox", { name: "Search questions" })).toBeNull();
	});

	it("closes the outline when clicking outside", async () => {
		render(
			<div>
				<button type="button">outside</button>
				<MessageTimeline activeMessageIndex={0} messages={conversation(8)} onNavigate={vi.fn()} />
			</div>,
		);
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "View questions" }));
		expect(screen.getByRole("searchbox", { name: "Search questions" })).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "outside" }));
		expect(screen.queryByRole("searchbox", { name: "Search questions" })).toBeNull();
	});

	it("groups a busy local date after midnight and opens the full outline at that date", async () => {
		const beforeMidnight = new Date(2026, 10, 3, 23, 55).getTime();
		const afterMidnight = new Date(2026, 10, 4, 0, 5).getTime();
		const messages = conversation(26, (index) => {
			if (index < 12) return beforeMidnight;
			return index < 25 ? afterMidnight : undefined;
		});
		const onNavigate = vi.fn();
		render(<MessageTimeline activeMessageIndex={30} messages={messages} onNavigate={onNavigate} />);
		const rail = within(screen.getByRole("navigation", { name: "View questions" }));
		const date = rail.getByRole("button", { name: "View 13 questions from Nov 4, 2026" });
		expect(rail.queryByRole("button", { name: /questions from Nov 3/ })).toBeNull();
		expect(rail.queryByRole("button", { name: "Jump to Question 15" })).toBeNull();
		expect(rail.getByRole("button", { name: "Jump to Question 25" })).toBeTruthy();
		expect(date.getAttribute("aria-current")).toBe("location");

		const user = userEvent.setup();
		await user.hover(date);
		const preview = await screen.findByRole("tooltip");
		expect(preview.textContent).toContain("Nov 4, 2026");
		expect(preview.textContent).toContain("12:05 AM · 13 questions");
		expect(preview.textContent).toContain("Question 12");
		expect(preview.textContent).not.toContain("Question 24");
		await user.click(date);
		const search = screen.getByRole("searchbox", { name: "Search questions" });
		expect(document.activeElement).toBe(search);
		expect(screen.getByRole("heading", { name: "Nov 4, 2026" })).toBeTruthy();
		expect(screen.getByTestId("question-list").getAttribute("data-initial-item")).toBe("turn-user-12");
		expect(onNavigate).not.toHaveBeenCalled();

		await user.type(search, "Answer 5");
		expect(screen.getByTestId("question-list").getAttribute("data-initial-item")).toBe("turn-user-5");
		await user.click(screen.getByRole("button", { name: /Find the launch plan Answer 5/ }));
		expect(onNavigate).toHaveBeenCalledWith(11);
		await user.clear(search);
		expect(screen.getByTestId("question-list").getAttribute("data-initial-item")).toBe("turn-user-15");
		await user.click(screen.getByRole("button", { name: "Close question list" }));
		expect(document.activeElement).toBe(date);
	});

	it("keeps recent questions reachable when a day first crosses the grouping threshold", async () => {
		const day = new Date(2026, 10, 4, 12).getTime();
		const onNavigate = vi.fn();
		const { rerender } = render(<MessageTimeline activeMessageIndex={22} messages={conversation(12, () => day)} onNavigate={onNavigate} />);
		const rail = within(screen.getByRole("navigation", { name: "View questions" }));
		expect(rail.queryByRole("button", { name: /questions from/ })).toBeNull();
		expect(rail.getAllByRole("button", { name: /^Jump to / })).toHaveLength(12);
		rerender(<MessageTimeline activeMessageIndex={24} messages={conversation(13, () => day)} onNavigate={onNavigate} />);
		expect(rail.getByRole("button", { name: "View 13 questions from Nov 4, 2026" })).toBeTruthy();
		for (const index of [10, 11, 12]) {
			expect(rail.getByRole("button", { name: "Jump to Question " + index })).toBeTruthy();
		}
		const latest = rail.getByRole("button", { name: "Jump to Question 12", current: "location" });
		await userEvent.setup().click(latest);
		expect(onNavigate).toHaveBeenCalledWith(24);
	});

	it("keeps the first, current and last questions reachable on a dense rail even without timestamps", () => {
		render(<MessageTimeline activeMessageIndex={86} messages={conversation(100)} onNavigate={vi.fn()} />);
		const rail = within(screen.getByRole("navigation", { name: "View questions" }));
		expect(rail.getAllByRole("button", { name: /^Jump to / }).length).toBeLessThanOrEqual(12);
		expect(rail.getByRole("button", { name: "Jump to Question 0" })).toBeTruthy();
		expect(rail.getByRole("button", { name: "Jump to Question 43", current: "location" })).toBeTruthy();
		expect(rail.getByRole("button", { name: "Jump to Question 99" })).toBeTruthy();
	});

	it("keeps an active, focused or opened date available without resizing a dense rail", async () => {
		const messages = conversation(13 * 19, (index) => new Date(2026, 10, 1 + Math.floor(index / 13), 12).getTime());
		const onNavigate = vi.fn();
		const { rerender } = render(<MessageTimeline activeMessageIndex={0} messages={messages} onNavigate={onNavigate} />);
		const rail = within(screen.getByRole("navigation", { name: "View questions" }));
		const label = "View 13 questions from Nov 3, 2026";
		const dateButtons = () => rail.getAllByRole("button", { name: /^View 13 questions/ });
		expect(rail.queryByRole("button", { name: label })).toBeNull();
		expect(dateButtons()).toHaveLength(9);
		expect(rail.getByRole("button", { name: "Jump to Question 246" })).toBeTruthy();

		rerender(<MessageTimeline activeMessageIndex={56} messages={messages} onNavigate={onNavigate} />);
		const date = rail.getByRole("button", { name: label, current: "location" });
		act(() => date.focus());

		rerender(<MessageTimeline activeMessageIndex={0} messages={messages} onNavigate={onNavigate} />);
		expect(document.activeElement).toBe(date);
		expect(dateButtons()).toHaveLength(9);

		const user = userEvent.setup();
		await user.keyboard("{Enter}");
		expect(screen.getByRole("heading", { name: "Nov 3, 2026" })).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "Close question list" }));
		expect(document.activeElement).toBe(date);
	});
});
