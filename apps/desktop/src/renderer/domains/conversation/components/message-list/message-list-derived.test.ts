import { createConversationAgentMessage, createConversationUserMessage } from "@shared/conversation";
import { modelLabels } from "@shared/lib/model-labels";
import { describe, expect, it } from "vitest";
import { collectAgentUsages, collectModelSwitchLabels, userModelSwitchFingerprint } from "./message-list-derived";

describe("message-list-derived", () => {
	it("identifies the provider on a model switch even when both models have the same name and ID", () => {
		const models = [
			{ key: "a/chat", provider: "a", modelId: "chat", displayName: "Writer" },
			{ key: "b/chat", provider: "b", modelId: "chat", displayName: "Writer" },
			{ key: "b/fast", provider: "b", modelId: "fast", displayName: "Fast" },
		];
		const messages = models.map(({ key, provider, modelId }) =>
			createConversationUserMessage({ id: key, text: "hi", model: { provider, id: modelId } }),
		);
		const names = modelLabels(models, (provider) => (provider === "a" ? "Local" : "Cloud"));
		expect(collectModelSwitchLabels(messages, names)).toEqual(
			new Map([
				["b/chat", "Writer · Cloud"],
				["b/fast", "Fast"],
			]),
		);
		const sameSource = modelLabels([...models].reverse(), () => "Cloud");
		expect(sameSource.get("a/chat")).toBe("Writer · a/chat");
		expect(sameSource.get("b/chat")).toBe("Writer · b/chat");
	});

	it("keeps the model-switch fingerprint stable while only the assistant tail grows", () => {
		const user = createConversationUserMessage({
			id: "u1",
			text: "hi",
			model: { provider: "openai", id: "gpt-5" },
		});
		const firstTail = createConversationAgentMessage({ id: "a1", text: "hel", blocks: [] });
		const nextTail = createConversationAgentMessage({ id: "a1", text: "hello", blocks: [] });
		const names = new Map([["openai/gpt-5", "GPT-5"]]);

		expect(userModelSwitchFingerprint([user, firstTail])).toBe(userModelSwitchFingerprint([user, nextTail]));
		expect(collectModelSwitchLabels([user, firstTail], names).size).toBe(0);
	});

	it("records a switch banner on the user message that changed models", () => {
		const first = createConversationUserMessage({
			id: "u1",
			text: "a",
			model: { provider: "openai", id: "gpt-4" },
		});
		const second = createConversationUserMessage({
			id: "u2",
			text: "b",
			model: { provider: "openai", id: "gpt-5" },
		});
		const labels = collectModelSwitchLabels([first, second], new Map([["openai/gpt-5", "GPT-5"]]));
		expect(labels.get("u2")).toBe("GPT-5");
	});

	it("collects agent usages in transcript order", () => {
		const usages = collectAgentUsages([
			createConversationUserMessage({ id: "u1", text: "q" }),
			createConversationAgentMessage({
				id: "a1",
				text: "a",
				blocks: [],
				usages: [
					{
						input: 1,
						output: 2,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 3,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
				],
			}),
		]);
		expect(usages).toHaveLength(1);
		expect(usages[0]?.output).toBe(2);
	});
});
