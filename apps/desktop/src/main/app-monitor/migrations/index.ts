import { getAgent567HomePath } from "@567agent/action-rpc";
import { runFileMigrations } from "@567agent/toolkit/file-migrations";
import { appMonitorFileMigration000To1 } from "./000_to_1.js";
import { appMonitorFileMigration001To2 } from "./001_to_2.js";

const APP_MONITOR_FILE_MIGRATIONS = [appMonitorFileMigration000To1, appMonitorFileMigration001To2] as const;

interface AppMonitorMigrationLogger {
	info?: (...args: unknown[]) => void;
	warn?: (...args: unknown[]) => void;
}

export async function runAppMonitorFileMigrations(logger: AppMonitorMigrationLogger): Promise<void> {
	const result = await runFileMigrations({
		logger,
		migrations: APP_MONITOR_FILE_MIGRATIONS,
		root: getAgent567HomePath(),
		statePath: "app-monitor/.migrations.json",
	});
	if (result.applied.length > 0) {
		logger.info?.(
			`Migrated app monitor files to v${result.currentVersion}: ${result.applied.map((entry) => entry.id).join(", ")}`,
		);
	}
}
