import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Select one file per setting so an old credential file cannot override a replacement.
export function desktopReleaseConfig(configDir, fileName) {
	const current = join(configDir, "567-agent", fileName);
	const legacy = join(configDir, "vetta", fileName);
	return existsSync(current) || !existsSync(legacy) ? current : legacy;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	console.log(desktopReleaseConfig(process.argv[2], process.argv[3]));
}
