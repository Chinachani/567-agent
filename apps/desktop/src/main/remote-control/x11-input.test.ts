import { createRequire } from "node:module";
import type * as Koffi from "koffi";
import { afterEach, expect, it, vi } from "vitest";
import { createSystemInputAdapter } from "./system-input.js";

const primary = { scaleFactor: 1.5, bounds: { x: 0, y: 0, width: 1707, height: 960 } };
vi.mock("electron", () => ({
	screen: {
		getPrimaryDisplay: () => primary,
		getAllDisplays: () => [primary, { bounds: { x: -911, y: 0 } }],
	},
}));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

it.runIf(process.platform === "linux")(
	"maps a phone drag to primary edges and releases it before losing the mapping",
	() => {
		vi.stubEnv("DISPLAY", ":test");
		vi.stubEnv("WAYLAND_DISPLAY", undefined);
		vi.stubEnv("XDG_SESSION_TYPE", "x11");
		const koffi = createRequire(import.meta.url)("koffi") as typeof Koffi;
		const move = vi.fn();
		const button = vi.fn();
		let minorVersion = 5;
		const monitors = vi.fn((_display, _root, _active, count: number[]) => {
			count[0] = 2;
			return {};
		});
		const library = {
			func(signature: string) {
				if (signature.includes("XTestFakeMotionEvent")) return move;
				if (signature.includes("XTestFakeButtonEvent")) return button;
				if (signature.includes("XGetGeometry"))
					return (...args: number[][]) => {
						args[5][0] = 3926;
						args[6][0] = 1440;
						return 1;
					};
				if (signature.includes("XRRQueryVersion"))
					return (_display: unknown, major: number[], minor: number[]) => {
						major[0] = 1;
						minor[0] = minorVersion;
						return 1;
					};
				if (signature.includes("XRRGetMonitors")) return monitors;
				return () => 1;
			},
		};
		vi.spyOn(koffi, "load").mockReturnValue(library as unknown as Koffi.IKoffiLib);
		vi.spyOn(koffi, "decode").mockReturnValue([
			{ x: 0, y: 0, width: 1366, height: 768, primary: 0 },
			{ x: 1366, y: 0, width: 2560, height: 1440, primary: 1 },
		]);
		const input = createSystemInputAdapter({ enabled: false });
		expect(input.setCaptureTarget?.(primary.bounds)).toBe(true);
		input.setEnabled(true);
		input.apply({ type: "pointer.button", button: "left", action: "down", sequence: 1, x: 0, y: 0 });
		input.apply({ type: "pointer.move", sequence: 2, x: 1, y: 1 });
		expect(move.mock.calls.map((call) => call.slice(2, 4))).toEqual([
			[1366, 0],
			[3925, 1439],
		]);
		minorVersion = 4;
		expect(input.setCaptureTarget?.(primary.bounds)).toBe(false);
		expect(button.mock.calls.map((call) => call[2])).toEqual([true, false]);
		expect(monitors).toHaveBeenCalledOnce();
		move.mockClear();
		input.apply({ type: "pointer.move", sequence: 3, x: 1, y: 1 });
		expect(move).not.toHaveBeenCalled();
	},
);
