import { randomUUID } from "node:crypto";
import type { RuntimeToolExecutionRequest, RuntimeToolResult } from "@567agent/runtime-core/kernel";
import type { SystemInputAdapter } from "../remote-control/system-input.js";
import type { ScreenTextTarget } from "./linux-text.js";
import type { ScreenInputRequest, ScreenLocateRequest } from "./screen-control-tools.js";
import { screenChanged, screenPlatform } from "./screen-platform.js";
import { currentScreenTurn, type ScreenTurn } from "./screen-turn.js";

const TTL_MS = 30_000;
const stopped =
	"Screen access is unavailable or stopped. It requires a local full-access conversation with a vision model and explicit permission. Stop here. Do not retry or use scripts, other tools or other capture methods.";
const stale =
	"The observation expired or the screen or focused window changed. No action was sent. Observe again before acting.";
const pointerOnly =
	"Multiple displays. Only move, click and scroll on the primary display are available. Leave keyboard input to the user.";
const noTarget =
	"Observation only. No verified input target. Ask the user to focus an accessible window on the primary display and check input permission.";
const textLimits = {
	blocked:
		"Text unavailable. Ask the user to focus an accessible, non-sensitive text field with no selection or type the text themselves.",
	latin: "Text supports only English letters, digits and spaces here.",
	editable: "The focused field accepts single-line Unicode text at the current caret.",
	native: "Single-line Unicode text is available.",
};

function allowedActions(input: boolean, focus: string | undefined, target?: ScreenTextTarget) {
	if (!input) return "Observation only. Screen control is disabled.";
	if (!focus) return noTarget;
	return `Valid for one action within 30 seconds. Use only if you received the image. ${target ? textLimits[target.mode] : pointerOnly}`;
}
type Request = Pick<RuntimeToolExecutionRequest, "sessionId" | "turnId" | "signal" | "toolCallId">;

function result(text: string, isError = false): RuntimeToolResult {
	return { content: [{ type: "text", text }], ...(isError ? { isError } : {}) };
}

function discard(turn: ScreenTurn) {
	clearTimeout(turn.expiry);
	turn.observation = undefined;
}

function dispatch(adapter: SystemInputAdapter, action: ScreenInputRequest["action"]) {
	if (action.action === "key") {
		adapter.apply({ type: "key", sequence: 1, code: action.code, action: "down" });
		adapter.apply({ type: "key", sequence: 2, code: action.code, action: "up" });
	} else if (action.action === "text") {
		adapter.apply({ type: "text", sequence: 1, text: action.text });
	} else {
		const { x, y } = action;
		if (action.action === "click") {
			adapter.apply({ type: "pointer.button", sequence: 1, button: "left", x, y, action: "down" });
			adapter.apply({ type: "pointer.button", sequence: 2, button: "left", x, y, action: "up" });
		} else {
			adapter.apply({ type: "pointer.move", sequence: 1, x, y });
			if (action.action === "scroll")
				adapter.apply({ type: "pointer.scroll", sequence: 2, deltaX: 0, deltaY: action.steps * 40 });
		}
	}
}

export class DesktopScreenControlService {
	private busy = false;
	private lastCapture = -Infinity;
	constructor(private readonly platform = screenPlatform) {}

	private check(turn: ScreenTurn, signal: AbortSignal, input = false) {
		signal.throwIfAborted();
		const config = this.platform.config();
		if (
			!turn.isAllowed() ||
			config?.observeEnabled !== true ||
			(input && (!turn.inputOffered || config.inputEnabled !== true))
		)
			turn.controller.abort();
		turn.controller.signal.throwIfAborted();
		return config;
	}

	private async exclusive(
		request: Request,
		run: (turn: ScreenTurn, signal: AbortSignal) => Promise<RuntimeToolResult>,
		operation: "observe" | "input" | "locate",
	) {
		request.signal.throwIfAborted();
		const turn = currentScreenTurn(request.sessionId, request.turnId);
		if (!turn) return result(stopped, true);
		if (this.busy) return result("Another screen operation is pending. Wait for it to finish.", true);
		this.busy = true;
		const signal = AbortSignal.any([request.signal, turn.controller.signal]);
		const cancel = () => turn.controller.abort();
		request.signal.addEventListener("abort", cancel, { once: true });
		try {
			return await run(turn, signal);
		} catch {
			turn.controller.abort();
			request.signal.throwIfAborted();
			if (operation === "observe")
				return result(
					"Screen capture stopped. Check screen sharing permission and select the entire primary display on Wayland. Stop here. Do not use another capture method.",
					true,
				);
			return result(
				operation === "locate"
					? "Screen element lookup stopped or failed. Observe the current screen again and try once more."
					: "Screen operation stopped or failed. Check local screen and input permissions. Delivery is uncertain. Do not repeat the action.",
				true,
			);
		} finally {
			request.signal.removeEventListener("abort", cancel);
			this.busy = false;
		}
	}

	observe(request: Request) {
		return this.exclusive(
			request,
			async (turn, signal) => {
				const config = this.check(turn, signal);
				const input = turn.inputOffered === true && config?.inputEnabled === true;
				discard(turn);
				if (performance.now() - this.lastCapture < 800)
					return result("Screen capture is rate limited. Wait before observing again.", true);
				if (!turn.shared) {
					const unsubscribe = this.platform.onChange((previous, next) => {
						if (
							!next.screenControl?.observeEnabled ||
							(previous.screenControl?.inputEnabled && !next.screenControl.inputEnabled)
						)
							turn.controller.abort();
					});
					turn.controller.signal.addEventListener(
						"abort",
						() => {
							unsubscribe();
							discard(turn);
						},
						{ once: true },
					);
					const permission = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
					const approved = await this.platform.confirm(undefined, permission, input);
					request.signal.throwIfAborted();
					if (!approved || permission.aborted) {
						turn.controller.abort();
						return result(stopped, true);
					}
					this.check(turn, signal, input);
					turn.wayland = await this.platform.openSession(turn.controller, input);
					this.check(turn, signal, input);
					turn.shared = true;
				}
				const adapter = input && !turn.wayland ? this.platform.readAdapter() : undefined;
				if (adapter && !turn.guardReady) {
					turn.guardReady = this.platform.guard(
						turn.controller.signal,
						() => turn.controller.abort(),
						() => {
							turn.activity++;
							if (turn.observation) discard(turn);
						},
					);
				}
				const beforeCapture = turn.activity;
				const nativeFocus = adapter?.readInputFocus?.();
				this.lastCapture = performance.now();
				const capture = await this.platform.capture(turn.wayland);
				const focus = turn.wayland ? capture.focus : nativeFocus;
				const textTarget =
					focus && !capture.pointerOnly
						? await this.platform.inspectTextTarget(focus, !!turn.wayland, signal)
						: undefined;
				this.check(turn, signal);
				if (
					beforeCapture !== turn.activity ||
					capture.display !== this.platform.displayIdentity() ||
					nativeFocus !== adapter?.readInputFocus?.()
				)
					return result(stale, true);
				const id = randomUUID();
				turn.observation = {
					id,
					toolCallId: request.toolCallId,
					focus,
					textTarget,
					pointerOnly: capture.pointerOnly,
					display: capture.display,
					sample: capture.sample,
					width: capture.width,
					height: capture.height,
					image: capture.png,
					expiresAt: performance.now() + TTL_MS,
				};
				turn.expiry = setTimeout(() => discard(turn), TTL_MS);
				turn.expiry.unref();
				return {
					...result(
						`Screen observation ${id}, ${capture.width}x${capture.height}. ${allowedActions(input, focus, textTarget)}`,
					),
					details: { observationId: id, width: capture.width, height: capture.height },
				};
			},
			"observe",
		);
	}

	input(request: RuntimeToolExecutionRequest<ScreenInputRequest>) {
		return this.exclusive(
			request,
			async (turn, signal) => {
				this.check(turn, signal, true);
				const frame = turn.observation;
				const { observationId, action } = request.input;
				if (!frame || frame.id !== observationId || frame.image) return result(stale, true);
				discard(turn);
				const { wayland } = turn;
				const adapter = wayland ? undefined : this.platform.readAdapter();
				const ready = () =>
					wayland
						? wayland.active
						: adapter?.supported &&
							adapter.pointerMode === "absolute" &&
							adapter.granted !== false &&
							turn.guardReady?.();
				if (!frame.focus || !ready()) return result(noTarget, true);
				if (frame.pointerOnly && !("x" in action)) return result(pointerOnly, true);
				const target = frame.textTarget;
				if (action.action === "text") {
					if (!target || target.mode === "blocked") return result(textLimits.blocked, true);
					if (target.mode === "latin" && !/^[a-zA-Z0-9 ]+$/.test(action.text))
						return result(textLimits.latin, true);
				}
				const valid = () =>
					performance.now() < frame.expiresAt &&
					ready() &&
					this.platform.displayIdentity() === frame.display &&
					(wayland ? wayland.display === frame.display : adapter?.readInputFocus?.() === frame.focus);
				if (!valid()) return result(stale, true);
				const confirmation = AbortSignal.any([
					signal,
					AbortSignal.timeout(Math.max(1, Math.ceil(frame.expiresAt - performance.now()))),
				]);
				const approved = await this.platform.confirm(action, confirmation, true);
				request.signal.throwIfAborted();
				if (!approved || confirmation.aborted) {
					turn.controller.abort();
					return result(stopped, true);
				}
				this.check(turn, signal, true);
				if (!valid()) return result(stale, true);
				const beforeCapture = turn.activity;
				const current = await this.platform.capture(wayland, true);
				this.check(turn, signal, true);
				if (wayland && current.focus !== frame.focus) return result(stale, true);
				if (action.action === "text" && target?.mode === "latin") {
					const checked = await this.platform.inspectTextTarget(frame.focus, !!wayland, signal);
					this.check(turn, signal, true);
					if (checked.mode !== "latin" || checked.token !== target.token) return result(stale, true);
				}
				if (
					!valid() ||
					beforeCapture !== turn.activity ||
					current.display !== frame.display ||
					current.width !== frame.width ||
					current.height !== frame.height ||
					screenChanged(frame.sample, current.sample, action)
				)
					return result(stale, true);
				if (action.action === "text" && target?.mode === "editable") {
					const sent = await this.platform.insertScreenText(
						frame.focus,
						!!wayland,
						target.token,
						action.text,
						confirmation,
					);
					this.check(turn, signal, true);
					if (!sent) return result(stale, true);
				} else if (wayland) {
					if (!(await wayland.dispatch(action, frame.focus)))
						return result("The target changed. The pointer may have moved. Observe again before acting.", true);
					this.check(turn, signal, true);
				} else if (adapter) {
					try {
						await adapter.setEnabled(true);
						this.check(turn, signal, true);
						if (!valid() || beforeCapture !== turn.activity) return result(stale, true);
						dispatch(adapter, action);
					} finally {
						await adapter.setEnabled(false);
					}
				} else return result(stopped, true);
				return result("One screen action dispatched. Verify the outcome with a new observation before proceeding.");
			},
			"input",
		);
	}

	locate(request: RuntimeToolExecutionRequest<ScreenLocateRequest>) {
		return this.exclusive(
			request,
			async (turn, signal) => {
				this.check(turn, signal);
				const frame = turn.observation;
				const { observationId, query } = request.input;
				if (!frame || frame.id !== observationId || performance.now() >= frame.expiresAt)
					return result(stale, true);
				if (!frame.focus || this.platform.displayIdentity() !== frame.display) return result(stale, true);
				const elements = await this.platform.locateElements(frame.focus, query?.trim(), signal);
				this.check(turn, signal);
				if (this.platform.displayIdentity() !== frame.display) return result(stale, true);
				if (elements.length === 0) {
					return result(
						query
							? `No visible, non-sensitive controls matched “${query}”.`
							: "No visible, non-sensitive controls were found.",
					);
				}
				return {
					...result(JSON.stringify({ observationId, elements })),
					details: { observationId, count: elements.length },
				};
			},
			"locate",
		);
	}

	async stop(request: Request) {
		currentScreenTurn(request.sessionId, request.turnId)?.controller.abort();
		return result("Screen access ended for this turn.");
	}
}

export const desktopScreenControl = new DesktopScreenControlService();
