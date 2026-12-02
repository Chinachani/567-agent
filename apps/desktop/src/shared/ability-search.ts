export function normalizeAbilityKeyword(keyword: string): string {
	return keyword.trim().toLowerCase();
}

export function isShortAbilityKeyword(keyword: string): boolean {
	return /^[a-z0-9]{1,3}$/.test(keyword);
}

export function matchesAbilityNamePrefix(text: string, keyword: string): boolean {
	return text
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.some((word) => word.startsWith(keyword));
}
