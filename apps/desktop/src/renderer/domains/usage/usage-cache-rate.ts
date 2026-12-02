import type { LocalUsageRow } from "@/shared/local-usage-log";

const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

export function getCacheHitParts({ input, cacheRead, cacheWrite = 0 }: LocalUsageRow) {
	if (input === undefined || cacheRead === undefined) return null;
	if (![input, cacheRead, cacheWrite].every((count) => Number.isFinite(count) && count >= 0)) return null;
	const prompt = input + cacheRead + cacheWrite;
	return prompt > 0 && Number.isFinite(prompt) ? { read: cacheRead, prompt } : null;
}

export function formatCallCacheHitRate(parts: ReturnType<typeof getCacheHitParts>): string {
	if (!parts) return "—";
	const rate = parts.read / parts.prompt;
	if (rate > 0 && rate < 0.001) return `<${percent.format(0.001)}`;
	if (rate < 1 && rate > 0.999) return `>${percent.format(0.999)}`;
	return percent.format(rate);
}
