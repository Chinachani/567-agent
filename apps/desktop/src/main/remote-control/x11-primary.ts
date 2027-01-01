import type * as Koffi from "koffi";

type Bounds = { x: number; y: number; width: number; height: number };
type Monitor = Bounds & { primary: number };

function validPixels({ x, y, width, height }: Bounds): boolean {
	return [x, y, width, height].every(Number.isSafeInteger) && x >= 0 && y >= 0 && width > 0 && height > 0;
}

/** Only a single, size-matched capture can use the root without RandR. */
export function resolveX11CaptureBounds(
	capture: Bounds,
	primary: Electron.Display,
	displays: Electron.Display[],
	root: Pick<Bounds, "width" | "height">,
	readMonitors: () => Monitor[],
): Bounds | undefined {
	const { bounds, scaleFactor } = primary;
	const pixels = { x: 0, y: 0, ...root };
	if (
		!validPixels(pixels) ||
		!Number.isFinite(scaleFactor) ||
		scaleFactor <= 0 ||
		capture.x !== bounds.x ||
		capture.y !== bounds.y ||
		capture.width !== bounds.width ||
		capture.height !== bounds.height
	)
		return;
	if (displays.length === 1) {
		if (
			bounds.x === 0 &&
			bounds.y === 0 &&
			Math.abs(bounds.width * scaleFactor - root.width) <= 1 &&
			Math.abs(bounds.height * scaleFactor - root.height) <= 1
		)
			return pixels;
		return;
	}
	try {
		const monitors = readMonitors();
		if (
			monitors.some((monitor) => monitor.x + monitor.width > root.width || monitor.y + monitor.height > root.height)
		)
			return;
		return matchX11Primary(monitors, primary, displays);
	} catch {
		// Missing client library or server support leaves multi-monitor sharing read-only.
		return undefined;
	}
}

/** XTest addresses the entire root in pixels. Electron reports individual monitors in DIP. */
export function matchX11Primary(
	monitors: Monitor[],
	expected: Electron.Display,
	displays: Electron.Display[],
): Bounds | undefined {
	if (monitors.length !== displays.length || displays.length < 2 || !monitors.every(validPixels)) return;
	const matches = monitors.filter((monitor) => monitor.primary === 1);
	if (matches.length !== 1) return;
	const { x, y, width, height } = matches[0];
	const { scaleFactor, bounds } = expected;
	// Translate a negative Electron origin to the top left of the X root.
	const left = Math.min(0, ...displays.map((display) => display.bounds.x));
	const top = Math.min(0, ...displays.map((display) => display.bounds.y));
	if (
		![left, top, bounds.x, bounds.y, bounds.width, bounds.height, scaleFactor].every(Number.isFinite) ||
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
	const query = randr.func("int XRRQueryVersion(void *, _Out_ int *, _Out_ int *)");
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
		const major = [0],
			minor = [0];
		if (!query(display, major, minor) || major[0] < 1 || (major[0] === 1 && minor[0] < 5)) return [];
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
