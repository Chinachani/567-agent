import { createRequire } from "node:module";
import type { RemoteInputMessage } from "@567agent/remote-desktop";
import { clipboard, screen, systemPreferences } from "electron";
import type * as Koffi from "koffi";
import type { RemotePairingState } from "../../preload/api-types/remote-pairing.js";
import { RemoteInputOwnership } from "../../shared/remote-input-ownership.js";
import { getAppLogger } from "../logger.js";
import { createWaylandInputAdapter, type WaylandInputTokens } from "./wayland-input.js";
import { createX11MonitorReader, matchX11Primary, resolveX11CaptureBounds } from "./x11-primary.js";

export interface RemoteCaptureTarget {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly soleMonitor?: boolean;
}

export interface SystemInputAdapter {
	readonly supported: boolean;
	/** Opaque foreground identity, unavailable while modifiers or buttons are held. */
	readInputFocus?(): string | undefined;
	selectPrimaryDisplay?(primary: Electron.Display, displays: Electron.Display[]): void;
	readonly granted?: boolean;
	readonly pointerMode?: "absolute" | "relative";
	readonly unsupportedReason?: NonNullable<RemotePairingState["inputSupportReason"]>;
	/** A false result means this source must stay read-only. */
	setCaptureTarget?(target: RemoteCaptureTarget | undefined): boolean;
	onGrantedChange?(listener: (granted: boolean) => void): () => void;
	setEnabled(enabled: boolean): void | Promise<void>;
	apply(message: RemoteInputMessage): void;
}

const log = (() => {
	try {
		return getAppLogger("remote-desktop-input");
	} catch {
		return {
			debug: () => undefined,
			info: () => undefined,
			warn: () => undefined,
		};
	}
})();

/**
 * System input is deliberately opt-in. Remote media can be enabled without
 * granting a relay peer the ability to control the local machine.
 */
export function createSystemInputAdapter(options: {
	readonly enabled: boolean;
	readonly waylandTokens?: WaylandInputTokens;
	readonly requireDelivery?: boolean;
}): SystemInputAdapter {
	try {
		const adapter =
			process.platform === "win32"
				? createWindowsInputAdapter(options.requireDelivery)
				: process.platform === "darwin"
					? createMacInputAdapter()
					: process.platform === "linux"
						? process.env.XDG_SESSION_TYPE === "wayland" || process.env.WAYLAND_DISPLAY
							? createWaylandInputAdapter(options.waylandTokens, (text) => clipboard.writeText(text))
							: createLinuxX11InputAdapter(options.requireDelivery)
						: unsupportedInputAdapter("unsupported_platform");
		// The portal owns input lifetimes on Wayland. Synchronous native adapters need
		// to balance their injected downs even if the renderer/helper disappears first.
		if (!adapter.supported || adapter.pointerMode === "relative") return adapter;
		const pressed = new RemoteInputOwnership((event) => adapter.apply(event));
		const setCaptureTarget = adapter.setCaptureTarget?.bind(adapter);
		let enabled = options.enabled;
		adapter.setEnabled(enabled);
		return {
			...adapter,
			setCaptureTarget:
				setCaptureTarget &&
				((target) => {
					pressed.release(0);
					return setCaptureTarget(target);
				}),
			apply(event) {
				if (enabled) pressed.apply(0, event);
			},
			setEnabled(value) {
				if (!value) pressed.release(0);
				enabled = value;
				return adapter.setEnabled(value);
			},
		};
	} catch (error) {
		const unsupportedReason =
			process.platform === "win32"
				? "windows_api_unavailable"
				: process.platform === "linux"
					? "x11_libraries_unavailable"
					: "unsupported_platform";
		log.warn("remote input adapter initialization failed", {
			platform: process.platform,
			reason: unsupportedReason,
			error: error instanceof Error ? error.message : String(error),
		});
		return unsupportedInputAdapter(unsupportedReason);
	}
}

function unsupportedInputAdapter(reason: NonNullable<SystemInputAdapter["unsupportedReason"]>): SystemInputAdapter {
	return {
		supported: false,
		unsupportedReason: reason,
		setEnabled: () => undefined,
		apply(message) {
			log.debug("remote input ignored", { type: message.type, reason });
		},
	};
}

export function windowsInputType(koffi: typeof Koffi) {
	// Win32 LONG stays 32 bits even on x64 and ARM64.
	const MOUSEINPUT = koffi.struct({
		dx: "int32_t",
		dy: "int32_t",
		mouseData: "uint32_t",
		dwFlags: "uint32_t",
		time: "uint32_t",
		dwExtraInfo: "uintptr_t",
	});
	const KEYBDINPUT = koffi.struct({
		wVk: "uint16_t",
		wScan: "uint16_t",
		dwFlags: "uint32_t",
		time: "uint32_t",
		dwExtraInfo: "uintptr_t",
	});
	const HARDWAREINPUT = koffi.struct({
		uMsg: "uint32_t",
		wParamL: "uint16_t",
		wParamH: "uint16_t",
	});
	// Anonymous types allow a second pairing in the same process to bind user32 again.
	return koffi.struct({
		type: "uint32_t",
		u: koffi.union({ mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT }),
	});
}

function createWindowsInputAdapter(requireDelivery = false): SystemInputAdapter {
	// Loaded lazily so Linux/macOS builds do not resolve the native DLL binding.
	const koffi = createRequire(import.meta.url)("koffi") as typeof Koffi;
	const user32 = koffi.load("user32.dll");
	const INPUT = windowsInputType(koffi);
	const sendNativeInput = user32.func("__stdcall", "SendInput", "uint32", ["uint32", koffi.pointer(INPUT), "int"]);
	const foreground = user32.func("uintptr_t __stdcall GetForegroundWindow()");
	const keyState = user32.func("int16_t __stdcall GetAsyncKeyState(int)");
	function SendInput(count: number, input: object, length: number) {
		if (sendNativeInput(count, input, length) !== count && requireDelivery) throw new Error("System rejected input.");
	}
	const MapVirtualKey = user32.func("uint32 __stdcall MapVirtualKeyW(uint32, uint32)");

	const wheel = discreteWheel(120);
	let enabled = true;
	return {
		supported: true,
		pointerMode: "absolute",
		readInputFocus() {
			if ([1, 2, 4, 16, 17, 18, 91, 92].some((key) => keyState(key) < 0)) return undefined;
			const handle = foreground();
			return handle ? String(handle) : undefined;
		},
		setEnabled(value) {
			enabled = value;
			if (!value) wheel.reset();
			log.info("remote input grant changed", { enabled: value });
		},
		apply(message) {
			if (!enabled) return;
			if (message.type === "pointer.move" || message.type === "pointer.button") {
				SendInput(1, { type: 0, u: { mi: windowsPointerInput(message) } }, koffi.sizeof(INPUT));
				return;
			}
			if (message.type === "pointer.scroll") {
				const [x, y] = wheel.take(message.deltaX, message.deltaY);
				for (const [flags, delta] of [
					[0x0800, -y],
					[0x1000, x],
				] as const) {
					if (!delta) continue;
					SendInput(
						1,
						{
							type: 0,
							u: { mi: { dx: 0, dy: 0, mouseData: delta >>> 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
						},
						koffi.sizeof(INPUT),
					);
				}
				return;
			}
			if (message.type === "key") {
				const key = virtualKey(message.code);
				if (!key) return;
				const scan = MapVirtualKey(key.virtualKey, 0);
				const flags = 0x0008 | (key.extended ? 0x0001 : 0) | (message.action === "up" ? 0x0002 : 0);
				SendInput(
					1,
					{ type: 1, u: { ki: { wVk: 0, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } },
					koffi.sizeof(INPUT),
				);
				return;
			}
			if (message.type === "text") {
				for (const unit of message.text) {
					const code = unit.codePointAt(0);
					if (code === undefined) continue;
					const units =
						code > 0xffff ? [0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff)] : [code];
					for (const wScan of units) {
						for (const dwFlags of [0x0004, 0x0004 | 0x0002]) {
							SendInput(
								1,
								{ type: 1, u: { ki: { wVk: 0, wScan, dwFlags, time: 0, dwExtraInfo: 0 } } },
								koffi.sizeof(INPUT),
							);
						}
					}
				}
			}
		},
	};
}

function createMacInputAdapter(): SystemInputAdapter {
	if (!systemPreferences.isTrustedAccessibilityClient(false)) {
		log.warn("macOS accessibility permission is required for remote input");
		return unsupportedInputAdapter("accessibility_permission_required");
	}
	const koffi = createRequire(import.meta.url)("koffi") as typeof Koffi;
	const coreGraphics = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
	const coreFoundation = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
	const _CGPoint = koffi.struct("CGPoint", { x: "double", y: "double" });
	const CGEventCreateMouseEvent = coreGraphics.func("void *CGEventCreateMouseEvent(void *, uint32, CGPoint, uint32)");
	const CGEventCreateKeyboardEvent = coreGraphics.func("void *CGEventCreateKeyboardEvent(void *, uint16, bool)");
	const CGEventKeyboardSetUnicodeString = coreGraphics.func(
		"void CGEventKeyboardSetUnicodeString(void *, size_t, uint16_t *)",
	);
	const CGEventCreateScrollWheelEvent = coreGraphics.func(
		"void *CGEventCreateScrollWheelEvent(void *, uint32, uint32, int32, int32)",
	);
	const CGEventPost = coreGraphics.func("void CGEventPost(uint32, void *)");
	const CGMainDisplayID = coreGraphics.func("uint32 CGMainDisplayID()");
	const CGDisplayPixelsWide = coreGraphics.func("size_t CGDisplayPixelsWide(uint32)");
	const CGDisplayPixelsHigh = coreGraphics.func("size_t CGDisplayPixelsHigh(uint32)");
	const CFRelease = coreFoundation.func("void CFRelease(void *)");
	const pressedButtons = new Set<"left" | "right" | "middle">();
	let enabled = true;
	const post = (event: unknown): void => {
		if (!event) return;
		CGEventPost(0, event);
		CFRelease(event);
	};
	return {
		supported: true,
		pointerMode: "absolute",
		setEnabled(value) {
			enabled = value;
			if (!value) pressedButtons.clear();
			log.info("remote input grant changed", { enabled: value, platform: "darwin" });
		},
		apply(message) {
			if (!enabled) return;
			if (message.type === "pointer.move" || message.type === "pointer.button") {
				const display = CGMainDisplayID();
				const point = {
					x: message.x * Math.max(1, Number(CGDisplayPixelsWide(display)) - 1),
					y: message.y * Math.max(1, Number(CGDisplayPixelsHigh(display)) - 1),
				};
				if (message.type === "pointer.button") {
					post(
						CGEventCreateMouseEvent(
							null,
							macMouseEventType(message.button, message.action),
							point,
							macMouseButton(message.button),
						),
					);
					if (message.action === "down") pressedButtons.add(message.button);
					else pressedButtons.delete(message.button);
				} else {
					// Quartz distinguishes moved from left/right/other dragged events.
					const button = pressedButtons.values().next().value;
					const type = button === "left" ? 6 : button === "right" ? 7 : button === "middle" ? 27 : 5;
					post(CGEventCreateMouseEvent(null, type, point, button ? macMouseButton(button) : 0));
				}
				return;
			}
			if (message.type === "pointer.scroll") {
				post(CGEventCreateScrollWheelEvent(null, 0, 2, Math.round(-message.deltaY), Math.round(-message.deltaX)));
				return;
			}
			if (message.type === "key") {
				const keyCode = macVirtualKey(message.code);
				if (keyCode !== undefined) post(CGEventCreateKeyboardEvent(null, keyCode, message.action === "down"));
				return;
			}
			if (message.type === "text") {
				const units = Array.from(message.text).flatMap((character) => {
					const code = character.codePointAt(0) ?? 0;
					return code > 0xffff ? [0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff)] : [code];
				});
				const buffer = new Uint16Array(units);
				const event = CGEventCreateKeyboardEvent(null, 0, true);
				if (event) {
					CGEventKeyboardSetUnicodeString(event, buffer.length, buffer);
					post(event);
				}
				const keyUp = CGEventCreateKeyboardEvent(null, 0, false);
				if (keyUp) {
					CGEventKeyboardSetUnicodeString(keyUp, buffer.length, buffer);
					post(keyUp);
				}
			}
		},
	};
}

function createLinuxX11InputAdapter(requireDelivery = false): SystemInputAdapter {
	if (!process.env.DISPLAY) return unsupportedInputAdapter("x11_display_unavailable");
	const koffi = createRequire(import.meta.url)("koffi") as typeof Koffi;
	const x11 = koffi.load("libX11.so.6");
	const xtst = koffi.load("libXtst.so.6");
	const XOpenDisplay = x11.func("void *XOpenDisplay(char *)");
	const XFlush = x11.func("int XFlush(void *)");
	const XDefaultScreen = x11.func("int XDefaultScreen(void *)");
	const XDisplayWidth = x11.func("int XDisplayWidth(void *, int)");
	const XDisplayHeight = x11.func("int XDisplayHeight(void *, int)");
	const XStringToKeysym = x11.func("uintptr_t XStringToKeysym(char *)");
	const XKeysymToKeycode = x11.func("uint8_t XKeysymToKeycode(void *, uintptr_t)");
	const getFocus = x11.func("int XGetInputFocus(void *, _Out_ unsigned long *, _Out_ int *)");
	const queryPointer = x11.func(
		"int XQueryPointer(void *, unsigned long, _Out_ unsigned long *, _Out_ unsigned long *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ unsigned int *)",
	);
	const root = x11.func("unsigned long XDefaultRootWindow(void *)");
	const geometry = x11.func(
		"int XGetGeometry(void *, unsigned long, _Out_ unsigned long *, _Out_ int *, _Out_ int *, _Out_ unsigned int *, _Out_ unsigned int *, _Out_ unsigned int *, _Out_ unsigned int *)",
	);
	const checkDelivery = (result: number) => {
		if (!result && requireDelivery) throw new Error("X11 rejected input.");
	};
	const XTestFakeMotionEvent = xtst.func("int XTestFakeMotionEvent(void *, int, int, int, ulong)");
	const XTestFakeButtonEvent = xtst.func("int XTestFakeButtonEvent(void *, uint32, bool, ulong)");
	const XTestFakeKeyEvent = xtst.func("int XTestFakeKeyEvent(void *, uint32, bool, ulong)");
	const display = XOpenDisplay(null);
	if (!display) return unsupportedInputAdapter("x11_open_display_failed");
	let target: { primary: Electron.Display; displays: Electron.Display[] } | undefined;
	let readMonitors: ReturnType<typeof createX11MonitorReader> | undefined;
	let region: RemoteCaptureTarget | undefined;
	let captureSelected = false;
	const wheel = discreteWheel(1);
	let enabled = true;
	return {
		supported: true,
		pointerMode: "absolute",
		setCaptureTarget(capture) {
			captureSelected = true;
			region = undefined;
			if (!capture) return false;
			const window = root(display);
			const width = [0],
				height = [0];
			if (!geometry(display, window, [0], [0], [0], width, height, [0], [0])) return false;
			region = resolveX11CaptureBounds(
				capture,
				screen.getPrimaryDisplay(),
				screen.getAllDisplays(),
				{ width: width[0], height: height[0] },
				() => {
					readMonitors ??= createX11MonitorReader(koffi);
					return readMonitors(display, window);
				},
			);
			return region !== undefined;
		},
		selectPrimaryDisplay(primary, displays) {
			target = displays.length > 1 ? { primary, displays } : undefined;
			region = undefined;
		},
		readInputFocus() {
			const mask = [0];
			const window = [0];
			if (!queryPointer(display, root(display), [0], [0], [0], [0], [0], [0], mask)) return undefined;
			// Ignore Num Lock, but reject held modifiers, mouse buttons and Caps Lock.
			if ((mask[0] & ~16) !== 0 || !getFocus(display, window, [0]) || window[0] <= 1) return undefined;
			if (!target) return String(window[0]);
			try {
				readMonitors ??= createX11MonitorReader(koffi);
				region = matchX11Primary(readMonitors(display, root(display)), target.primary, target.displays);
				if (region) return JSON.stringify([window[0], region]);
			} catch {
				region = undefined;
			}
			return undefined;
		},
		setEnabled(value) {
			enabled = value;
			if (!value) wheel.reset();
			log.info("remote input grant changed", { enabled: value, platform: "linux-x11" });
			if (!value) XFlush(display);
		},
		apply(message) {
			if (!enabled || (captureSelected && !region)) return;
			if (message.type === "pointer.move" || message.type === "pointer.button") {
				const screen = XDefaultScreen(display);
				if (target && !region) throw new Error("Unknown X11 primary monitor.");
				const bounds = region ?? {
					x: 0,
					y: 0,
					width: XDisplayWidth(display, screen),
					height: XDisplayHeight(display, screen),
				};
				checkDelivery(
					XTestFakeMotionEvent(
						display,
						screen,
						bounds.x + Math.round(message.x * (bounds.width - 1)),
						bounds.y + Math.round(message.y * (bounds.height - 1)),
						0,
					),
				);
				if (message.type === "pointer.button")
					checkDelivery(
						XTestFakeButtonEvent(display, linuxMouseButton(message.button), message.action === "down", 0),
					);
			} else if (message.type === "pointer.scroll") {
				const [x, y] = wheel.take(message.deltaX, message.deltaY);
				for (const [button, steps] of [
					[y < 0 ? 4 : 5, y],
					[x < 0 ? 6 : 7, x],
				]) {
					for (let n = 0; n < Math.min(12, Math.abs(steps)); n++) {
						checkDelivery(XTestFakeButtonEvent(display, button, true, 0));
						checkDelivery(XTestFakeButtonEvent(display, button, false, 0));
					}
				}
			} else if (message.type === "key") {
				const keysym = XStringToKeysym(linuxKeySym(message.code));
				const keyCode = XKeysymToKeycode(display, keysym);
				if (!keyCode && requireDelivery) throw new Error("Unmapped key.");
				if (keyCode) checkDelivery(XTestFakeKeyEvent(display, keyCode, message.action === "down", 0));
			} else if (message.type === "text") {
				for (const character of message.text) {
					const code = character.codePointAt(0);
					if (code === undefined) continue;
					const keyName =
						character === "\n" ? "Return" : character === "\t" ? "Tab" : character === " " ? "space" : character;
					const shiftedPunctuation: Record<string, string> = {
						"!": "1",
						"@": "2",
						"#": "3",
						$: "4",
						"%": "5",
						"^": "6",
						"&": "7",
						"*": "8",
						"(": "9",
						")": "0",
						_: "-",
						"+": "=",
						"{": "[",
						"}": "]",
						"|": "\\",
						":": ";",
						'"': "'",
						"<": ",",
						">": ".",
						"?": "/",
						"~": "`",
					};
					const shifted = /^[A-Z]$/.test(character) || character in shiftedPunctuation;
					const lookupName = shiftedPunctuation[character] ?? (shifted ? character.toLowerCase() : keyName);
					const keysym = XStringToKeysym(lookupName);
					const keyCode = XKeysymToKeycode(display, keysym);
					if (!keyCode && requireDelivery) throw new Error("Unmapped character.");
					if (keyCode) {
						const shiftKeyCode = shifted ? XKeysymToKeycode(display, XStringToKeysym("Shift_L")) : 0;
						if (shifted && !shiftKeyCode && requireDelivery) throw new Error("Unmapped Shift key.");
						if (shiftKeyCode) checkDelivery(XTestFakeKeyEvent(display, shiftKeyCode, true, 0));
						try {
							checkDelivery(XTestFakeKeyEvent(display, keyCode, true, 0));
							checkDelivery(XTestFakeKeyEvent(display, keyCode, false, 0));
						} finally {
							if (shiftKeyCode) checkDelivery(XTestFakeKeyEvent(display, shiftKeyCode, false, 0));
						}
					}
				}
			}
			XFlush(display);
		},
	};
}

/** One Android wheel notch is 40 logical units; tiny touch deltas carry into the next event. */
export function discreteWheel(unitsPerNotch: number) {
	const logicalUnitsPerNotch = 40;
	let restX = 0,
		restY = 0;
	return {
		take(dx: number, dy: number): [number, number] {
			// A partial notch from the previous direction must not swallow a reverse step.
			if (dx * restX < 0) restX = 0;
			if (dy * restY < 0) restY = 0;
			// Accumulate before dividing. Ten 4-unit reports would otherwise sum to just below one notch.
			restX += dx * unitsPerNotch;
			restY += dy * unitsPerNotch;
			const x = Math.trunc(restX / logicalUnitsPerNotch);
			const y = Math.trunc(restY / logicalUnitsPerNotch);
			restX -= x * logicalUnitsPerNotch;
			restY -= y * logicalUnitsPerNotch;
			return [x, y];
		},
		reset() {
			restX = 0;
			restY = 0;
		},
	};
}

function macMouseButton(button: "left" | "middle" | "right"): number {
	return button === "left" ? 0 : button === "right" ? 1 : 2;
}

function macMouseEventType(button: "left" | "middle" | "right", action: "down" | "up"): number {
	if (button === "left") return action === "down" ? 1 : 2;
	if (button === "right") return action === "down" ? 3 : 4;
	return action === "down" ? 25 : 26;
}

export function macVirtualKey(code: string): number | undefined {
	const keys: Record<string, number> = {
		KeyA: 0,
		KeyS: 1,
		KeyD: 2,
		KeyF: 3,
		KeyH: 4,
		KeyG: 5,
		KeyZ: 6,
		KeyX: 7,
		KeyC: 8,
		KeyV: 9,
		KeyB: 11,
		KeyQ: 12,
		KeyW: 13,
		KeyE: 14,
		KeyR: 15,
		KeyY: 16,
		KeyT: 17,
		Digit1: 18,
		Digit2: 19,
		Digit3: 20,
		Digit4: 21,
		Digit6: 22,
		Digit5: 23,
		Digit9: 25,
		Digit7: 26,
		Digit8: 28,
		Digit0: 29,
		KeyO: 31,
		KeyU: 32,
		KeyI: 34,
		KeyP: 35,
		Enter: 36,
		KeyL: 37,
		KeyJ: 38,
		KeyK: 40,
		Tab: 48,
		Space: 49,
		Backspace: 51,
		Escape: 53,
		MetaLeft: 55,
		ShiftLeft: 56,
		AltLeft: 58,
		ControlLeft: 59,
		ControlRight: 62,
		ShiftRight: 60,
		AltRight: 61,
		MetaRight: 54,
		Minus: 27,
		Equal: 24,
		BracketLeft: 33,
		BracketRight: 30,
		Backslash: 42,
		Semicolon: 41,
		Quote: 39,
		Backquote: 50,
		Comma: 43,
		Period: 47,
		Slash: 44,
		F1: 122,
		F2: 120,
		F3: 99,
		F4: 118,
		F5: 96,
		F6: 97,
		F7: 98,
		F8: 100,
		F9: 101,
		F10: 109,
		F11: 103,
		F12: 111,
		ArrowLeft: 123,
		ArrowRight: 124,
		ArrowDown: 125,
		ArrowUp: 126,
		Delete: 117,
		Home: 115,
		End: 119,
		PageUp: 116,
		PageDown: 121,
		NumpadEnter: 76,
		Numpad0: 82,
		Numpad1: 83,
		Numpad2: 84,
		Numpad3: 85,
		Numpad4: 86,
		Numpad5: 87,
		Numpad6: 88,
		Numpad7: 89,
		Numpad8: 91,
		Numpad9: 92,
		NumpadMultiply: 67,
		NumpadAdd: 69,
		NumpadSubtract: 78,
		NumpadDecimal: 65,
	};
	return keys[code];
}

function linuxMouseButton(button: "left" | "middle" | "right"): number {
	return button === "left" ? 1 : button === "middle" ? 2 : 3;
}

export function linuxKeySym(code: string): string {
	if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
	if (/^Digit[0-9]$/.test(code)) return code.slice(5);
	return (
		(
			{
				Enter: "Return",
				Escape: "Escape",
				Backspace: "BackSpace",
				Tab: "Tab",
				Space: "space",
				ArrowUp: "Up",
				ArrowDown: "Down",
				ArrowLeft: "Left",
				ArrowRight: "Right",
				Delete: "Delete",
				Home: "Home",
				End: "End",
				PageUp: "Page_Up",
				PageDown: "Page_Down",
				ShiftLeft: "Shift_L",
				ControlLeft: "Control_L",
				AltLeft: "Alt_L",
				MetaLeft: "Super_L",
				MetaRight: "Super_R",
				ControlRight: "Control_R",
				ShiftRight: "Shift_R",
				AltRight: "Alt_R",
				Minus: "minus",
				Equal: "equal",
				BracketLeft: "bracketleft",
				BracketRight: "bracketright",
				Backslash: "backslash",
				Semicolon: "semicolon",
				Quote: "apostrophe",
				Backquote: "grave",
				Comma: "comma",
				Period: "period",
				Slash: "slash",
				Insert: "Insert",
				NumpadEnter: "KP_Enter",
				Numpad0: "KP_0",
				Numpad1: "KP_1",
				Numpad2: "KP_2",
				Numpad3: "KP_3",
				Numpad4: "KP_4",
				Numpad5: "KP_5",
				Numpad6: "KP_6",
				Numpad7: "KP_7",
				Numpad8: "KP_8",
				Numpad9: "KP_9",
			} as Record<string, string>
		)[code] ?? code
	);
}

/** Send position and button as a single primary-screen event, independent of logical DPI. */
export function windowsPointerInput(message: Extract<RemoteInputMessage, { type: "pointer.move" | "pointer.button" }>) {
	const moveAbsolute = 0x0001 | 0x8000;
	const button = message.type === "pointer.button" ? buttonFlag(message.button, message.action) : 0;
	return {
		dx: Math.round(message.x * 65535),
		dy: Math.round(message.y * 65535),
		mouseData: 0,
		dwFlags: moveAbsolute | button,
		time: 0,
		dwExtraInfo: 0,
	};
}

function buttonFlag(button: "left" | "middle" | "right", action: "down" | "up"): number {
	const flags = {
		left: [0x0002, 0x0004],
		middle: [0x0020, 0x0040],
		right: [0x0008, 0x0010],
	} as const;
	return flags[button][action === "down" ? 0 : 1];
}

export function virtualKey(code: string): { readonly virtualKey: number; readonly extended?: boolean } | undefined {
	if (/^Key[A-Z]$/.test(code)) return { virtualKey: code.charCodeAt(3) };
	if (/^Digit[0-9]$/.test(code)) return { virtualKey: code.charCodeAt(5) };
	const virtualKey = {
		Enter: 0x0d,
		Escape: 0x1b,
		Backspace: 0x08,
		Tab: 0x09,
		Space: 0x20,
		ArrowUp: 0x26,
		ArrowDown: 0x28,
		ArrowLeft: 0x25,
		ArrowRight: 0x27,
		Delete: 0x2e,
		Home: 0x24,
		End: 0x23,
		PageUp: 0x21,
		PageDown: 0x22,
		ShiftLeft: 0xa0,
		ControlLeft: 0xa2,
		AltLeft: 0xa4,
		MetaLeft: 0x5b,
		MetaRight: 0x5c,
		ShiftRight: 0xa1,
		ControlRight: 0xa3,
		AltRight: 0xa5,
		CapsLock: 0x14,
		NumLock: 0x90,
		ScrollLock: 0x91,
		Insert: 0x2d,
		Minus: 0xbd,
		Equal: 0xbb,
		BracketLeft: 0xdb,
		BracketRight: 0xdd,
		Backslash: 0xdc,
		Semicolon: 0xba,
		Quote: 0xde,
		Backquote: 0xc0,
		Comma: 0xbc,
		Period: 0xbe,
		Slash: 0xbf,
		F1: 0x70,
		F2: 0x71,
		F3: 0x72,
		F4: 0x73,
		F5: 0x74,
		F6: 0x75,
		F7: 0x76,
		F8: 0x77,
		F9: 0x78,
		F10: 0x79,
		F11: 0x7a,
		F12: 0x7b,
		NumpadEnter: 0x0d,
	} as Record<string, number>;
	const value = virtualKey[code];
	return value === undefined
		? undefined
		: { virtualKey: value, extended: /^(Arrow|Delete|Home|End|Page|Insert|Meta|NumpadEnter)/.test(code) };
}
