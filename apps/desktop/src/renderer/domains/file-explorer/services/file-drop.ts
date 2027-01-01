import { pathDirname } from "@shared/lib/utils";

function normalizePath(value: string): string {
	if (value.startsWith("ssh://")) return value.replace(/\/+$/, "");
	const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "");
	return /^[A-Za-z]:(?:\/|$)/.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function isProjectInternalDrop(paths: readonly string[], rootDirectory: string): boolean {
	if (paths.length === 0) return false;
	const root = normalizePath(rootDirectory);
	if (!root && rootDirectory !== "/") return false;
	return paths.every((path) => {
		const candidate = normalizePath(path);
		return candidate === root || candidate.startsWith(`${root}/`);
	});
}

/** A selected directory already includes its selected descendants. Never flatten them on drop. */
export function movablePaths(paths: readonly string[], destination: string, root: string): string[] {
	if (!isProjectInternalDrop([...paths, destination], root)) return [];
	const unique = new Map(paths.map((path) => [normalizePath(path), path]));
	const target = normalizePath(destination);
	return [...unique]
		.filter(([key, source]) => {
			if (key === normalizePath(root) || target === key || target.startsWith(`${key}/`)) return false;
			if (normalizePath(pathDirname(source)) === target) return false;
			return ![...unique.keys()].some((other) => key.startsWith(`${other}/`));
		})
		.map(([, source]) => source);
}
