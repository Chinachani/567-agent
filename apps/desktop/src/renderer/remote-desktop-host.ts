import { RemoteInputOwnership } from "../shared/remote-input-ownership.js";
import { RemoteDesktopCapture } from "./remote-desktop-capture.js";
import { RemoteDesktopRoute } from "./remote-desktop-route.js";
import { captureSystemScreen, releaseSystemScreen, type SystemScreenBridge } from "./wayland-screen-stream.js";

declare global {
	interface Window {
		agent567RemoteDesktop?: SystemScreenBridge & {
			requestCapture(routeIndex: number): void;
			onInput(message: unknown): void;
		};
	}
}

const params = new URLSearchParams(window.location.search);
const sessionId = params.get("sessionId");
let retained = params.get("retainCapture") === "true";
const capture = new RemoteDesktopCapture(async () => {
	if (params.get("systemScreen") === "true" && window.agent567RemoteDesktop) {
		const stream = await captureSystemScreen(window.agent567RemoteDesktop);
		if (stream) return stream;
	}
	return navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
}, releaseSystemScreen);
capture.setRetained(retained);
window.addEventListener("agent567:remote-desktop:retain-capture", (event) => {
	retained = (event as CustomEvent<unknown>).detail === true;
	capture.setRetained(retained);
});
let targets: string[];
try {
	const parsed: unknown = JSON.parse(params.get("targets") ?? "[]");
	targets = Array.isArray(parsed) ? parsed.filter((target): target is string => typeof target === "string") : [];
} catch {
	targets = [];
}
if (!sessionId || targets.length === 0) throw new Error("remote desktop host targets are missing");

const pressed = new RemoteInputOwnership((message) => window.agent567RemoteDesktop?.onInput(message));
const routes = targets.map(
	(target, index) =>
		new RemoteDesktopRoute({
			target,
			sessionId,
			capture,
			requestCapture: () => window.agent567RemoteDesktop?.requestCapture(index),
			onInput: (message) => pressed.apply(index, message),
			releaseInputs: () => pressed.release(index),
			logger: {
				debug: (message, fields) => console.debug(message, fields),
				info: (message, fields) => console.info(message, fields),
				warn: (message, fields) => console.warn(message, fields),
			},
		}),
);

let inputEnabled = false;
let pointerMode: "absolute" | "relative" = params.get("pointerMode") === "relative" ? "relative" : "absolute";
window.addEventListener("agent567:remote-desktop:input-permission", (event) => {
	const detail = (event as CustomEvent<unknown>).detail;
	if (typeof detail === "boolean") inputEnabled = detail;
	else if (
		detail &&
		typeof detail === "object" &&
		"enabled" in detail &&
		"pointerMode" in detail &&
		typeof detail.enabled === "boolean" &&
		["absolute", "relative"].includes(String(detail.pointerMode))
	) {
		inputEnabled = detail.enabled;
		pointerMode = detail.pointerMode === "relative" ? "relative" : "absolute";
	} else return;
	for (const route of routes) route.setInputEnabled(inputEnabled, pointerMode);
});

for (const route of routes) {
	route.setInputEnabled(inputEnabled, pointerMode);
	void route.connect();
}

window.addEventListener("agent567:remote-desktop:capture-request", (event) => {
	const routeIndex = (event as CustomEvent<unknown>).detail;
	if (typeof routeIndex !== "number" || !Number.isSafeInteger(routeIndex)) return;
	void routes[routeIndex]?.startHost();
});

window.addEventListener("pagehide", () => {
	for (const route of routes) route.close();
	capture.close();
});
