import { isAbsolute, relative, sep } from "node:path";
import { isSshProjectUri, parseProjectLocation } from "@567agent/ssh-transport";
import { assertFilesystemRealPathWithinProject } from "./filesystem-service.js";
import { resolveRemoteProjectPath } from "./remote-filesystem.js";

export function withinTree(root: string, path: string): boolean {
	const base = parseProjectLocation(root);
	const candidate = parseProjectLocation(path);
	if (base.kind === "ssh") {
		if (candidate.kind !== "ssh" || base.hostId !== candidate.hostId) return false;
		const target = candidate.remotePath;
		if (target.split("/").some((part) => part === "." || part === "..")) return false;
		return target === base.remotePath || target.startsWith(base.remotePath === "/" ? "/" : `${base.remotePath}/`);
	}
	if (candidate.kind !== "local" || !isAbsolute(root) || !isAbsolute(path)) return false;
	const rel = relative(root, path);
	return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

/** Check both the spelling and the real target, even if a second project is also authorized. */
export async function resolveTreeScope(root: string) {
	const resolve = isSshProjectUri(root) ? resolveRemoteProjectPath : assertFilesystemRealPathWithinProject;
	const canonicalRoot = await resolve(root);
	return async (path: string): Promise<string> => {
		if (!withinTree(root, path)) throw new Error("Invalid tree path");
		const canonical = await resolve(path);
		if (!withinTree(canonicalRoot, canonical)) throw new Error("Invalid tree path");
		return canonical;
	};
}
