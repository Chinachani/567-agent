import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HISTORY_FILE = "gpu-crash-history.json";
// Driver crashes can be separated by long sessions. Protect subsequent launches
// for one day, then allow hardware acceleration to recover automatically.
const WINDOW_MS = 24 * 60 * 60 * 1000;
const FALLBACK_THRESHOLD = 2;

export function shouldDisableLinuxGpu(userDataPath: string, environment = process.env, now = Date.now()): boolean {
	return environment.AGENT567_ENABLE_GPU !== "1" || shouldUseLinuxSoftwareRendering(userDataPath, now);
}

export function shouldUseLinuxSoftwareRendering(userDataPath: string, now = Date.now()): boolean {
	return readRecentCrashes(userDataPath, now).length >= FALLBACK_THRESHOLD;
}

export function recordLinuxGpuCrash(userDataPath: string, now = Date.now()): number {
	const history = [...readRecentCrashes(userDataPath, now), now].slice(-FALLBACK_THRESHOLD);
	const file = join(userDataPath, HISTORY_FILE);
	const temporary = `${file}.${process.pid}.tmp`;
	writeFileSync(temporary, JSON.stringify(history), { encoding: "utf8", mode: 0o600 });
	renameSync(temporary, file);
	return history.length;
}

function readRecentCrashes(userDataPath: string, now: number): number[] {
	const file = join(userDataPath, HISTORY_FILE);
	if (!existsSync(file)) return [];
	try {
		const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(value): value is number =>
				typeof value === "number" && Number.isFinite(value) && value <= now && now - value <= WINDOW_MS,
		);
	} catch {
		return [];
	}
}
