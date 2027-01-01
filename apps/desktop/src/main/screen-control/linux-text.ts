import { execFile } from "node:child_process";
import helper from "./linux-text.py?raw";
import { inspectWindowsField } from "./screen-elements.js";

export type ScreenTextTarget = { mode: "blocked" } | { mode: "editable" | "latin" | "native"; token: string };

function invoke(request: object, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	return new Promise((resolve) => {
		const child = execFile(
			"/usr/bin/python3",
			["-I", "-c", helper],
			{ signal, timeout: 1500, maxBuffer: 4096, encoding: "utf8" },
			(error, output) => resolve(error ? "unavailable" : output.trim()),
		);
		// Keep approved text out of the command line and child process diagnostics.
		child.stdin?.on("error", () => child.kill());
		child.stdin?.end(`${JSON.stringify(request)}\n`);
	});
}

export async function inspectTextTarget(
	focus: string,
	wayland: boolean,
	signal: AbortSignal,
	inserted = 0,
): Promise<ScreenTextTarget> {
	if (process.platform === "win32") {
		const token = await inspectWindowsField(focus, inserted, signal);
		return token ? { mode: "native", token } : { mode: "blocked" };
	}
	if (process.platform !== "linux") return { mode: "blocked" };
	const result = await invoke({ focus, wayland, inserted }, signal);
	if (/^[a-f0-9]{64}$/.test(result)) return { mode: "editable", token: result };
	if (/^latin:[a-f0-9]{64}$/.test(result)) return { mode: "latin", token: result.slice(6) };
	return { mode: "blocked" };
}

export async function insertScreenText(
	focus: string,
	wayland: boolean,
	target: string,
	text: string,
	signal: AbortSignal,
): Promise<boolean> {
	const result = await invoke({ focus, wayland, target, text }, signal);
	if (result === "sent") return true;
	if (result === "blocked") return false;
	throw new Error("Unverified screen text delivery");
}
