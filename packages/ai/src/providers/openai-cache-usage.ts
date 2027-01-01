/** OpenAI input counts already include the cached portion. A reported zero is a real miss. */
export function reportedCacheRead(usage: object, inputTokens: number, detail: unknown): number | undefined {
	const cached =
		detail ??
		("cached_tokens" in usage ? usage.cached_tokens : undefined) ??
		("prompt_cache_hit_tokens" in usage ? usage.prompt_cache_hit_tokens : undefined);
	if (typeof cached === "number" && Number.isSafeInteger(cached) && cached >= 0 && cached <= inputTokens)
		return cached;
	return undefined;
}
