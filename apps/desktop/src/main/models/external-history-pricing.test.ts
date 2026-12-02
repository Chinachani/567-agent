import type { AgentHistoryMessage, AgentSessionHistory } from "@567agent/agent-bridge";
import { describe, expect, it } from "vitest";
import { addExternalHistoryEstimates } from "./external-history-pricing.js";

const emptyCatalog = { version: 7, fetchedAt: "", providers: {} };
const base: AgentHistoryMessage = {
	role: "assistant",
	text: "test reply",
	model: "gpt-5.3-codex",
	usage: { inputTokens: 1_000, cachedReadTokens: 800, outputTokens: 500, thoughtTokens: 300 },
};
const history = (messages: AgentHistoryMessage[]): AgentSessionHistory => ({
	externalSessionId: "test",
	cwd: "/test",
	modelProvider: "openai",
	messages,
	truncated: false,
});

describe("external history pricing", () => {
	it("uses offline exact-model base rates and avoids double counting cache reads or reasoning", () => {
		const [message] = addExternalHistoryEstimates("codex", history([base]), emptyCatalog).messages;
		expect(message.offlineEstimateUsd).toBeCloseTo((200 * 1.75 + 800 * 0.175 + 500 * 14) / 1_000_000, 10);
	});

	it("preserves external cost and leaves unknown, mismatched and incomplete usage unpriced", () => {
		const originals = [
			{ ...base, modelProvider: "custom-proxy" },
			{ ...base, model: "gpt-5.3-codex-unknown" },
			{ ...base, usage: { inputTokens: 1, outputTokens: 1 } },
			{ ...base, estimatedCostUsd: 0.009 },
		];
		expect(addExternalHistoryEstimates("codex", history(originals), emptyCatalog).messages).toEqual(originals);
		expect(addExternalHistoryEstimates("opencode", history([base]), emptyCatalog).messages).toEqual([base]);
	});
});
