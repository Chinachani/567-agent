import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

/** Compare client-reported project paths without leaking sessions across projects. */
export function sameAgentPath(left: string, right: string): boolean {
	const first = normalizeAgentPath(left);
	const second = normalizeAgentPath(right);
	return first !== undefined && first === second;
}

/** Check a client-reported file path against the verified project directory. */
export function isAgentPathWithin(root: string, candidate: string): boolean {
	const normalizedRoot = normalizeAgentPath(root);
	if (!normalizedRoot) return false;
	const decodedCandidate = decodeAgentPath(candidate);
	if (!decodedCandidate) return false;
	const paths = pathRules(normalizedRoot);
	if (pathRules(decodedCandidate) === win32 && paths !== win32) return false;
	const absoluteCandidate = paths.isAbsolute(decodedCandidate)
		? decodedCandidate
		: paths.resolve(normalizedRoot, decodedCandidate);
	const normalizedCandidate = normalizeAgentPath(absoluteCandidate);
	if (!normalizedCandidate) return false;
	const prefix = normalizedRoot.endsWith("/") ? normalizedRoot : `${normalizedRoot}/`;
	return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(prefix);
}

function normalizeAgentPath(value: string): string | undefined {
	const path = decodeAgentPath(value);
	if (!path) return;
	const paths = pathRules(path);
	if (!paths.isAbsolute(path)) return;
	const normalized = paths === win32 ? paths.normalize(path).replaceAll("\\", "/") : paths.normalize(path);
	if (normalized === "/" || /^[a-z]:\/$/iu.test(normalized)) {
		return /^[a-z]:\/$/iu.test(normalized) ? normalized.toLowerCase() : normalized;
	}
	if (normalized.length > 1) {
		const trimmed = normalized.replace(/\/+$/u, "");
		return /^[a-z]:\//iu.test(trimmed) || trimmed.startsWith("//") ? trimmed.toLowerCase() : trimmed;
	}
	return normalized;
}

function decodeAgentPath(value: string): string | undefined {
	let path = value.trim();
	if (!path) return;
	if (/^file:/iu.test(path)) {
		try {
			const url = new URL(path);
			const windows = Boolean(url.hostname && url.hostname !== "localhost") || /^\/[a-z]:\//iu.test(url.pathname);
			path = fileURLToPath(url, { windows });
		} catch {
			return;
		}
	}
	return path;
}

function pathRules(path: string): typeof posix {
	return /^[a-z]:/iu.test(path) || path.startsWith("//") || path.startsWith("\\\\") ? win32 : posix;
}
