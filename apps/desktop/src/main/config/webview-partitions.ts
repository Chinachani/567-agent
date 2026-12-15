import { lstat, rename } from "node:fs/promises";
import { join } from "node:path";

/** Run under the instance lock, before any webview opens its Chromium databases. */
export async function migrateWebviewPartitions(sessionData: string, warn: (message: string) => void): Promise<void> {
	const root = join(sessionData, "Partitions");
	for (const suffix of ["browser", "ios-simulator"]) {
		const legacy = join(root, `vetta-${suffix}`);
		const current = join(root, `agent567-${suffix}`);
		try {
			if (!(await lstat(root)).isDirectory() || !(await lstat(legacy)).isDirectory()) continue;
			// Never merge two profiles or replace an existing target, even a dangling symlink.
			try {
				await lstat(current);
				continue;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
			await rename(legacy, current);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") warn(`Unable to migrate ${suffix} webview profile`);
		}
	}
}
