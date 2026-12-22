import { isAbsolute, normalize, resolve } from "node:path";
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
	const absoluteCandidate = isAbsolute(decodedCandidate)
		? decodedCandidate
		: resolve(normalizedRoot, decodedCandidate);
	const normalizedCandidate = normalizeAgentPath(absoluteCandidate);
	if (!normalizedCandidate) return false;
	const prefix = normalizedRoot.endsWith("/") ? normalizedRoot : `${normalizedRoot}/`;
	return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(prefix);
}

function normalizeAgentPath(value: string): string | undefined {
	const path = decodeAgentPath(value);
	if (!path) return;
	if (!isAbsolute(path)) return;
	const normalized = normalize(path).replaceAll("\\", "/");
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
			path = fileURLToPath(path);
		} catch {
			return;
		}
	}
	return path;
}
