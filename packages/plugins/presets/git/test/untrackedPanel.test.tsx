// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitPanel } from "../src/components/GitPanel";
import { GitTurnCard } from "../src/components/GitTurnCard";
import { useChangeActions } from "../src/components/useChangeActions";
import { parseStatus } from "../src/git/parseStatus";
import { emitTurnPhase, setGitCommand, setTurnBaseline, setTurnDelta } from "../src/git/runtime";

vi.mock("@vetta-org/plugin-sdk", () => ({
	useTranslation: () => ({ t: (key: string) => key, locale: "en" }),
	useActivityTab: () => ({ cwd: "/repo" }),
	useActiveConversation: () => ({ cwd: "/repo" }),
	readJsonFile: vi.fn(),
	writeJsonFile: vi.fn(),
}));

// Radix resolves a different React copy in the workspace. Keep closed overlays out of jsdom.
vi.mock("@vetta-org/ui", async (importOriginal) => {
	const ui = await importOriginal<typeof import("@vetta-org/ui")>();
	const childrenOnly = ({ children }: { children: ReactNode }) => children;
	return {
		...ui,
		Dialog: () => null,
		DropdownMenu: childrenOnly,
		DropdownMenuTrigger: childrenOnly,
		DropdownMenuContent: () => null,
	};
});

const large = Array.from({ length: 1001 }, (_, i) => "? deps/" + i + "\0").join("");
const staged = "1 M. N... 100644 100644 100644 aaaaaaa bbbbbbb main.ts\0";
const commands: string[][] = [];
let fullStatus: string;
let compactStatus: string;

beforeEach(() => {
	commands.length = 0;
	fullStatus = large;
	compactStatus = "? deps/\0";
	setGitCommand({
		appIcon: vi.fn(),
		spawn: vi.fn(),
		run: async (_file, args = []) => {
			commands.push(args);
			let stdout = "";
			if (args[0] === "rev-parse") stdout = "/repo\n";
			if (args.includes("status")) stdout = args.includes("--untracked-files=normal") ? compactStatus : fullStatus;
			return { exitCode: 0, stdout, stderr: "" };
		},
	});
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 600));
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
});

afterEach(() => {
	cleanup();
	setTurnBaseline("/repo", null);
	setTurnDelta("/repo", null);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("untracked folder summaries", () => {
	it("keeps a folder-only panel read-only, then restores individual diffs and shortcuts after refresh", async () => {
		render(<GitPanel />);
		const folder = await screen.findByText("deps/");
		expect(screen.getByText("1+")).toBeTruthy();
		fireEvent.click(folder);
		fireEvent.contextMenu(folder);
		expect(screen.queryByText("menu.discard")).toBeNull();
		expect(screen.queryByTitle("action.stageAll")).toBeNull();
		const input = screen.getByRole("textbox");
		fireEvent.change(input, { target: { value: "message" } });
		fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
		expect(screen.getByTitle("commit.stageFirst").hasAttribute("disabled")).toBe(true);
		expect(screen.getByTitle("ai.generateHint").hasAttribute("disabled")).toBe(true);
		expect(screen.getByText("diff.selectPrompt")).toBeTruthy();
		fullStatus = "? deps/one.txt\0";
		fireEvent.click(screen.getByTitle("action.refresh"));
		await screen.findByTitle("action.stageAll");
		await waitFor(() => expect(commands).toContainEqual(["diff", "--no-index", "--", "/dev/null", "deps/one.txt"]));
		expect(screen.queryByText("status.untrackedFolders")).toBeNull();
		expect(screen.getByText("commit.stageAllAndCommit")).toBeTruthy();
		expect(commands.flat()).not.toContain("deps/");
		expect(commands.flat()).not.toContain("ls-files");
		expect(commands.flat()).not.toContain("add");
		expect(commands.flat()).not.toContain("commit");
	});

	it("commits only the existing index when a folder is folded", async () => {
		compactStatus = staged + "? deps/\0? visible.txt\0";
		render(<GitPanel />);
		await screen.findByText("deps/");
		expect(screen.queryByTitle("action.stageAll")).toBeNull();
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "staged only" } });
		fireEvent.click(screen.getByText("commit.action"));
		await waitFor(() => expect(commands).toContainEqual(["commit", "-m", "staged only"]));
		expect(commands.flat()).not.toContain("add");
		expect(commands.flat()).not.toContain("deps/");
	});

	it("allows staging the visible file beside a folded directory", async () => {
		const groups = parseStatus("? deps/\0? visible.txt\0");
		const { result } = renderHook(() => useChangeActions("/repo", groups));
		fullStatus = "? visible.txt\0";
		await act(async () => result.current.handlers.onStage({ section: "unstaged", paths: ["visible.txt"] }));
		expect(commands).toEqual([
			["--literal-pathspecs", "status", "--porcelain=v2", "-z", "--untracked-files=all", "--", "visible.txt"],
			["--literal-pathspecs", "add", "--", "visible.txt"],
		]);
	});

	it("expires discard confirmation when the selected file disappears into a folder", async () => {
		const { result, rerender } = renderHook((groups) => useChangeActions("/repo", groups), {
			initialProps: parseStatus("? deps/one.txt\0"),
		});
		await act(async () => result.current.handlers.onDiscard({ section: "unstaged", paths: ["deps/one.txt"] }));
		expect(result.current.pendingDiscard?.untracked).toEqual(["deps/one.txt"]);
		rerender(parseStatus("? deps/\0? visible.txt\0"));
		await act(async () => {
			result.current.confirmDiscard();
			result.current.stageAllFiles();
			result.current.handlers.onStage({ section: "unstaged", paths: ["visible.txt", "deps/"] });
			result.current.handlers.onDiscard({ section: "unstaged", paths: ["deps/"] });
		});
		expect(result.current.pendingDiscard).toBeNull();
		expect(commands).toEqual([]);
	});

	it("keeps directory summaries out of the turn card and its per-file stats", async () => {
		setTurnBaseline("/repo", parseStatus(""));
		compactStatus = "? deps/\0? visible.txt\0";
		render(<GitTurnCard />);
		act(() => emitTurnPhase("end"));
		await screen.findByText("visible.txt");
		expect(screen.queryByText("deps/")).toBeNull();
		expect(commands.filter((args) => args.includes("--no-index"))).toEqual([
			["diff", "--no-index", "--numstat", "--", "/dev/null", "visible.txt"],
		]);
	});
});
