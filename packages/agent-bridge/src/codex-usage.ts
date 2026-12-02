import { record } from "./process.js";
import { type AgentTurnUsage, parseAgentTurnUsage } from "./usage.js";

/** Codex input includes cached input, and output includes reasoning tokens. */
export function readCodexUsage(value: unknown): AgentTurnUsage | undefined {
	const fields = record(value);
	return parseAgentTurnUsage({
		inputTokens: fields.inputTokens ?? fields.input_tokens,
		outputTokens: fields.outputTokens ?? fields.output_tokens,
		cachedReadTokens: fields.cachedInputTokens ?? fields.cached_input_tokens,
		cachedWriteTokens: fields.cacheWriteInputTokens ?? fields.cache_write_input_tokens,
		thoughtTokens: fields.reasoningOutputTokens ?? fields.reasoning_output_tokens,
		totalTokens: fields.totalTokens ?? fields.total_tokens,
	});
}

function sumCount(left: number | undefined, right: number | undefined): number | undefined {
	if (left === undefined || right === undefined) return undefined;
	const total = left + right;
	return Number.isSafeInteger(total) ? total : undefined;
}

export function addCodexUsage(current: AgentTurnUsage | undefined, next: AgentTurnUsage): AgentTurnUsage {
	if (!current) return next;
	return {
		inputTokens: sumCount(current.inputTokens, next.inputTokens),
		outputTokens: sumCount(current.outputTokens, next.outputTokens),
		cachedReadTokens: sumCount(current.cachedReadTokens, next.cachedReadTokens),
		cachedWriteTokens: sumCount(current.cachedWriteTokens, next.cachedWriteTokens),
		thoughtTokens: sumCount(current.thoughtTokens, next.thoughtTokens),
		totalTokens: sumCount(current.totalTokens, next.totalTokens),
	};
}

export class CodexUsageCounter {
	private readonly seenTotals = new Set<string>();
	private highWaterTotal = 0;
	usage: AgentTurnUsage | undefined;
	incomplete = false;

	/** Use the request delta. The running total also includes other turns and can be repeated by Codex. */
	update(lastValue: unknown, totalValue: unknown): void {
		const last = readCodexUsage(lastValue);
		const total = readCodexUsage(totalValue);
		if (!last || !total) {
			this.incomplete = true;
			return;
		}
		// Legacy context compaction can report context size in last.totalTokens without a model charge.
		if (last.inputTokens === 0 && last.outputTokens === 0 && (last.totalTokens ?? 0) > 0) {
			this.incomplete = true;
			return;
		}
		const identity = JSON.stringify(total);
		if (this.seenTotals.has(identity)) return;
		if (total.totalTokens !== undefined) {
			if (total.totalTokens < this.highWaterTotal) this.incomplete = true;
			this.highWaterTotal = Math.max(this.highWaterTotal, total.totalTokens);
		}
		this.seenTotals.add(identity);
		this.usage = addCodexUsage(this.usage, last);
	}
}
