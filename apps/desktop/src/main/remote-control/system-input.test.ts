import { createRequire } from "node:module";
import type * as Koffi from "koffi";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createSystemInputAdapter,
	discreteWheel,
	linuxKeySym,
	macVirtualKey,
	virtualKey,
	windowsInputType,
	windowsPointerInput,
} from "./system-input.js";

afterEach(() => vi.unstubAllEnvs());

describe("createSystemInputAdapter", () => {
	it("encodes Win32 INPUT with the native pointer alignment across repeated pairings", () => {
		const koffi = createRequire(import.meta.url)("koffi") as typeof Koffi;
		const offset = koffi.sizeof("uintptr_t");
		for (let pairing = 0; pairing < 2; pairing++) {
			const input = windowsInputType(koffi);
			expect(koffi.sizeof(input)).toBe(offset === 8 ? 40 : 28);
			const buffer = Buffer.alloc(koffi.sizeof(input));
			const mi = windowsPointerInput({
				type: "pointer.button",
				sequence: 1,
				button: "left",
				action: "up",
				x: 1,
				y: 0.5,
			});
			koffi.encode(buffer, input, { type: 0, u: { mi } });
			expect(buffer.readInt32LE(offset)).toBe(65535);
			expect(buffer.readInt32LE(offset + 4)).toBe(32768);
			expect(buffer.readUInt32LE(offset + 12)).toBe(0x8005);
		}
	});

	it("moves and presses in one absolute Win32 input, including the last pixel and drag release", () => {
		const edge = { type: "pointer.button", button: "left", action: "down", sequence: 1, x: 0, y: 1 } as const;
		expect(windowsPointerInput(edge)).toMatchObject({ dx: 0, dy: 65535, dwFlags: 0x8003 });
		expect(windowsPointerInput({ type: "pointer.move", sequence: 2, x: 0.5, y: 0.25 })).toMatchObject({
			dx: 32768,
			dy: 16384,
			dwFlags: 0x8001,
		});
		expect(windowsPointerInput({ ...edge, sequence: 3, action: "up", x: 1, y: 0 })).toMatchObject({
			dx: 65535,
			dy: 0,
			dwFlags: 0x8005,
		});
		expect(windowsPointerInput({ ...edge, button: "right" }).dwFlags).toBe(0x8009);
	});

	it("maps common mobile function keys on every desktop input backend", () => {
		expect(virtualKey("F12")).toEqual({ virtualKey: 0x7b, extended: false });
		expect(virtualKey("Insert")).toEqual({ virtualKey: 0x2d, extended: true });
		expect(virtualKey("ControlRight")).toEqual({ virtualKey: 0xa3, extended: false });
		expect(macVirtualKey("F12")).toBe(111);
		expect(macVirtualKey("ControlRight")).toBe(62);
		expect(linuxKeySym("Insert")).toBe("Insert");
		expect(linuxKeySym("ControlRight")).toBe("Control_R");
	});

	it("selects the portal on Wayland and never prompts or grants input during adapter construction", () => {
		if (process.platform !== "linux") return;
		vi.stubEnv("XDG_SESSION_TYPE", "wayland");
		vi.stubEnv("DISPLAY", undefined);
		const adapter = createSystemInputAdapter({ enabled: true });
		expect(adapter.supported).toBe(true);
		expect(adapter.pointerMode).toBe("relative");
		expect(adapter.granted).toBe(false);
		adapter.setEnabled(false);
	});
	it("keeps system input disabled unless explicitly granted", () => {
		const adapter = createSystemInputAdapter({ enabled: false });
		expect(() => adapter.apply({ type: "pointer.move", sequence: 1, x: 0.5, y: 0.5 })).not.toThrow();
		if (process.platform === "win32") expect(adapter.supported).toBe(true);
		if (process.platform === "linux" && !process.env.DISPLAY) expect(adapter.supported).toBe(false);
	});

	it("does not claim support on a platform without a native adapter", () => {
		const adapter = createSystemInputAdapter({ enabled: true });
		if (process.platform !== "win32" && process.platform !== "darwin" && process.platform !== "linux") {
			expect(adapter.supported).toBe(false);
		}
	});
});

it("keeps small wheel deltas per axis and releases partial steps on reversal or disconnect", () => {
	const wheel = discreteWheel(1);
	for (let i = 0; i < 7; i++) expect(wheel.take(5, 5)).toEqual([0, 0]);
	expect(wheel.take(-40, 5)).toEqual([-1, 1]);
	wheel.take(30, 30);
	wheel.reset();
	expect(wheel.take(10, 10)).toEqual([0, 0]);
});

it.each([1, 120])("delivers exactly one notch split into ten reports at %i units per notch", (units) => {
	const wheel = discreteWheel(units);
	let horizontal = 0;
	let vertical = 0;
	for (let i = 0; i < 10; i++) {
		const [x, y] = wheel.take(4, -4);
		horizontal += x;
		vertical += y;
	}
	expect([horizontal, vertical]).toEqual([units, -units]);
	expect(wheel.take(40, -40)).toEqual([units, -units]);
});
