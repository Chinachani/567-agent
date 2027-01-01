import { setTimeout as delay } from "node:timers/promises";
import { BrowserWindow, desktopCapturer, dialog, nativeImage, screen, systemPreferences } from "electron";
import { onDesktopConfigChanged, readScreenControlConfigSync } from "../config/desktop-config-store.js";
import { mainT } from "../i18n/messages.js";
import { guardScreenInput } from "../quickpanel-trigger.js";
import { createSystemInputAdapter, type SystemInputAdapter } from "../remote-control/system-input.js";
import { insertScreenText, inspectTextTarget } from "./linux-text.js";
import type { ScreenInputRequest } from "./screen-control-tools.js";
import { locateScreenElements, readElementFocus } from "./screen-elements.js";
import { openWaylandSession, type WaylandScreenSession } from "./wayland-session.js";

type Action = ScreenInputRequest["action"];
const SAMPLE_WIDTH = 128;
const SAMPLE_HEIGHT = 80;
const wayland =
	process.platform === "linux" && (process.env.XDG_SESSION_TYPE === "wayland" || Boolean(process.env.WAYLAND_DISPLAY));

function openSession(controller: AbortController, input: boolean) {
	if (!wayland) return;
	return openWaylandSession(
		{ ...screen.getPrimaryDisplay().bounds, soleMonitor: screen.getAllDisplays().length === 1 },
		displayIdentity(),
		controller,
		input,
	);
}

function displayIdentity(): string {
	const primary = screen.getPrimaryDisplay();
	const displays = screen.getAllDisplays();
	if (primary.id === -1 || displays.filter(({ id }) => id === primary.id).length !== 1)
		throw new Error("Cannot identify the primary display");
	return JSON.stringify([
		primary.id,
		displays.map(({ id, bounds, scaleFactor, rotation }) => [id, bounds, scaleFactor, rotation]),
	]);
}

async function capture(
	session?: WaylandScreenSession,
	verify = false,
	viewOnlySignal?: AbortSignal,
): Promise<ReturnType<typeof validateFrame> & { focus?: string }> {
	if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("screen") !== "granted")
		throw new Error("Screen permission required");
	const primary = screen.getPrimaryDisplay();
	const display = displayIdentity();
	const focusBefore = viewOnlySignal && (await readElementFocus(!!session, viewOnlySignal));
	async function viewFocus() {
		if (focusBefore && viewOnlySignal && focusBefore === (await readElementFocus(!!session, viewOnlySignal)))
			return focusBefore;
	}
	if (session) {
		if (display !== session.display) throw new Error("Display changed");
		const { jpeg, focus } = await session.capture(verify);
		const image = nativeImage.createFromBuffer(jpeg);
		const { width, height } = image.getSize();
		const scale = Math.min(1, 1600 / width, 1000 / height);
		const thumbnail =
			scale < 1 ? image.resize({ width: Math.round(width * scale), height: Math.round(height * scale) }) : image;
		return {
			...validateFrame(thumbnail, display, primary, verify),
			focus: viewOnlySignal ? await viewFocus() : focus,
		};
	}
	const sources = await desktopCapturer.getSources({
		types: ["screen"],
		thumbnailSize: { width: 1600, height: 1000 },
		fetchWindowIcons: false,
	});
	const matches = sources.filter((source) => source.display_id === String(primary.id));
	const source = matches.length === 1 ? matches[0] : undefined;
	if (!source || primary.id === -1 || displayIdentity() !== display || source.thumbnail.isEmpty())
		throw new Error("Cannot identify the primary screen");
	return { ...validateFrame(source.thumbnail, display, primary, verify), focus: await viewFocus() };
}

function validateFrame(thumbnail: Electron.NativeImage, display: string, primary: Electron.Display, verify: boolean) {
	if (display !== displayIdentity() || thumbnail.isEmpty()) throw new Error("Invalid screen");
	const { width, height } = thumbnail.getSize();
	if (
		width < 32 ||
		height < 32 ||
		width * height > 2_000_000 ||
		Math.abs(width / height / (primary.bounds.width / primary.bounds.height) - 1) > 0.02
	)
		throw new Error("Invalid screen dimensions");
	const sample = thumbnail.resize({ width: SAMPLE_WIDTH, height: SAMPLE_HEIGHT, quality: "good" }).toBitmap();
	if (sample.length !== SAMPLE_WIDTH * SAMPLE_HEIGHT * 4 || !sample.some((byte, index) => index % 4 !== 3 && byte > 8))
		throw new Error("Empty screen");
	const png = verify ? undefined : thumbnail.toPNG();
	if (!verify && (!png?.length || png.length > 5 * 1024 * 1024)) throw new Error("Invalid image size");
	return { display, width, height, sample, png, pointerOnly: screen.getAllDisplays().length > 1 };
}

/** Allow a blinking caret or clock. Reject changed controls near a pointer action. */
export function screenChanged(previous: Buffer, current: Buffer, action: Action): boolean {
	if (previous.length !== current.length) return true;
	let differences = 0;
	for (let offset = 0; offset < previous.length; offset += 4) {
		if (
			Math.abs(previous[offset] - current[offset]) < 16 &&
			Math.abs(previous[offset + 1] - current[offset + 1]) < 16 &&
			Math.abs(previous[offset + 2] - current[offset + 2]) < 16
		)
			continue;
		const pixel = offset / 4;
		if (
			"x" in action &&
			Math.abs((pixel % SAMPLE_WIDTH) - action.x * (SAMPLE_WIDTH - 1)) <= 2 &&
			Math.abs(Math.floor(pixel / SAMPLE_WIDTH) - action.y * (SAMPLE_HEIGHT - 1)) <= 2
		)
			return true;
		if (++differences > SAMPLE_WIDTH * SAMPLE_HEIGHT * 0.02) return true;
	}
	return false;
}

function describe(action: Action): string {
	if (action.action === "text") return mainT("screenControl.text", { text: JSON.stringify(action.text) });
	if (action.action === "key") return mainT("screenControl.key", { code: action.code });
	return mainT(`screenControl.${action.action}`, {
		x: (action.x * 100).toFixed(2),
		y: (action.y * 100).toFixed(2),
		steps: action.action === "scroll" ? action.steps : 0,
	});
}

async function confirm(action: Action | undefined, signal: AbortSignal, input = false): Promise<boolean> {
	signal.throwIfAborted();
	const pending = new AbortController();
	const cancel = () => pending.abort();
	const options: Electron.MessageBoxOptions = {
		type: "warning",
		title: mainT("screenControl.title"),
		message: action ? describe(action) : mainT("screenControl.share"),
		detail:
			wayland && input
				? mainT(action ? "screenControl.waylandReview" : "screenControl.waylandPrivacy")
				: mainT(action ? "screenControl.review" : "screenControl.privacy"),
		buttons: [mainT("screenControl.stop"), mainT(action ? "screenControl.once" : "screenControl.allow")],
		defaultId: 0,
		cancelId: 0,
		noLink: true,
		signal: pending.signal,
	};
	const parent = process.platform === "darwin" ? BrowserWindow.getFocusedWindow() : undefined;
	signal.addEventListener("abort", cancel, { once: true });
	try {
		const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
		if (result.response !== 1) return false;
	} finally {
		signal.removeEventListener("abort", cancel);
	}
	// Allow the compositor to remove the native dialog before recapturing.
	await delay(180, undefined, { signal });
	return true;
}

// Reuse one disabled adapter between actions. In particular, XOpenDisplay owns a connection.
let adapter: SystemInputAdapter | undefined;
function readAdapter(): SystemInputAdapter | undefined {
	if (process.platform !== "win32" && process.platform !== "linux") return;
	if (wayland) return;
	adapter ??= createSystemInputAdapter({ enabled: false, requireDelivery: true });
	if (adapter.supported && adapter.pointerMode === "absolute" && adapter.granted !== false) {
		adapter.selectPrimaryDisplay?.(screen.getPrimaryDisplay(), screen.getAllDisplays());
		return adapter;
	}
}

export const screenPlatform = {
	openSession,
	config: readScreenControlConfigSync,
	onChange: onDesktopConfigChanged,
	guard: guardScreenInput,
	capture,
	displayIdentity,
	confirm,
	readAdapter,
	inspectTextTarget,
	insertScreenText,
	async locateElements(focus: string, query: string | undefined, signal: AbortSignal) {
		const primary = screen.getPrimaryDisplay();
		const bounds = process.platform === "win32" ? screen.dipToScreenRect(null, primary.bounds) : primary.bounds;
		return locateScreenElements(focus, wayland, bounds, query, signal);
	},
};
