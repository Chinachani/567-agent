import { expect, it, vi } from "vitest";
import { hangUpPty } from "./local-pty-backend.js";
import { createTerminalEnvironment } from "./resolve-terminal-shell.js";

it("requests a single ConPTY close without queuing an unsupported Windows signal", () => {
	const kill = vi.fn();
	const destroy = vi.fn();
	hangUpPty({ kill, destroy }, "win32");
	expect(kill).toHaveBeenCalledExactlyOnceWith();
	expect(destroy).not.toHaveBeenCalled();
});

it("still closes the Unix PTY handle when sending SIGHUP fails", () => {
	const kill = vi.fn(() => {
		throw new Error("shell exited");
	});
	const destroy = vi.fn();
	hangUpPty({ kill, destroy }, "linux");
	expect(kill).toHaveBeenCalledExactlyOnceWith("SIGHUP");
	expect(destroy).toHaveBeenCalledOnce();
});

it("keeps the selected 567 data root for CLI commands but strips internal host settings", () => {
	const env = createTerminalEnvironment({
		AGENT567_HOME: "/data/567 Agent",
		AGENT567_REMOTE_PAIRING_TOKEN: "private",
		VETTA_DEBUG: "1",
		ELECTRON_RUN_AS_NODE: "1",
	});
	expect(env).toEqual({ AGENT567_HOME: "/data/567 Agent", TERM: "xterm-256color", COLORTERM: "truecolor" });
});
