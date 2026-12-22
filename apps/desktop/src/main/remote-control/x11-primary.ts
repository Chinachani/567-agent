import type * as Koffi from "koffi";

type Bounds = { x: number; y: number; width: number; height: number };
type Monitor = Bounds & { primary: number };

/** XTest addresses the entire root in pixels. Electron reports individual monitors in DIP. */
export function matchX11Primary(
	monitors: Monitor[],
	expected: Electron.Display,
	displays: Electron.Display[],
): Bounds | undefined {
	if (monitors.length !== displays.length || displays.length < 2) return;
	const matches = monitors.filter((monitor) => monitor.primary === 1);
	if (matches.length !== 1) return;
	const { x, y, width, height } = matches[0];
	const { scaleFactor, bounds } = expected;
	// Translate a negative Electron origin to the top left of the X root.
	const left = Math.min(0, ...displays.map((display) => display.bounds.x));
	const top = Math.min(0, ...displays.map((display) => display.bounds.y));
	if (
		x < 0 ||
		y < 0 ||
		width < 1 ||
		height < 1 ||
		!(scaleFactor > 0) ||
		Math.abs(x - (bounds.x - left) * scaleFactor) > 1 ||
		Math.abs(y - (bounds.y - top) * scaleFactor) > 1 ||
		Math.abs(width - bounds.width * scaleFactor) > 1 ||
		Math.abs(height - bounds.height * scaleFactor) > 1
	)
		return;
	if (
		monitors.some(
			(other) =>
				other !== matches[0] &&
				other.x < x + width &&
				other.x + other.width > x &&
				other.y < y + height &&
				other.y + other.height > y,
		)
	)
		return;
	return { x, y, width, height };
}

export function createX11MonitorReader(koffi: typeof Koffi) {
	const randr = koffi.load("libXrandr.so.2");
	const getMonitors = randr.func("void *XRRGetMonitors(void *, unsigned long, int, _Out_ int *)");
	const free = randr.func("void XRRFreeMonitors(void *)");
	const monitor = koffi.struct({
		name: "unsigned long",
		primary: "int",
		automatic: "int",
		noutput: "int",
		x: "int",
		y: "int",
		width: "int",
		height: "int",
		mwidth: "int",
		mheight: "int",
		outputs: "void *",
	});
	return (display: unknown, root: number): Monitor[] => {
		const count = [0];
		const pointer = getMonitors(display, root, 1, count);
		if (!pointer) return [];
		try {
			if (count[0] < 1 || count[0] > 64) return [];
			return koffi.decode(pointer, monitor, count[0]);
		} finally {
			free(pointer);
		}
	};
}
