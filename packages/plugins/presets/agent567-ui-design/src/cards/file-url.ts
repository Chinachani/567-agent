/** Map an absolute local path to the privileged agent567-file:// scheme (ADR-0027). */
export function toAgent567FileUrl(path: string): string {
	const normalized = path.replaceAll("\\", "/");
	const prefix = normalized.startsWith("/") ? "" : "/";
	return `agent567-file://local${prefix}${encodeURI(normalized)}`;
}
