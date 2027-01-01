import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { getAgent567HomePath } from "@567agent/action-rpc";

const dataRoot = resolve(getAgent567HomePath());
const CACHED_IMAGE = /^image-cache\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\.(?:bmp|gif|ico|jpe?g|png|svg|webp)$/;
const AVATAR = /^agent-avatars\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:gif|jpe?g|png|webp)$/;

function dataFileName(path: string): string {
	const name = relative(dataRoot, path).split(sep).join("/");
	return process.platform === "win32" ? name.toLowerCase() : name;
}

export function isManagedImagePath(path: string): boolean {
	if (!isAbsolute(path)) return false;
	const name = dataFileName(path);
	return CACHED_IMAGE.test(name) || AVATAR.test(name);
}

/** The configured root may itself be a junction. Children must retain their exact layout. */
export async function canonicalDataFile(path: string): Promise<string> {
	const name = relative(dataRoot, path);
	if (name && !isAbsolute(name) && name !== ".." && !name.startsWith(`..${sep}`)) {
		const [root, file] = await Promise.all([realpath(dataRoot), realpath(path)]);
		if (relative(join(root, name), file) === "") return file;
	}
	throw new Error("Path is outside any previewable directory");
}
