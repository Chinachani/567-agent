import { z } from "zod";

const tokenCount = z.number().int().nonnegative().optional().catch(undefined);

export const agentTurnUsageSchema = z.object({
	inputTokens: tokenCount,
	outputTokens: tokenCount,
	cachedReadTokens: tokenCount,
	cachedWriteTokens: tokenCount,
	thoughtTokens: tokenCount,
	totalTokens: tokenCount,
});

/** Counts reported by the client. Input and output may already include other counts. */
export type AgentTurnUsage = z.infer<typeof agentTurnUsageSchema>;

export function parseAgentTurnUsage(value: unknown): AgentTurnUsage | undefined {
	const result = agentTurnUsageSchema.safeParse(value);
	if (result.success && Object.values(result.data).some((count) => count !== undefined)) return result.data;
}
