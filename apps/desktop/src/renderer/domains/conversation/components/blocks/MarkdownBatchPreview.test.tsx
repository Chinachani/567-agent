// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MarkdownPreviewView } from "@vetta-org/theme-ui/activity";
import { MarkdownContent } from "@vetta-org/theme-ui/markdown";
import { readTableCells } from "@vetta-org/theme-ui/shared";
import { afterEach, expect, it, vi } from "vitest";
import { createMarkdownHostFixture } from "./markdown-host.fixture";
const props = {
	theme: "light" as const,
	labels: {
		copy: "Copy",
		copied: "Copied",
		copyTable: "Copy table",
		table: { expand: "Expand", close: "Close", pin: "Pin", unpin: "Unpin" },
	},
	getFileIconClass: () => "",
	onOpenFile: vi.fn(),
	onOpenUrl: vi.fn(),
};
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("coalesces long live replies without replaying their history, flushes on finish and drops stale updates on replacement", () => {
	vi.useFakeTimers();
	const intro = "First paragraph. ".repeat(150);
	const initial = intro + "\n\n" + "A".repeat(2200);
	const view = render(<MarkdownContent {...props} text={initial} isStreamingTail />);
	const first = view.container.querySelector("p");
	expect(first?.textContent).toContain("First paragraph");
	expect(view.container.querySelector(".streaming-chunk")).toBeNull();
	for (const suffix of ["B", "BC", "BCD"])
		view.rerender(<MarkdownContent {...props} text={initial + suffix} isStreamingTail />);
	expect(view.container.textContent).not.toContain("BCD");
	act(() => vi.advanceTimersByTime(150));
	expect(view.container.textContent).toContain("BCD");
	expect(view.container.querySelector("p")).toBe(first);
	view.rerender(<MarkdownContent {...props} text={initial + "BCDE"} isStreamingTail />);
	view.rerender(<MarkdownContent {...props} text={initial + "BCDEF"} />);
	expect(view.container.textContent).toContain("BCDEF");
	view.rerender(<MarkdownContent {...props} text={initial + "pending"} isStreamingTail />);
	view.rerender(<MarkdownContent {...props} text="Another session." isStreamingTail />);
	expect(view.container.textContent).toBe("Another session.");
	act(() => vi.advanceTimersByTime(1000));
	expect(view.container.textContent).toBe("Another session.");
});

it("renders safe README layout and nested Markdown without inserting untrusted attributes, frames or local files", async () => {
	const { host } = createMarkdownHostFixture();
	const open = vi.fn();
	const content = [
		'<p align="center" onclick="bad()" style="color:red"><a href="https://example.test/doc"><img src="https://example.test/logo.png" width="64" alt="Logo" onerror="bad()"></a></p>',
		"<details open><summary>Install</summary>",
		"**Steps** and <kbd>Esc</kbd><br>then finish.",
		"</details>",
		'<div><script>bad()</script><iframe src="https://example.test"></iframe><a href="javascript:bad()">Unsafe</a><img src="file:///tmp/private.png" alt="Blocked"></div>',
	].join("\n\n");
	const view = render(<MarkdownPreviewView host={host} theme="light" content={content} onOpenExternal={open} />);
	const image = await screen.findByRole("img", { name: "Logo" });
	expect(image.getAttribute("width")).toBe("64");
	expect(image.closest("p")?.style.textAlign).toBe("center");
	expect(screen.getByText("Steps").closest("details")?.open).toBe(true);
	expect(screen.getByText("Esc").tagName).toBe("KBD");
	expect(view.container.querySelector("script, iframe, [onerror], [onclick], [href^='javascript:']")).toBeNull();
	expect(screen.getByText(/Unsafe/).closest("a")).toBeNull();
	expect(host.resolveImage).toHaveBeenCalledTimes(1);
	fireEvent.click(image);
	expect(open).toHaveBeenCalledWith("https://example.test/doc");
	view.rerender(
		<MarkdownContent {...props} host={host} text={'Before <img src="https://example.test/hidden.png"> after'} />,
	);
	expect(view.container.querySelector("img")).toBeNull();
});

it("keeps table alignment and copies image labels instead of action buttons in preview", async () => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			disconnect() {}
		},
	);
	const { host } = createMarkdownHostFixture();
	render(
		<MarkdownPreviewView
			labels={props.labels}
			host={host}
			theme="light"
			onOpenExternal={vi.fn()}
			content={
				'<table><tr><th>Asset</th><th>Size</th></tr><tr><td><img src="https://example.test/chart.png" alt="Chart"></td><td align="right">24</td></tr></table>'
			}
		/>,
	);
	await screen.findByRole("img", { name: "Chart" });
	await waitFor(() => expect(screen.getByRole("button", { name: "Copy table" })).toBeTruthy());
	expect(screen.getByText("24").style.textAlign).toBe("right");
	expect(readTableCells(screen.getByRole("table") as HTMLTableElement)).toEqual([
		["Asset", "Size"],
		["Chart", "24"],
	]);
	fireEvent.click(screen.getByRole("button", { name: "Chart" }));
	expect(host.openImage).toHaveBeenCalledWith("https://example.test/chart.png", "Chart");
	fireEvent.click(screen.getAllByRole("button", { name: "Pin" })[1]);
	expect(screen.getByRole("button", { name: "Unpin" }).getAttribute("aria-pressed")).toBe("true");
	fireEvent.click(screen.getByRole("button", { name: "Unpin" }));
	fireEvent.click(screen.getByRole("button", { name: "Expand" }));
	expect(screen.getByRole("dialog").textContent).toContain("24");
	fireEvent.click(screen.getByRole("button", { name: "Close" }));
	expect(screen.queryByRole("dialog")).toBeNull();
});
