import type { Context, Model } from "@567agent/ai";
import type { RuntimeToolExecutionRequest, RuntimeToolResult } from "@567agent/runtime-core/kernel";
import { Type } from "@sinclair/typebox";
import { afterEach, expect, it, vi } from "vitest";
import { createDesktopModelStream } from "../agent-runtime/model-stream.js";
import type { DesktopConfig } from "../config/desktop-config-store.js";
import type { SystemInputAdapter } from "../remote-control/system-input.js";
import { DesktopScreenControlService } from "./desktop-screen-control-service.js";
import { createScreenControlTools } from "./screen-control-tools.js";
import { screenPlatform } from "./screen-platform.js";
import {
	disposeScreenSession,
	projectScreenObservation,
	runLocalScreenTurn,
	SCREEN_DESCRIPTIONS,
	screenToolMode,
} from "./screen-turn.js";
import type { WaylandScreenSession } from "./wayland-session.js";

const electron = vi.hoisted(() => {
	const primary = { id: 12, bounds: { width: 800, height: 500 } };
	return {
		screen: { getPrimaryDisplay: () => primary, getAllDisplays: () => [primary] },
		desktopCapturer: { getSources: vi.fn() },
		systemPreferences: { getMediaAccessStatus: () => "granted" },
	};
});
vi.mock("electron", () => electron);
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }));
const model: Model<"openai-completions"> = {
	api: "openai-completions",
	provider: "test",
	id: "test",
	name: "Test",
	baseUrl: "https://fixture.invalid/v1",
	input: ["text", "image"],
	contextWindow: 8192,
	maxTokens: 100,
	reasoning: false,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const context: Context = {
	messages: [],
	tools: Object.entries(SCREEN_DESCRIPTIONS).map(([name, description]) => ({
		name,
		description,
		parameters: Type.Object({}),
	})),
};
const image = Buffer.from("fixture-private-screen");
const visible = {
	complete: true,
	elements: [{ role: "button", name: "Continue", x: 0.4, y: 0.3, width: 0.2, height: 0.08 }],
};
const absent = { complete: true, elements: [] };
const click = { action: "click", x: 0.6, y: 0.4 };
function fixture() {
	const controller = new AbortController();
	const request: RuntimeToolExecutionRequest = {
		sessionId: "s",
		turnId: "t",
		toolCallId: "call_1",
		input: {},
		signal: controller.signal,
	};
	const config = { observeEnabled: true, inputEnabled: true };
	const frame = {
		display: "monitor",
		width: 800,
		height: 500,
		sample: Buffer.alloc(128 * 80 * 4, 130),
		png: image,
		pointerOnly: false,
	};
	const apply = vi.fn();
	const setEnabled = vi.fn<SystemInputAdapter["setEnabled"]>();
	const adapter: SystemInputAdapter = {
		supported: true,
		pointerMode: "absolute",
		readInputFocus: () => "focus",
		apply,
		setEnabled,
	};
	const confirm = vi.fn<typeof screenPlatform.confirm>().mockResolvedValue(true);
	const capture = vi.fn<typeof screenPlatform.capture>(async () => frame);
	let changed: Parameters<typeof screenPlatform.onChange>[0] | undefined;
	let interrupt: (() => void) | undefined;
	const platform: typeof screenPlatform = {
		openSession: () => undefined,
		config: () => config,
		onChange: (handler) => {
			changed = handler;
			return () => {
				changed = undefined;
			};
		},
		displayIdentity: () => frame.display,
		readAdapter: () => adapter,
		confirm,
		capture,
		inspectTextTarget: async () => ({ mode: "native", token: "field" }),
		insertScreenText: vi.fn(),
		locateElements: vi.fn(async () => visible),
		guard: (_signal, stop) => {
			interrupt = stop;
			return () => true;
		},
	};
	const service = new DesktopScreenControlService(platform);
	const [observe, input, locate, stop] = createScreenControlTools(service).map((entry) => entry.tool);
	function message(result: RuntimeToolResult): Context {
		return {
			...context,
			messages: [
				{
					role: "toolResult",
					toolCallId: "call_1",
					toolName: "screen_observe",
					content: [...result.content],
					isError: false,
					timestamp: 123,
				},
			],
		};
	}
	async function inspect() {
		const result = await observe.execute(request);
		expect(result.isError).toBeFalsy();
		const projected = projectScreenObservation(model, message(result), "s");
		expect(JSON.stringify(projected)).toContain(image.toString("base64"));
		return (result.details as { observationId: string }).observationId;
	}
	function act(observationId: string, overrides: Partial<RuntimeToolExecutionRequest> = {}) {
		return input.execute({ ...request, ...overrides, input: input.validateInput!({ observationId, action: click }) });
	}
	function run(task: () => Promise<void>, allowed = true) {
		return runLocalScreenTurn(
			"s",
			config,
			() => allowed,
			async () => {
				projectScreenObservation(model, context, "s");
				await task();
			},
		);
	}
	return {
		request,
		config,
		platform,
		adapter,
		apply,
		setEnabled,
		confirm,
		capture,
		observe,
		input,
		stop,
		locate,
		run,
		inspect,
		act,
		controller,
		message,
		revoke: () => changed?.({ screenControl: config } as DesktopConfig, { screenControl: {} } as DesktopConfig),
		interrupt: () => interrupt?.(),
	};
}

afterEach(() => vi.useRealTimers());

it("sends an observation to one real provider adapter request only, and keeps it out of the transcript and diagnostics", async () => {
	const f = fixture();
	const log = { info: vi.fn() };
	const stream = createDesktopModelStream(log);
	const bodies: string[] = [];
	const onPayload = vi.fn();
	const fetcher: typeof fetch = async (_url, init) => {
		bodies.push(String(init?.body));
		return new Response(
			'data: {"id":"test","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
			{ headers: { "content-type": "text/event-stream" } },
		);
	};
	await f.run(async () => {
		const observed = await f.observe.execute(f.request);
		const transcript = f.message(observed);
		const options = { sessionId: "s", apiKey: "fixture", fetch: fetcher, onPayload };
		for (let i = 0; i < 2; i++) await stream(model, transcript, options).result();
		expect(bodies).toHaveLength(2);
		expect(log.info).toHaveBeenCalledWith("model stream", expect.objectContaining({ screenTools: "control" }));
		expect(bodies[0]).toContain("call screen_observe with {}");
		expect(bodies[0]).toContain(image.toString("base64"));
		expect(
			JSON.stringify([bodies[1], observed, transcript, log.info.mock.calls, onPayload.mock.calls]),
		).not.toContain(image.toString("base64"));
	});
});

it("does not upgrade an ongoing observation when input is enabled mid-turn", async () => {
	const f = fixture();
	f.config.inputEnabled = false;
	await f.run(async () => {
		f.config.inputEnabled = true;
		const request = projectScreenObservation(model, { ...context, systemPrompt: "original" }, "s");
		expect(request.systemPromptStableLength).toBe("original".length);
		expect(screenToolMode(request)).toBe("observe");
		expect(request.tools?.map((tool) => tool.name)).toEqual(["screen_observe", "screen_locate", "screen_stop"]);
		expect(request.systemPrompt).not.toContain("screen_input");
		const id = await f.inspect();
		expect((await f.act(id)).isError).toBe(true);
		expect(f.apply).not.toHaveBeenCalled();
	});
});

it("returns bounded accessible controls from the current observation without enabling input", async () => {
	const f = fixture();
	await f.run(async () => {
		const observationId = await f.inspect();
		const input = f.locate.validateInput!({ observationId, query: "continue" });
		const result = await f.locate.execute({ ...f.request, input });
		expect(result.isError).toBeFalsy();
		expect(f.platform.locateElements).toHaveBeenCalledWith("focus", "continue", expect.any(AbortSignal));
		const textContent = result.content.find((item) => item.type === "text");
		expect(textContent?.type).toBe("text");
		expect(JSON.parse(textContent!.text)).toMatchObject({
			observationId,
			elements: [{ role: "button", name: "Continue", x: 0.4 }],
		});
	});
});

it("identifies only the current actionable image in a long conversation with older observations", async () => {
	vi.useFakeTimers();
	const f = fixture();
	await f.run(async () => {
		const oldId = await f.inspect();
		vi.advanceTimersByTime(1000);
		const latest = await f.observe.execute(f.request);
		const { observationId } = latest.details as { observationId: string };
		const transcript = f.message(latest);
		const history = f.message({ content: [{ type: "text", text: `Screen observation ${oldId}, 800x500.` }] });
		const context = { ...transcript, systemPrompt: "base", messages: [...history.messages, ...transcript.messages] };
		const request = projectScreenObservation(model, context, "s");
		expect(request.systemPrompt).toContain(observationId);
		expect(request.systemPrompt).not.toContain(oldId);
		expect(request.systemPromptStableLength).toBe(4);
		expect(request.messages[0].content).toEqual(history.messages[0].content);
		expect(projectScreenObservation(model, context, "s").systemPrompt).not.toContain(observationId);
	});
});

it("drops orphaned input tools without hiding third-party tools with matching names", async () => {
	const f = fixture();
	await f.run(async () => {
		const other = { name: "screen_observe", description: "Plugin tool", parameters: Type.Object({}) };
		const tools = [...context.tools!.filter((tool) => tool.name !== "screen_observe"), other];
		const projected = projectScreenObservation(model, { ...context, tools }, "s");
		expect(projected.tools).toEqual([other]);
		expect(screenToolMode(projected)).toBe("off");
		expect((await f.observe.execute(f.request)).isError).toBe(true);
	});
});

it("stops offering screen tools after the first capture is declined", async () => {
	const f = fixture();
	f.confirm.mockResolvedValueOnce(false);
	await f.run(async () => {
		expect((await f.observe.execute(f.request)).isError).toBe(true);
		expect(projectScreenObservation(model, context, "s").tools).toEqual([]);
		expect((await f.observe.execute(f.request)).isError).toBe(true);
		expect(f.confirm).toHaveBeenCalledOnce();
		expect(f.capture).not.toHaveBeenCalled();
	});
});

it("rejects ambiguous built-in tool names before sharing a screenshot", async () => {
	const f = fixture();
	await f.run(async () => {
		const collision = { name: "screen_input", description: "Plugin tool", parameters: Type.Object({}) };
		const tools = [...context.tools!, collision];
		expect(projectScreenObservation(model, { ...context, tools }, "s").tools).toEqual([]);
		expect((await f.observe.execute(f.request)).isError).toBe(true);
		expect(f.capture).not.toHaveBeenCalled();
	});
});

it("approves one action from the latest image in the same local turn and releases input", async () => {
	vi.useFakeTimers();
	const f = fixture();
	await f.run(async () => {
		const first = await f.inspect();
		vi.advanceTimersByTime(1000);
		const latest = await f.inspect();
		for (const attempt of [
			() => f.act(first),
			() => f.act(latest, { sessionId: "other" }),
			() => f.act(latest, { turnId: "other" }),
		])
			expect((await attempt()).isError).toBe(true);
		expect((await f.act(latest)).isError).toBeFalsy();
		expect((await f.act(latest)).isError).toBe(true);
		expect(f.confirm.mock.calls.map((args) => args[0])).toEqual([undefined, click]);
		expect(f.apply.mock.calls.map(([event]) => event.action)).toEqual(["down", "up"]);
		expect(f.setEnabled.mock.calls).toEqual([[true], [false]]);
	});
});

function waylandFixture() {
	const f = fixture();
	const dispatch = vi.fn<WaylandScreenSession["dispatch"]>().mockResolvedValue(true);
	const open = vi.fn(async (controller: AbortController, input: boolean) => ({
		display: "monitor",
		get active() {
			return input && !controller.signal.aborted;
		},
		capture: async () => ({ jpeg: image, focus: "window" }),
		dispatch,
	}));
	f.platform.openSession = open;
	const capture = vi.fn<typeof screenPlatform.capture>(async (session) => {
		const frame = await f.capture();
		return { ...frame, focus: (await session?.capture())?.focus };
	});
	f.platform.capture = capture;
	return { ...f, open, dispatch, capture };
}

it("shares one transient Wayland session for observation, approved action, verification and stop", async () => {
	vi.useFakeTimers();
	const f = waylandFixture();
	await f.run(async () => {
		const id = await f.inspect();
		expect(f.open.mock.calls[0][1]).toBe(true);
		expect((await f.act(id)).isError).toBeFalsy();
		expect(f.dispatch).toHaveBeenCalledWith(click, "window");
		expect((await f.act(id)).isError).toBe(true);
		vi.advanceTimersByTime(1000);
		await f.inspect();
		expect(f.open).toHaveBeenCalledOnce();
		expect(f.confirm.mock.calls.map(([action]) => action)).toEqual([undefined, click]);
		await f.stop.execute(f.request);
		expect(f.open.mock.calls[0][0].signal.aborted).toBe(true);
		expect((await f.observe.execute(f.request)).isError).toBe(true);
	});
	expect(f.apply).not.toHaveBeenCalled();
});

it.each(["focus", "layout", "revoke", "cancel", "timeout", "denied", "unknown"])(
	"blocks Wayland input on %s, even when a native adapter is available",
	async (reason) => {
		vi.useFakeTimers();
		const f = waylandFixture();
		await f.run(async () => {
			if (reason === "unknown") f.capture.mockResolvedValueOnce(await f.capture());
			const id = await f.inspect();
			if (reason === "denied") f.confirm.mockResolvedValueOnce(false);
			if (reason === "revoke") f.open.mock.calls[0][0].abort();
			if (reason === "cancel") f.revoke();
			if (reason === "focus") f.capture.mockResolvedValueOnce({ ...(await f.capture()), focus: "changed" });
			if (reason === "layout") f.platform.displayIdentity = () => "changed";
			if (reason === "timeout") vi.advanceTimersByTime(30_000);
			expect((await f.act(id)).isError).toBe(true);
			expect(f.dispatch).not.toHaveBeenCalled();
			expect(f.apply).not.toHaveBeenCalled();
		});
		expect(f.open.mock.calls[0][0].signal.aborted).toBe(true);
	},
);

it("cancels a pending Wayland picker when the local request ends", async () => {
	const f = waylandFixture();
	f.platform.openSession = ({ signal }) =>
		new Promise((_, reject) => {
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			f.controller.abort();
		});
	await f.run(async () => {
		await expect(f.observe.execute(f.request)).rejects.toMatchObject({ name: "AbortError" });
	});
	expect(f.capture).not.toHaveBeenCalled();
});

it.each(["native", "wayland"])("limits %s multi-display observations to the primary pointer", async (platform) => {
	const f = platform === "wayland" ? waylandFixture() : fixture();
	const capture = await f.capture();
	f.capture.mockResolvedValue({ ...capture, pointerOnly: true, focus: "window" });
	const inspect = vi.spyOn(f.platform, "inspectTextTarget");
	await f.run(async () => {
		const observed = await f.observe.execute(f.request);
		expect(observed.content[0]).toMatchObject({ text: expect.stringContaining("Multiple displays") });
		const observationId = (observed.details as { observationId: string }).observationId;
		projectScreenObservation(model, f.message(observed), "s");
		const input = f.input.validateInput!({ observationId, action: { action: "key", code: "Tab" } });
		expect((await f.input.execute({ ...f.request, input })).isError).toBe(true);
		expect(f.confirm).toHaveBeenCalledOnce();
		expect(inspect).not.toHaveBeenCalled();
		expect(f.apply).not.toHaveBeenCalled();
		expect(f.platform.insertScreenText).not.toHaveBeenCalled();
	});
});

it.each(["sent", "changed", "uncertain", "denied", "blocked", "latin"])(
	"binds Unicode input to one approved field, never falling back to keystrokes after %s",
	async (outcome) => {
		const f = waylandFixture();
		const token = "private-field-marker";
		f.platform.inspectTextTarget = async () =>
			outcome === "blocked" ? { mode: outcome } : { mode: outcome === "latin" ? "latin" : "editable", token };
		const insert = vi.mocked(f.platform.insertScreenText);
		if (outcome === "uncertain") insert.mockRejectedValue(new Error("input failed"));
		else insert.mockResolvedValue(outcome === "sent");
		await f.run(async () => {
			const observed = await f.observe.execute(f.request);
			expect(JSON.stringify(observed)).not.toContain(token);
			projectScreenObservation(model, f.message(observed), "s");
			const observationId = (observed.details as { observationId: string }).observationId;
			const text = "你好！🍏 test-123";
			const input = f.input.validateInput!({ observationId, action: { action: "text", text } });
			if (outcome === "denied") f.confirm.mockResolvedValueOnce(false);
			const result = await f.input.execute({ ...f.request, input });
			expect(!!result.isError).toBe(outcome !== "sent");
			expect((await f.input.execute({ ...f.request, input })).isError).toBe(true);
			if (["blocked", "latin", "denied"].includes(outcome)) expect(insert).not.toHaveBeenCalled();
			else {
				expect(insert).toHaveBeenCalledOnce();
				expect(insert).toHaveBeenCalledWith("window", true, token, text, expect.any(AbortSignal));
			}
			expect(f.dispatch).not.toHaveBeenCalled();
			expect(f.apply).not.toHaveBeenCalled();
		});
	},
);

it("rejects unbounded keyboard or coordinate requests", () => {
	const { input } = fixture();
	for (const action of [
		{ ...click, x: -1 },
		{ ...click, y: Infinity },
		{ action: "text", text: "a\nb" },
		{ action: "text", text: "a\n" },
		{ action: "text", text: "中".repeat(121) },
		{ action: "text", text: "hello\u202E" },
		{ action: "key", code: "Enter" },
		{ action: "key", code: "Tab", modifiers: ["AltLeft"] },
		{ ...click, action: "scroll", steps: 0 },
	]) {
		expect(() => input.validateInput!({ observationId: "latest", action })).toThrow();
	}
});

it.each(["changed", "blocked", "same"])("checks the Linux field again before physical typing (%s)", async (status) => {
	const f = fixture();
	const probe = vi.spyOn(f.platform, "inspectTextTarget");
	probe.mockResolvedValueOnce({ mode: "latin", token: "first" });
	probe.mockResolvedValueOnce(
		status === "blocked" ? { mode: "blocked" } : { mode: "latin", token: status === "same" ? "first" : "other" },
	);
	probe.mockResolvedValueOnce({ mode: "latin", token: "first" });
	await f.run(async () => {
		const observationId = await f.inspect();
		const input = f.input.validateInput!({ observationId, action: { action: "text", text: "Hello567" } });
		const result = await f.input.execute({ ...f.request, input });
		expect(!!result.isError).toBe(status !== "same");
		if (status === "same") expect(f.apply).toHaveBeenCalledWith({ type: "text", sequence: 1, text: "Hello567" });
		else expect(f.apply).not.toHaveBeenCalled();
	});
});

it("rejects remote, sandbox, non-visual and revoked calls before sharing a screen", async () => {
	const f = fixture();
	const denied = async () => {
		expect((await f.observe.execute(f.request)).isError).toBe(true);
	};
	await denied();
	await f.run(denied, false);
	await runLocalScreenTurn(
		"s",
		f.config,
		() => true,
		async () => {
			const projected = projectScreenObservation({ ...model, input: ["text"] }, context, "s");
			expect(projected.tools).toEqual([]);
			expect(projected.systemPrompt).toContain("image-capable model");
			await denied();
		},
	);
	f.config.observeEnabled = false;
	await f.run(denied);
	expect(f.capture).not.toHaveBeenCalled();
});

it.each([
	"expire",
	"layout",
	"focus",
	"changed",
	"stop",
	"revoke",
	"session",
	"interrupt",
	"relative",
	"denied",
	"failure",
	"duringEnable",
])("refuses stale or unsafe input and cleans up after %s", async (reason) => {
	vi.useFakeTimers();
	const f = fixture();
	await f.run(async () => {
		const id = await f.inspect();
		switch (reason) {
			case "expire":
				vi.advanceTimersByTime(30000);
				break;
			case "layout":
				f.platform.displayIdentity = () => "different";
				break;
			case "focus":
				f.adapter.readInputFocus = () => "different";
				break;
			case "changed":
				f.capture.mockResolvedValueOnce({ ...(await f.capture()), sample: Buffer.alloc(128 * 80 * 4) });
				break;
			case "stop":
				await f.stop.execute(f.request);
				break;
			case "revoke":
				f.revoke();
				break;
			case "session":
				disposeScreenSession("s");
				break;
			case "interrupt":
				f.interrupt();
				break;
			case "relative":
				f.platform.readAdapter = () => ({ ...f.adapter, pointerMode: "relative" });
				break;
			case "denied":
				f.confirm.mockResolvedValueOnce(false);
				break;
			case "failure":
				f.setEnabled.mockRejectedValueOnce(new Error("private-system-error"));
				break;
			case "duringEnable":
				f.setEnabled.mockImplementationOnce(() => f.revoke());
				break;
		}
		const result = await f.act(id);
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).not.toContain("private-system-error");
		expect(f.apply).not.toHaveBeenCalled();
		if (reason === "failure" || reason === "duringEnable") expect(f.setEnabled).toHaveBeenLastCalledWith(false);
	});
});

it("invalidates a screenshot when sharing is revoked during capture", async () => {
	const f = fixture();
	const frame = await f.capture();
	f.capture.mockImplementationOnce(async () => {
		f.revoke();
		return frame;
	});
	await f.run(async () => {
		const result = await f.observe.execute(f.request);
		expect(result.isError).toBe(true);
		expect(projectScreenObservation(model, f.message(result), "s").messages[0].content).toEqual(result.content);
	});
});

it("serializes approvals and honors cancellation while waiting for input", async () => {
	const f = fixture();
	await f.run(async () => {
		const id = await f.inspect();
		f.confirm.mockImplementationOnce(
			(_action, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
		);
		const pending = f.act(id);
		expect((await f.act(id)).isError).toBe(true);
		f.controller.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		expect(f.apply).not.toHaveBeenCalled();
	});
});

it("requires a unique primary display and rejects empty, black or distorted thumbnails", async () => {
	const pixels = Buffer.alloc(128 * 80 * 4, 90);
	const thumbnail = {
		isEmpty: () => false,
		getSize: () => ({ width: 800, height: 500 }),
		resize: () => ({ toBitmap: () => pixels }),
		toPNG: () => image,
	};
	const primary = { display_id: "12", thumbnail };
	const other = { display_id: "33", thumbnail };
	for (const sources of [
		[],
		[other],
		[primary, primary],
		[{ ...primary, thumbnail: { ...thumbnail, isEmpty: () => true } }],
		[{ ...primary, thumbnail: { ...thumbnail, getSize: () => ({ width: 700, height: 500 }) } }],
	]) {
		electron.desktopCapturer.getSources.mockResolvedValueOnce(sources);
		await expect(screenPlatform.capture()).rejects.toThrow();
	}
	electron.desktopCapturer.getSources.mockResolvedValue([other, primary]);
	expect((await screenPlatform.capture()).png).toBe(image);
	const encode = vi.spyOn(thumbnail, "toPNG");
	expect((await screenPlatform.capture(undefined, true)).png).toBeUndefined();
	expect(encode).not.toHaveBeenCalled();
	pixels.fill(0);
	await expect(screenPlatform.capture()).rejects.toThrow();
});

it("withholds a pending image from a different model, a remote request or an unrelated tool call", async () => {
	const f = fixture();
	expect(projectScreenObservation(model, context, "s").tools).toEqual([]);
	await f.run(async () => {
		const observed = await f.observe.execute(f.request);
		const transcript = f.message(observed);
		const wrong = f.message(observed);
		const first = wrong.messages[0];
		if (first.role === "toolResult") first.toolCallId = "old";
		expect(projectScreenObservation(model, wrong, "s").messages).toBe(wrong.messages);
		for (const projected of [
			projectScreenObservation(model, transcript, "remote"),
			projectScreenObservation({ ...model, id: "another" }, transcript, "s"),
			projectScreenObservation(model, transcript, "s"),
		]) {
			expect(projected.tools).toEqual([]);
			expect(JSON.stringify(projected)).not.toContain(image.toString("base64"));
		}
	});
});

it("locates controls while viewing only and compacts repeated results without reusing stale bounds", async () => {
	const f = fixture();
	f.config.inputEnabled = false;
	const frame = await f.capture();
	f.capture.mockResolvedValue({ ...frame, focus: "view" });
	const adapter = vi.spyOn(f.platform, "readAdapter");
	await f.run(async () => {
		const observationId = await f.inspect();
		const locate = () => f.locate.execute({ ...f.request, input: { observationId, query: "Continue" } });
		expect(JSON.stringify(await locate())).toContain("Continue");
		const repeated = await locate();
		expect(JSON.stringify(repeated)).toContain("unchangedFrom");
		expect(JSON.stringify(repeated)).not.toContain("Continue");
		vi.mocked(f.platform.locateElements).mockResolvedValueOnce(absent);
		expect((await locate()).details).toMatchObject({ count: 0 });
		expect(adapter).not.toHaveBeenCalled();
		expect(f.confirm).toHaveBeenCalledOnce();
	});
});

it.each(["visible", "gone"] as const)(
	"waits for a control to become %s without polling screenshots, then consumes one approved action",
	async (waitFor) => {
		vi.useFakeTimers();
		const f = fixture();
		const [before, after] = waitFor === "visible" ? [absent, visible] : [visible, absent];
		vi.mocked(f.platform.locateElements).mockResolvedValueOnce(before).mockResolvedValueOnce(after);
		await f.run(async () => {
			const observationId = await f.inspect();
			const input = f.locate.validateInput!({ observationId, query: "Continue", waitFor, timeoutMs: 1000 });
			const pending = f.locate.execute({ ...f.request, input });
			await vi.advanceTimersByTimeAsync(251);
			expect((await pending).details).toMatchObject({ waitFor, count: after.elements.length });
			expect(f.capture).toHaveBeenCalledOnce();
			const result = await f.act(observationId);
			expect(result.details).toMatchObject({ dispatched: true, verified: false, evidence: "no-visible-change" });
			expect((await f.act(observationId)).isError).toBe(true);
			expect(f.confirm).toHaveBeenCalledTimes(2);
		});
	},
);

it.each(["timeout", "incomplete", "unavailable", "revoked", "stop", "expired", "focus", "cancel"])(
	"never treats %s as proof of disappearance",
	async (reason) => {
		vi.useFakeTimers();
		const f = fixture();
		const lookup = vi.mocked(f.platform.locateElements);
		if (reason === "incomplete") lookup.mockResolvedValue({ elements: [], complete: false });
		if (reason === "unavailable") lookup.mockResolvedValue(undefined);
		if (reason === "timeout")
			lookup.mockImplementation(
				(_focus, _query, signal) =>
					new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
			);
		await f.run(async () => {
			const observationId = await f.inspect();
			if (reason === "expired") vi.advanceTimersByTime(29950);
			const pending = f.locate.execute({
				...f.request,
				input: { observationId, query: "Continue", waitFor: "gone", timeoutMs: 500 },
			});
			await vi.advanceTimersByTimeAsync(1);
			if (reason === "revoked") f.revoke();
			if (reason === "stop") await f.stop.execute(f.request);
			if (reason === "focus") f.adapter.readInputFocus = () => "other";
			if (reason === "cancel") {
				f.controller.abort();
				await expect(pending).rejects.toMatchObject({ name: "AbortError" });
				return;
			}
			await vi.advanceTimersByTimeAsync(500);
			expect((await pending).isError).toBe(true);
			expect(f.apply).not.toHaveBeenCalled();
		});
	},
);

it.each(["visible", "gone", "already", "timeout", "unavailable"])(
	"requires a real control transition to verify a click (%s)",
	async (status) => {
		vi.useFakeTimers();
		const f = fixture();
		const waitFor = status === "gone" ? "gone" : "visible";
		const lookup = vi.mocked(f.platform.locateElements);
		lookup.mockResolvedValueOnce(status === "already" || status === "gone" ? visible : absent);
		lookup.mockResolvedValue(status === "visible" ? visible : status === "unavailable" ? undefined : absent);
		await f.run(async () => {
			const observationId = await f.inspect();
			const input = f.input.validateInput!({
				observationId,
				action: click,
				verify: { query: "Continue", waitFor, timeoutMs: 500 },
			});
			const pending = f.input.execute({ ...f.request, input });
			await vi.advanceTimersByTimeAsync(501);
			const result = await pending;
			expect(!!result.isError).toBe(!["visible", "gone"].includes(status));
			if (status !== "already")
				expect(result.details).toMatchObject({ dispatched: true, verified: status === waitFor });
			expect(f.apply).toHaveBeenCalledTimes(status === "already" ? 0 : 2);
			expect((await f.act(observationId)).isError).toBe(true);
		});
	},
);

it.each(["verified", "blocked", "moved", "uncertain"])(
	"checks native field and text advance, preventing repeated input (%s)",
	async (status) => {
		vi.useFakeTimers();
		const f = fixture();
		const probe = vi.spyOn(f.platform, "inspectTextTarget");
		const same = { mode: "native", token: "private-marker" } as const;
		probe
			.mockResolvedValueOnce(same)
			.mockResolvedValueOnce(
				status === "blocked" ? { mode: "blocked" } : status === "moved" ? { ...same, token: "other" } : same,
			)
			.mockResolvedValueOnce(status === "uncertain" ? { mode: "blocked" } : same);
		await f.run(async () => {
			const type = (observationId: string) =>
				f.input.execute({ ...f.request, input: { observationId, action: { action: "text", text: "Hi🍏" } } });
			const result = await type(await f.inspect());
			expect(!!result.isError).toBe(status !== "verified");
			expect(JSON.stringify(result)).not.toContain("private-marker");
			if (status === "verified") {
				expect(result.details).toMatchObject({ verified: true, evidence: "caret-and-length" });
				expect(probe).toHaveBeenLastCalledWith("focus", false, expect.any(AbortSignal), 3);
				vi.advanceTimersByTime(1000);
				expect((await type(await f.inspect())).isError).toBe(true);
			} else if (status === "uncertain") expect((await f.observe.execute(f.request)).isError).toBe(true);
			expect(f.apply).toHaveBeenCalledTimes(status === "verified" || status === "uncertain" ? 1 : 0);
		});
	},
);

it("rejects blank, missing or excessive wait parameters at the tool boundary", () => {
	const f = fixture();
	for (const condition of [
		{ waitFor: "gone" },
		{ query: "  ", waitFor: "visible" },
		{ query: "test", timeoutMs: 1000 },
		{ query: "test", waitFor: "visible", timeoutMs: 5001 },
		{ query: "test", waitFor: "gone", timeoutMs: 0 },
	]) {
		expect(() => f.locate.validateInput!({ observationId: "frame", ...condition })).toThrow();
		expect(() => f.input.validateInput!({ observationId: "frame", action: click, verify: condition })).toThrow();
	}
});
