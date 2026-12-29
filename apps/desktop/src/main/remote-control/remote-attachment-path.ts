import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { extname, join } from "node:path";
import { isSshProjectUri } from "@567agent/ssh-transport/project-uri";

/** Leave space for the random prefix on filesystems with a 255-byte name limit. */
export function remoteAttachmentName(fileName: string): string {
	const safe =
		fileName
			.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
			.trim()
			.replace(/[. ]+$/, "") || "attachment";
	const extension = extname(safe);
	const suffix = Buffer.byteLength(extension) <= 32 ? extension : "";
	let budget = 210 - Buffer.byteLength(suffix);
	let stem = "";
	for (const character of safe.slice(0, safe.length - suffix.length)) {
		budget -= Buffer.byteLength(character);
		if (budget < 0) break;
		stem += character;
	}
	return `${randomUUID()}-${stem}${suffix}`;
}

export async function localAttachmentDirectory(cwd: string): Promise<string> {
	if (isSshProjectUri(cwd)) throw new Error("Large uploads require a local desktop session");
	let directory = await realpath(cwd);
	for (const segment of [".567agent", "remote-attachments"]) {
		directory = join(directory, segment);
		await mkdir(directory, { recursive: true, mode: 0o700 });
		const info = await lstat(directory);
		if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(directory)) !== directory)
			throw new Error("Invalid attachment directory");
	}
	return directory;
}
