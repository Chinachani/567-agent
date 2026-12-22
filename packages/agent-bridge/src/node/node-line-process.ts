import { accessSync, constants, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { trackNodeProcessTree } from "@567agent/runtime-node/host";
import crossSpawn from "cross-spawn";
import type { AgentProcessSpec, LineProcess, LineProcessExit } from "../index.js";
import { agentCliFallbacks } from "./cli-discovery.js";

const MAX_LINE_BYTES = 8 * 1024 * 1024;

export class AgentExecutableNotFoundError extends Error {
	constructor(readonly command: string) {
		super(`Cannot find ${command} on PATH. Install the client and open a new terminal.`);
	}
}

export function spawnAgentLineProcess(
	spec: AgentProcessSpec,
	fallbackExecutables: readonly string[] = agentCliFallbacks(spec.command),
): LineProcess {
	const executable = resolveExecutable(spec.command, fallbackExecutables);
	const detached = process.platform !== "win32";
	const explicitPath = spec.env?.PATH ?? spec.env?.Path;
	const inheritedPath = process.env.PATH ?? process.env.Path ?? "";
	const childPath =
		explicitPath ??
		[dirname(executable), ...inheritedPath.split(delimiter)]
			.filter((entry, index, entries) => entry.length > 0 && entries.indexOf(entry) === index)
			.join(delimiter);
	const child = crossSpawn(executable, [...spec.args], {
		cwd: spec.cwd,
		env: { ...process.env, ...spec.env, PATH: childPath },
		detached,
		windowsHide: true,
		stdio: "pipe",
	});
	const { stdin, stdout, stderr } = child;
	if (!stdin || !stdout || !stderr) {
		child.kill();
		throw new Error("Could not open external agent stdio pipes");
	}
	const tree = trackNodeProcessTree(child, { detached });
	const lineListeners = new Set<(line: string) => void>();
	const exitListeners = new Set<(exit: LineProcessExit) => void>();
	let exit: LineProcessExit | undefined;
	let buffer = "";
	let bytes = 0;
	let stopping: Promise<void> | undefined;
	const stop = (force: boolean) => {
		stopping ??= (async () => {
			stdin.end();
			await tree.terminate({ force });
			stdin.destroy();
			stdout.destroy();
			stderr.destroy();
			child.unref();
			publishExit({ code: child.exitCode, signal: child.signalCode });
		})();
		return stopping;
	};
	const publishExit = (value: LineProcessExit) => {
		if (exit) return;
		exit = value;
		for (const listener of exitListeners) listener(value);
	};
	stdout.setEncoding("utf8");
	stdout.on("data", (chunk: string) => {
		if (exit) return;
		const lines = chunk.split("\n");
		for (const [index, line] of lines.entries()) {
			bytes += Buffer.byteLength(line);
			if (bytes > MAX_LINE_BYTES) {
				publishExit({ code: null, error: "External agent sent an oversized stdio frame" });
				void stop(true);
				return;
			}
			buffer += line;
			if (index === lines.length - 1) break;
			for (const listener of lineListeners) listener(buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer);
			buffer = "";
			bytes = 0;
		}
	});
	stderr.resume();
	child.on("error", (error) => {
		publishExit({ code: null, error: error.message });
	});
	stdin.on("error", (error) => {
		publishExit({ code: child.exitCode, error: error.message });
	});
	stdout.on("error", (error) => {
		publishExit({ code: child.exitCode, error: error.message });
	});
	child.on("close", (code, signal) => {
		publishExit({ code, signal });
	});
	return {
		async writeLine(line) {
			if (exit || !stdin.writable) throw new Error("External agent stdin is closed");
			await new Promise<void>((resolve, reject) => {
				stdin.write(`${line}\n`, (error) => {
					if (error) reject(error);
					else resolve();
				});
			});
		},
		onLine(listener) {
			lineListeners.add(listener);
			return () => {
				lineListeners.delete(listener);
			};
		},
		onExit(listener) {
			if (exit) {
				listener(exit);
				return () => {};
			}
			exitListeners.add(listener);
			return () => {
				exitListeners.delete(listener);
			};
		},
		close: () => stop(false),
		kill: () => stop(true),
	};
}

/** Resolve a CLI without starting it. Desktop callers use this for discovery. */
export function findAgentExecutable(
	command: string,
	fallbackExecutables: readonly string[] = agentCliFallbacks(command),
): string | undefined {
	try {
		return resolveExecutable(command, fallbackExecutables);
	} catch (error) {
		if (error instanceof AgentExecutableNotFoundError) return undefined;
		throw error;
	}
}

function resolveExecutable(command: string, fallbackExecutables: readonly string[]): string {
	const windows = process.platform === "win32";
	const names = windows ? [".exe", ".cmd", ".bat", ".com"].map((ext) => command + ext) : [command];
	if (isAbsolute(command)) {
		for (const candidate of windows ? [command, ...names] : [command]) {
			if (isExecutableFile(candidate, windows)) return candidate;
		}
	}
	for (const location of (process.env.PATH ?? "").split(delimiter)) {
		const directory = windows ? location.replace(/^"(.*)"$/u, "$1") : location;
		if (!isAbsolute(directory)) continue;
		for (const name of names) {
			const candidate = join(directory, name);
			if (isExecutableFile(candidate, windows)) return candidate;
		}
	}
	for (const candidate of fallbackExecutables) {
		if (isAbsolute(candidate) && isExecutableFile(candidate, windows)) return candidate;
	}
	throw new AgentExecutableNotFoundError(command);
}

function isExecutableFile(path: string, windows: boolean): boolean {
	try {
		accessSync(path, windows ? constants.F_OK : constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}
