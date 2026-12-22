import { statSync } from "node:fs";
import {
	resolveWindowsDataLayoutForProcess,
	WINDOWS_DATA_ROOT_ENV,
	WINDOWS_ELECTRON_USER_DATA_ENV,
	WINDOWS_UPDATE_STORE_ENV,
	WINDOWS_UPDATER_CACHE_ENV,
} from "./windows-data-layout.js";

export function initializeWindowsDataEnvironment(
	environment: NodeJS.ProcessEnv = process.env,
	readRegisteredRoot?: () => string | null,
): void {
	const selectedRoot = environment[WINDOWS_DATA_ROOT_ENV]?.trim() || readRegisteredRoot?.() || null;
	if (!selectedRoot) return;
	const layout = resolveWindowsDataLayoutForProcess(environment, readRegisteredRoot);
	if (!statSync(selectedRoot).isDirectory())
		throw new Error(`The saved 567 Agent data folder is unavailable: ${layout.dataRoot}`);
	const dataRoot = layout.dataRoot ?? selectedRoot;
	environment[WINDOWS_DATA_ROOT_ENV] = dataRoot;
	environment.AGENT567_HOME ||= dataRoot;
	environment[WINDOWS_ELECTRON_USER_DATA_ENV] ||= layout.userData;
	environment[WINDOWS_UPDATE_STORE_ENV] ||= layout.updateStore;
	environment[WINDOWS_UPDATER_CACHE_ENV] ||= layout.updaterCache;
}
