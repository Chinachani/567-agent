import { spawn } from "node:child_process";
import { z } from "zod";
import type { RemoteCaptureTarget } from "../remote-control/system-input.js";
import { matchMonitorGeometry } from "../remote-control/wayland-input.js";
import { waylandKeycode, waylandTypingKeys } from "../remote-control/wayland-keycode.js";
import { readPackets } from "../remote-control/wayland-screen.js";
import worker from "../remote-control/wayland-screen.py?raw";
import type { ScreenInputRequest } from "./screen-control-tools.js";

type Action = ScreenInputRequest["action"];
export interface WaylandScreenSession {
	readonly display: string;
	readonly active: boolean;
	capture(verify?: boolean): Promise<{ jpeg: Buffer; focus?: string }>;
	dispatch(action: Action, focus: string): Promise<boolean>;
}

const monitor = z.object({
	result: z.literal("monitor"),
	node: z.number().int().positive(),
	devices: z.number().int().nonnegative(),
	properties: z.record(z.string(), z.unknown()),
});
const frame = z.object({
	result: z.literal("frame"),
	focus: z
		.string()
		.regex(/^[a-f0-9]{64}$/)
		.nullable(),
});

function encode(action: Action, width: number, height: number) {
	if ("x" in action) return { ...action, x: action.x * (width - 1), y: action.y * (height - 1) };
	if (action.action === "text") {
		const events = waylandTypingKeys(action.text, 120);
		if (!events) throw new Error("Unsupported screen text");
		return { action: "text", events };
	}
	const code = waylandKeycode(action.code);
	if (code === undefined) throw new Error("Unsupported navigation key");
	return {
		action: "key",
		events: [
			[code, 1],
			[code, 0],
		],
	};
}

/** The private bus and PipeWire stream live only for this local turn. */
export async function openWaylandSession(
	target: RemoteCaptureTarget,
	display: string,
	controller: AbortController,
	input: boolean,
): Promise<WaylandScreenSession> {
	const { signal } = controller;
	signal.throwIfAborted();
	const child = spawn("/usr/bin/python3", ["-I", "-u", "-c", worker, input ? "--agent" : "--observe"], {
		stdio: ["pipe", "pipe", "ignore"],
	});
	const end = () => controller.abort();
	let timer = setTimeout(end, 10_000);
	function deadline(ms: number) {
		clearTimeout(timer);
		timer = setTimeout(end, ms);
		timer.unref();
	}
	signal.addEventListener(
		"abort",
		() => {
			clearTimeout(timer);
			child.stdin.destroy();
			child.stdout.destroy();
			child.kill();
		},
		{ once: true },
	);
	child.once("error", end);
	child.once("exit", end);
	child.stdin.on("error", end);
	child.stdout.on("error", end);
	const packets = readPackets(child.stdout);
	async function next() {
		signal.throwIfAborted();
		const packet = await packets.next();
		signal.throwIfAborted();
		if (packet.done) throw new Error("Wayland screen session ended");
		return packet.value;
	}
	async function status() {
		const data = await next();
		if (data.length > 8192) throw new Error("Invalid Wayland status");
		return JSON.parse(data.toString("utf8")) as unknown;
	}
	function send(command: object) {
		signal.throwIfAborted();
		deadline(10_000);
		child.stdin.write(`${JSON.stringify(command)}\n`);
	}
	try {
		z.object({ result: z.literal("requesting") }).parse(await status());
		deadline(120_000);
		const { node, properties, devices } = monitor.parse(await status());
		const mapping = matchMonitorGeometry(node, target, {
			size: properties.logical_size ?? properties.size,
			position: properties.position,
			source_type: properties.source_type,
		});
		if (!mapping) throw new Error("Cannot match Wayland monitor");
		const authorized = input && (devices & 3) === 3;
		return {
			display,
			get active() {
				return authorized && !signal.aborted;
			},
			async capture(verify = false) {
				send({ action: "capture", verify });
				const { focus } = frame.parse(await status());
				const jpeg = await next();
				deadline(60_000);
				return { jpeg, focus: authorized && focus ? focus : undefined };
			},
			async dispatch(action, focus) {
				if (!authorized) return false;
				send({ ...encode(action, mapping.width, mapping.height), focus });
				const ack = z.object({ result: z.enum(["sent", "stale"]) }).parse(await status());
				deadline(60_000);
				return ack.result === "sent";
			},
		};
	} catch (error) {
		end();
		throw error;
	}
}
