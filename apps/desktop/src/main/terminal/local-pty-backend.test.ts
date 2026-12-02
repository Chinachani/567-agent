import { expect, it, vi } from "vitest";
import { hangUpPty } from "./local-pty-backend.js";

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
