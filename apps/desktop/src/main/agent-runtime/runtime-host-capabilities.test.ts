import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Api, type AssistantMessage, type AssistantMessageEvent, EventStream, type Model } from "@567agent/ai";
import { createProviderTestTransport, sseResponse } from "@567agent/ai/testing";
import {
	type CodingAgentRuntimeCompositionOptions,
	createCodingAgentRuntimeSessionSelection,
} from "@567agent/coding-agent/composition";
import type {
	CodingAgentPluginRuntimeSource,
	CodingAgentRuntimeModelSource,
} from "@567agent/coding-agent/host-services";
import type {
	AgentPluginContinuationInvocation,
	AgentPluginSystemPromptInvocation,
	AgentPluginToolInvocation,
} from "@567agent/coding-agent/plugin-runtime";
import {
	CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID,
	CODING_AGENT_TOOL_ROUND_LIMIT_CONFIGURATION,
} from "@567agent/coding-agent/settings";
import { RuntimeHost } from "@567agent/runtime-core";
import { DesktopRuntimeBackendPool } from "@567agent/runtime-desktop";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rememberOfficeSelection, runWithOfficeSelection } from "../conversations/office-attachments.js";
import { parseInteractivePrompt } from "../conversations/prompt-request-schema.js";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import { DesktopRuntimeConfigurationService } from "../runtime-configuration/runtime-configuration-service.js";
import { DesktopScreenControlService } from "../screen-control/desktop-screen-control-service.js";
import { createScreenControlTools } from "../screen-control/screen-control-tools.js";
import { screenPlatform } from "../screen-control/screen-platform.js";
import { runLocalScreenTurn } from "../screen-control/screen-turn.js";
import { createDesktopCodingAgentFunctionSource } from "./function-extension-source.js";
import { createDesktopModelStream } from "./model-stream.js";
import { createDesktopPromptRuntimeSources } from "./resource-runtime.js";

const TEST_FUNCTION_LOGGER = { warn: vi.fn() };

describe("Desktop RuntimeHost capabilities", () => {
	const directories: string[] = [];
	const disposers: Array<() => Promise<void>> = [];

	afterEach(async () => {
		for (const dispose of disposers.splice(0).reverse()) await dispose();
		for (const directory of directories.splice(0).reverse()) {
			await rm(directory, { recursive: true, force: true });
		}
	});

	it("sends a selected original on the local Chat request only, keeping the path for history and tools", async () => {
		const cwd = await temporaryDirectory("desktop-office-workspace-");
		const sessionDir = await temporaryDirectory("desktop-office-sessions-");
		const file = join(cwd, "预算.XLS");
		const content = Buffer.from("private-original");
		await writeFile(file, content);
		const chat: Model<Api> = { ...MODEL, api: "openai-completions", officeInput: true };
		const reply = () =>
			sseResponse([
				{
					data: {
						id: "answer",
						object: "chat.completion.chunk",
						created: 1,
						model: chat.id,
						choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: "stop" }],
					},
				},
				{ data: "[DONE]" },
			]);
		const transport = createProviderTestTransport([reply(), reply()]);
		const onPayload = vi.fn();
		const stream = createDesktopModelStream({ info: vi.fn() });
		const pool = new DesktopRuntimeBackendPool({
			compositionDefaults: {
				modelRegistry: modelRegistry(chat),
				initialModel: chat,
				initialThinkingLevel: "off",
				resolveSystemPromptOptions: () => ({ customPrompt: "Base prompt", scenario: "conversation" }),
				streamFn: (model, context, options) =>
					stream(model, context, { ...options, fetch: transport.fetch, onPayload }),
			},
		});
		const runtime = new RuntimeHost({ sessionBackend: pool });
		registerDisposal(runtime, pool);
		const { sessionId } = await runtime.createSession({
			cwd,
			sessionDir,
			executionMode: "full-access",
			agent: createCodingAgentRuntimeSessionSelection({ scenario: "conversation" }),
		});
		const sender = {};
		await rememberOfficeSelection(sender, [file]);
		const prompt = parseInteractivePrompt({
			text: "Read the spreadsheet",
			attachments: [{ kind: "file", path: file }],
			modelKey: `${chat.provider}/${chat.id}`,
			streamingBehavior: "followUp",
		});
		await runWithOfficeSelection(sender, sessionId, prompt, () => runtime.prompt(sessionId, prompt.request));
		const messages = JSON.parse(transport.requests[0].body!).messages;
		expect(messages.at(-1).content).toEqual([
			{ type: "text", text: prompt.request.text },
			{
				type: "file",
				file: {
					filename: "预算.XLS",
					file_data: `data:application/vnd.ms-excel;base64,${content.toString("base64")}`,
				},
			},
		]);
		expect(onPayload).not.toHaveBeenCalled();
		await runtime.prompt(sessionId, { text: "Follow up" });
		const history = await readFile(runtime.getSessionPath(sessionId)!, "utf8");
		expect(history).toContain("预算.XLS");
		for (const value of [history, JSON.stringify(runtime.getFullHistory(sessionId)), transport.requests[1].body]) {
			expect(value).not.toContain(content.toString("base64"));
		}
	});

	it("injects screen tools on the first request after enabling an open session and never replays its images", async () => {
		const cwd = await temporaryDirectory("desktop-screen-workspace-");
		const sessionDir = await temporaryDirectory("desktop-screen-sessions-");
		const vision: Model<Api> = { ...MODEL, input: ["text", "image"] };
		const png = Buffer.from("private-virtual-display-contents");
		const capture = vi.fn(async () => ({
			png,
			display: "one",
			width: 800,
			height: 500,
			sample: Buffer.alloc(0),
			pointerOnly: false,
		}));
		const config = { observeEnabled: false, inputEnabled: false };
		const service = new DesktopScreenControlService({
			...screenPlatform,
			openSession: () => undefined,
			config: () => config,
			confirm: async () => true,
			capture,
			displayIdentity: () => "one",
		});
		const requests: string[] = [];
		const pool = new DesktopRuntimeBackendPool({
			compositionDefaults: {
				modelRegistry: modelRegistry(vision),
				initialModel: vision,
				initialThinkingLevel: "off",
				resolveSystemPromptOptions: () => ({ customPrompt: "Base prompt", scenario: "conversation" }),
				streamFn: createDesktopModelStream({ info: vi.fn() }, (_model, context) => {
					requests.push(JSON.stringify(context));
					return new RecordedAssistantStream(
						requests.length === 2 ? assistantToolCall("screen_observe", {}) : assistantText("done"),
					);
				}),
			},
		});
		const runtime = new RuntimeHost({ sessionBackend: pool, getDefaultExecutionMode: () => "full-access" });
		registerDisposal(runtime, pool);
		const { sessionId } = await runtime.createSession({
			cwd,
			sessionDir,
			executionMode: "full-access",
			agent: createCodingAgentRuntimeSessionSelection({
				scenario: "conversation",
				sessionRuntimeTools: createScreenControlTools(service),
			}),
		});
		const prompt = () =>
			runLocalScreenTurn(
				sessionId,
				config,
				() => runtime.getState(sessionId).executionMode === "full-access",
				() => runtime.prompt(sessionId, { text: "inspect the display" }),
			);
		function screenTools(index: number) {
			return JSON.parse(requests[index])
				.tools.map((tool: { name: string }) => tool.name)
				.filter((name: string) => name.startsWith("screen_"));
		}
		await prompt();
		expect(screenTools(0)).toEqual([]);
		config.observeEnabled = true;
		await prompt();
		expect(screenTools(1)).toEqual(["screen_observe", "screen_locate", "screen_stop"]);
		expect(JSON.parse(requests[1]).systemPrompt).toContain("screen_observe");
		expect(JSON.parse(requests[1]).systemPrompt).not.toContain("screen_input");
		expect(capture).toHaveBeenCalledOnce();
		expect(requests[2]).toContain(png.toString("base64"));
		config.inputEnabled = true;
		await prompt();
		expect(screenTools(3)).toEqual(["screen_observe", "screen_input", "screen_locate", "screen_stop"]);
		expect(JSON.parse(requests[3]).systemPrompt).toContain("screen_input");
		await runtime.prompt(sessionId, { text: "a separate turn" });
		config.observeEnabled = false;
		await prompt();
		for (const index of [4, 5]) {
			expect(screenTools(index)).toEqual([]);
			expect(JSON.parse(requests[index]).systemPrompt).not.toContain("screen_observe");
		}
		const history = await readFile(runtime.getSessionPath(sessionId)!, "utf8");
		expect(history).toContain("Screen observation");
		for (const item of [history, JSON.stringify(runtime.getFullHistory(sessionId)), ...requests.slice(3)])
			expect(item).not.toContain(png.toString("base64"));
	});

	it("passes plugin prompt, tool and continuation capabilities through the Desktop backend pool", async () => {
		const cwd = await temporaryDirectory("desktop-runtime-plugin-workspace-");
		const sessionDir = await temporaryDirectory("desktop-runtime-plugin-sessions-");
		const modelCalls: Array<{ readonly prompt?: string; readonly tools: readonly string[] }> = [];
		const responses = [
			assistantToolCall("plugin_artifact", { title: "Report" }),
			assistantText("artifact complete"),
			assistantText("plugin continuation complete"),
			assistantText("plugins disabled"),
		];
		let responseIndex = 0;
		const toolInvocations: AgentPluginToolInvocation[] = [];
		const systemPromptInvocations: AgentPluginSystemPromptInvocation[] = [];
		const continuationInvocations: AgentPluginContinuationInvocation[] = [];
		let currentPluginConfiguration: ReturnType<CodingAgentPluginRuntimeSource["readAgentPlugins"]> =
			pluginConfiguration();
		const pluginListeners = new Set<() => void>();
		const pluginRuntime: CodingAgentPluginRuntimeSource = {
			readAgentPlugins: () => currentPluginConfiguration,
			subscribe: (listener) => {
				pluginListeners.add(listener);
				return () => pluginListeners.delete(listener);
			},
			invokeTool: async (invocation) => {
				toolInvocations.push(invocation);
				return { value: { text: "artifact created" }, effects: [] };
			},
			invokeSystemPrompt: async (invocation) => {
				systemPromptInvocations.push(invocation);
				return [
					{
						type: "addBlock",
						block: {
							id: "plugin.desktop-runtime-host",
							type: "plugin",
							source: { kind: "plugin" },
							content: "Desktop RuntimeHost plugin instruction",
							priority: 700,
							enabled: true,
						},
					},
				];
			},
			invokeContinuation: async (invocation) => {
				continuationInvocations.push(invocation);
				return continuationInvocations.length === 1
					? {
							value: { text: "desktop runtime continuation", idempotencyKey: "desktop-runtime-once" },
							effects: [],
						}
					: { value: null, effects: [] };
			},
		};
		const pool = new DesktopRuntimeBackendPool({
			compositionDefaults: {
				activation: { mode: "explicit", toolNames: ["plugin_artifact"] },
				modelRegistry: modelRegistry(),
				initialModel: MODEL,
				initialThinkingLevel: "off",
				createPluginRuntime: () => pluginRuntime,
				resolveSystemPromptOptions: () => ({ customPrompt: "Base prompt", scenario: "batch" }),
				streamFn: (_model, context) => {
					modelCalls.push({
						prompt: context.systemPrompt,
						tools: (context.tools ?? []).map(({ name }) => name),
					});
					const response = responses[responseIndex++];
					if (!response) throw new Error("Missing Desktop recorded response");
					return new RecordedAssistantStream(response);
				},
			},
		});
		const runtime = new RuntimeHost({
			sessionBackend: pool,
			getDefaultExecutionMode: () => "full-access",
		});
		registerDisposal(runtime, pool);

		const created = await runtime.createSession({
			cwd,
			sessionDir,
			agent: createCodingAgentRuntimeSessionSelection({ scenario: "batch" }),
			executionMode: "full-access",
		});
		await runtime.prompt(created.sessionId, { text: "create artifact" });

		expect(toolInvocations).toHaveLength(1);
		expect(toolInvocations[0]?.input).toEqual({ title: "Report" });
		expect(continuationInvocations).toHaveLength(2);
		expect(systemPromptInvocations).toHaveLength(1);
		expect(modelCalls).toHaveLength(3);
		expect(modelCalls[0]?.tools).toContain("plugin_artifact");
		expect(modelCalls[0]?.prompt).toContain("Desktop RuntimeHost plugin instruction");

		currentPluginConfiguration = undefined;
		for (const listener of pluginListeners) listener();
		await runtime.prompt(created.sessionId, { text: "continue without plugins" });

		expect(modelCalls[3]?.tools).not.toContain("plugin_artifact");
		expect(modelCalls[3]?.prompt).not.toContain("Desktop RuntimeHost plugin instruction");
		expect(systemPromptInvocations).toHaveLength(1);
	});

	it("applies persisted limits through the real Desktop pool without changing an in-flight turn or history", async () => {
		const cwd = await temporaryDirectory("desktop-runtime-limit-workspace-");
		const sessionDir = await temporaryDirectory("desktop-runtime-limit-sessions-");
		const settings: Record<string, unknown> = { modelCallLimit: { enabled: true, maxCalls: 2 } };
		const configuration = new DesktopRuntimeConfigurationService({
			readAgentSettings: () => settings,
			updateAgentSettings: (mutate) => mutate(settings),
			logger: { info: vi.fn(), warn: vi.fn() },
		});
		disposers.push(() => configuration.close());
		let calls = 0;
		let resolutions = 0;
		const responses = [
			assistantToolCall("plugin_artifact", { title: "First" }),
			assistantToolCall("plugin_artifact", { title: "Second" }),
			assistantText("finished after continuing"),
		];
		const pool = new DesktopRuntimeBackendPool({
			compositionDefaults: {
				activation: { mode: "explicit", toolNames: ["plugin_artifact"] },
				modelRegistry: modelRegistry(),
				initialModel: MODEL,
				initialThinkingLevel: "off",
				resolveSystemPromptOptions: () => ({ customPrompt: "Base prompt", scenario: "batch" }),
				resolveTurnLimits: () => {
					resolutions += 1;
					const limit = configuration.readModelCallLimit();
					return { maxModelCalls: limit.enabled ? limit.maxCalls : null };
				},
				createPluginRuntime: () => ({
					readAgentPlugins: () => ({ toolContributions: pluginConfiguration().toolContributions }),
					subscribe: () => () => {},
					invokeTool: async () => {
						await configuration.set(CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION_ID, { enabled: false });
						return { value: { text: "saved artifact" }, effects: [] };
					},
				}),
				streamFn: () => {
					const response = responses[calls++];
					if (!response) throw new Error("Unexpected extra model call");
					return new RecordedAssistantStream(response);
				},
			},
		});
		const runtime = new RuntimeHost({ sessionBackend: pool, getDefaultExecutionMode: () => "full-access" });
		registerDisposal(runtime, pool);
		const created = await runtime.createSession({
			cwd,
			sessionDir,
			agent: createCodingAgentRuntimeSessionSelection({ scenario: "batch" }),
			executionMode: "full-access",
		});
		await runtime.prompt(created.sessionId, { text: "make both artifacts" }).catch(() => undefined);
		expect(calls).toBe(2);
		expect(resolutions).toBe(1);
		expect(JSON.stringify(runtime.getFullHistory(created.sessionId))).toContain("max_model_calls");
		await runtime.prompt(created.sessionId, { text: "continue from the saved work" });
		expect(resolutions).toBe(2);
		expect(calls).toBe(3);
		const history = JSON.stringify(runtime.getFullHistory(created.sessionId));
		expect(history).toContain("saved artifact");
		expect(history).toContain("finished after continuing");
	});

	it("pauses before an extra batch, preserves completed work and gives the next question a fresh limit", async () => {
		const cwd = await temporaryDirectory("desktop-tool-rounds-workspace-");
		const sessionDir = await temporaryDirectory("desktop-tool-rounds-sessions-");
		const settings: Record<string, unknown> = {};
		const configuration = new DesktopRuntimeConfigurationService({
			readAgentSettings: () => settings,
			updateAgentSettings: (mutate) => mutate(settings),
			logger: { info: vi.fn(), warn: vi.fn() },
		});
		disposers.push(() => configuration.close());
		await configuration.set(CODING_AGENT_TOOL_ROUND_LIMIT_CONFIGURATION.id, { enabled: true, maxRounds: 1 });
		const call = (title: string) => ({
			type: "toolCall" as const,
			id: title,
			name: "plugin_artifact",
			arguments: { title },
		});
		const responses = [
			assistantMessage([call("first"), call("second")], "toolUse"),
			assistantMessage([{ type: "text", text: "partial summary" }, call("blocked")], "toolUse"),
			assistantMessage([call("third")], "toolUse"),
			assistantText("finished after continuing"),
		];
		const executed: unknown[] = [];
		const pool = new DesktopRuntimeBackendPool({
			compositionDefaults: {
				activation: { mode: "explicit", toolNames: ["plugin_artifact"] },
				modelRegistry: modelRegistry(),
				initialModel: MODEL,
				initialThinkingLevel: "off",
				resolveSystemPromptOptions: () => ({ customPrompt: "Base prompt", scenario: "conversation" }),
				resolveTurnLimits: (scope) => configuration.readTurnLimits(scope),
				createPluginRuntime: () => ({
					readAgentPlugins: () => ({ toolContributions: pluginConfiguration().toolContributions }),
					subscribe: () => () => {},
					invokeTool: async ({ input }) => {
						executed.push(input);
						return { value: { text: "saved artifact" }, effects: [] };
					},
				}),
				streamFn: () => {
					const response = responses.shift();
					if (!response) throw new Error("Unexpected extra model call");
					return new RecordedAssistantStream(response);
				},
			},
		});
		const runtime = new RuntimeHost({ sessionBackend: pool, getDefaultExecutionMode: () => "full-access" });
		registerDisposal(runtime, pool);
		const created = await runtime.createSession({
			cwd,
			sessionDir,
			agent: createCodingAgentRuntimeSessionSelection({ scenario: "conversation" }),
			executionMode: "full-access",
		});
		await runtime.prompt(created.sessionId, { text: "make artifacts" }).catch(() => undefined);
		const history = JSON.stringify(runtime.getFullHistory(created.sessionId));
		expect(history).toContain("Agent run ended with status: max_tool_rounds");
		expect(history).toContain("saved artifact");
		expect(history).toContain("partial summary");
		expect(history).not.toContain("blocked");
		await runtime.prompt(created.sessionId, { text: "continue" });
		expect(executed).toEqual([{ title: "first" }, { title: "second" }, { title: "third" }]);
		expect(JSON.stringify(runtime.getFullHistory(created.sessionId))).toContain("finished after continuing");
	});

	it("applies live user-question handler removal without rebuilding the Desktop session", async () => {
		const cwd = await temporaryDirectory("desktop-runtime-question-workspace-");
		const sessionDir = await temporaryDirectory("desktop-runtime-question-sessions-");
		const toolSurfaces: string[][] = [];
		const responses = [
			assistantToolCall("ask_user_question", {
				description: "Choose the implementation",
				questions: [
					{
						question: "Which implementation should be used?",
						header: "Implementation",
						options: [
							{ label: "A", description: "Use implementation A" },
							{ label: "B", description: "Use implementation B" },
						],
					},
				],
			}),
			assistantText("answer received"),
			assistantText("question tool disabled"),
		];
		let responseIndex = 0;
		const questionBroker = getDesktopUserQuestionBroker();
		const questionHandler = vi.fn(async () => ({
			cancelled: false,
			answers: [{ question: "Which implementation should be used?", answers: ["A"] }],
		}));
		const unregisterQuestion = questionBroker.setInteractiveHandler(questionHandler);
		disposers.push(async () => unregisterQuestion());
		const pool = new DesktopRuntimeBackendPool({
			compositionDefaults: {
				activation: { mode: "explicit", toolNames: [] },
				modelRegistry: modelRegistry(),
				initialModel: MODEL,
				initialThinkingLevel: "off",
				createPromptRuntimeSources: createDesktopPromptRuntimeSources,
				sessionExtensionFunctions: createDesktopCodingAgentFunctionSource({ logger: TEST_FUNCTION_LOGGER }),
				streamFn: (_model, context) => {
					toolSurfaces.push((context.tools ?? []).map(({ name }) => name));
					const response = responses[responseIndex++];
					if (!response) throw new Error("Missing Desktop recorded response");
					return new RecordedAssistantStream(response);
				},
			},
		});
		const runtime = new RuntimeHost({
			sessionBackend: pool,
			getDefaultExecutionMode: () => "full-access",
		});
		registerDisposal(runtime, pool);

		const created = await runtime.createSession({
			cwd,
			sessionDir,
			agent: createCodingAgentRuntimeSessionSelection({
				scenario: "conversation",
				includeAgentSkills: false,
			}),
			executionMode: "full-access",
		});
		await runtime.prompt(created.sessionId, { text: "ask me" });

		expect(questionHandler).toHaveBeenCalledOnce();
		expect(toolSurfaces[0]).toContain("ask_user_question");
		expect(runtime.getState(created.sessionId).activeToolNames).toContain("ask_user_question");

		unregisterQuestion();
		await runtime.prompt(created.sessionId, { text: "continue" });

		expect(toolSurfaces[2]).not.toContain("ask_user_question");
		expect(runtime.getState(created.sessionId).activeToolNames).not.toContain("ask_user_question");
	});

	it("queues manual compaction through the production Desktop runtime and publishes its lifecycle", async () => {
		const cwd = await temporaryDirectory("desktop-runtime-compaction-workspace-");
		const sessionDir = await temporaryDirectory("desktop-runtime-compaction-sessions-");
		const generateCompaction: NonNullable<CodingAgentRuntimeCompositionOptions["generateCompaction"]> = vi.fn(
			async (preparation, _model, _apiKey, customInstructions) => ({
				summary: "manual summary",
				firstKeptEntryId: preparation.firstKeptEntryId,
				tokensBefore: preparation.tokensBefore,
				details: { customInstructions },
			}),
		);
		const pool = new DesktopRuntimeBackendPool({
			compositionDefaults: {
				modelRegistry: modelRegistry(),
				initialModel: MODEL,
				initialThinkingLevel: "off",
				resolveSystemPromptOptions: () => ({ customPrompt: "Compaction test", scenario: "batch" }),
				resolveCompactionSettings: () => ({
					enabled: false,
					reserveTokens: 20,
					minFreePercent: 20,
					keepRecentTokens: 1,
				}),
				generateCompaction,
				streamFn: () => new RecordedAssistantStream(assistantText("first answer")),
			},
		});
		const runtime = new RuntimeHost({
			sessionBackend: pool,
			getDefaultExecutionMode: () => "full-access",
		});
		registerDisposal(runtime, pool);

		const created = await runtime.createSession({ cwd, sessionDir, executionMode: "full-access" });
		await runtime.prompt(created.sessionId, { text: "old request ".repeat(80) });
		const events: string[] = [];
		const unsubscribe = runtime.subscribe(created.sessionId, (event) => {
			if (event.type === "compaction.start" || event.type === "compaction.end") {
				events.push(`${event.type}:${event.reason}`);
			}
		});

		expect(runtime.readSessionContextCompactionState(created.sessionId)).toEqual({
			isCompacting: false,
			autoCompactionEnabled: false,
		});
		const queued = runtime.queueSessionContextCompaction(created.sessionId, {
			customInstructions: "preserve decisions",
		});

		expect(queued).toMatchObject({ status: "queued", pendingCount: 1 });
		await vi.waitFor(() => expect(generateCompaction).toHaveBeenCalledOnce());
		await vi.waitFor(() => expect(events).toEqual(["compaction.start:manual", "compaction.end:manual"]));
		expect(runtime.getFullHistory(created.sessionId).map(({ type }) => type)).toContain("compaction");
		await vi.waitFor(() =>
			expect(runtime.readSessionContextCompactionState(created.sessionId).isCompacting).toBe(false),
		);
		unsubscribe();
	});

	function registerDisposal(runtime: RuntimeHost, pool: DesktopRuntimeBackendPool): void {
		disposers.push(async () => {
			await runtime.disposeAllSessions();
			await pool.dispose();
		});
	}

	async function temporaryDirectory(prefix: string): Promise<string> {
		const directory = await mkdtemp(join(tmpdir(), prefix));
		directories.push(directory);
		return directory;
	}
});

function pluginConfiguration(): NonNullable<ReturnType<CodingAgentPluginRuntimeSource["readAgentPlugins"]>> {
	return {
		systemPromptProviderContributions: [
			{
				pluginId: "plugin-a",
				id: "desktop-runtime-host-prompt",
				handlerId: "desktop-runtime-host-prompt-handler",
				context: { conversation: "messages", systemPrompt: "rendered" },
			},
		],
		toolContributions: [
			{
				pluginId: "plugin-a",
				id: "artifact",
				name: "plugin_artifact",
				label: "Artifact",
				description: "Create an artifact",
				parameters: {
					type: "object",
					properties: { title: { type: "string" } },
					required: ["title"],
				},
				handlerId: "artifact-handler",
				context: { conversation: "messages" },
			},
		],
		continuationContributions: [
			{
				pluginId: "plugin-a",
				id: "continue",
				handlerId: "continue-handler",
				context: { conversation: "messages" },
			},
		],
	};
}

class RecordedAssistantStream extends EventStream<AssistantMessageEvent, AssistantMessage> {
	constructor(message: AssistantMessage) {
		super(
			(event) => event.type === "done" || event.type === "error",
			(event) => {
				if (event.type === "done") return event.message;
				if (event.type === "error") return event.error;
				throw new Error("Unexpected assistant event");
			},
		);
		queueMicrotask(() => {
			this.push({ type: "done", reason: successfulStopReason(message), message });
		});
	}
}

function modelRegistry(model = MODEL): CodingAgentRuntimeModelSource {
	return {
		refresh() {},
		getAvailable: () => [model],
		find: (provider, modelId) => (provider === model.provider && modelId === model.id ? model : undefined),
		getApiKey: async () => "test-key",
		setServerToken() {},
		loadRemoteModels: async () => undefined,
	};
}

function assistantToolCall(name: string, args: Readonly<Record<string, unknown>>): AssistantMessage {
	return assistantMessage([{ type: "toolCall", id: `${name}-call`, name, arguments: args }], "toolUse");
}

function assistantText(text: string): AssistantMessage {
	return assistantMessage([{ type: "text", text }], "stop");
}

function assistantMessage(
	content: AssistantMessage["content"],
	stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: MODEL.api,
		provider: MODEL.provider,
		model: MODEL.id,
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		timestamp: 2,
	};
}

function successfulStopReason(message: AssistantMessage): "length" | "stop" | "toolUse" {
	if (message.stopReason === "length" || message.stopReason === "stop" || message.stopReason === "toolUse") {
		return message.stopReason;
	}
	throw new Error(`Recorded assistant message did not complete successfully: ${message.stopReason}`);
}

const MODEL: Model<Api> = {
	id: "desktop-recorded-model",
	name: "Desktop Recorded Model",
	api: "openai-responses",
	provider: "test",
	baseUrl: "https://example.test",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8_000,
	maxTokens: 1_000,
};
