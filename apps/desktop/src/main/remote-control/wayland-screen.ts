import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { z } from "zod";
import { getAppLogger } from "../logger.js";
import worker from "./wayland-screen.py?raw";

export interface ScreenTokens {
	read(): Promise<string | null>;
	replace(value: string | null): Promise<void>;
}

const log = getAppLogger("wayland-screen");
const status = z.discriminatedUnion("result", [
	z.object({ result: z.literal("requesting") }),
	z.object({ result: z.literal("cancelled") }),
	z.object({ result: z.literal("failed") }),
	z.object({ result: z.literal("ready"), token: z.string().min(1).max(4096).nullable() }),
]);

// Demand-driven reads bound buffering even when the renderer or network stalls.
export async function* readPackets(stream: Readable): AsyncGenerator<Buffer> {
	let packet = Buffer.alloc(4);
	let header = true;
	let offset = 0;
	for await (const chunk of stream) {
		if (!Buffer.isBuffer(chunk)) throw new Error("Invalid capture data");
		let cursor = 0;
		while (cursor < chunk.length) {
			const count = chunk.copy(packet, offset, cursor, cursor + packet.length - offset);
			cursor += count;
			offset += count;
			if (offset !== packet.length) continue;
			if (header) {
				const length = packet.readUInt32BE();
				if (!length || length > 16 * 1024 * 1024) throw new Error("Invalid capture packet length");
				packet = Buffer.allocUnsafe(length);
			} else {
				yield packet;
				packet = Buffer.alloc(4);
			}
			header = !header;
			offset = 0;
		}
	}
	if (offset || !header) throw new Error("Incomplete capture packet");
}

export function createWaylandScreen(tokens: ScreenTokens, ended: () => void) {
	let current: AbortController | undefined;
	let packets: AsyncGenerator<Buffer> | undefined;
	let reading: AsyncGenerator<Buffer> | undefined;
	function close() {
		const active = current;
		current = undefined;
		active?.abort();
		if (packets) {
			packets = undefined;
			ended();
		}
	}
	async function open(onFirstGrant?: () => Promise<void>) {
		if (current) return "failed";
		const attempt = new AbortController();
		current = attempt;
		let requested = false;
		let workerEnded = false;
		const finish = () => {
			if (current !== attempt) return;
			workerEnded = true;
			close();
		};
		let timer = setTimeout(finish, 10_000);
		try {
			const saved = onFirstGrant ? null : await tokens.read().catch(() => null);
			if (current !== attempt) return "cancelled";
			const child = spawn("/usr/bin/python3", ["-I", "-u", "-c", worker], {
				stdio: ["pipe", "pipe", "ignore"],
			});
			attempt.signal.addEventListener(
				"abort",
				() => {
					child.stdin.destroy();
					child.stdout.destroy();
					child.kill();
				},
				{ once: true },
			);
			child.once("error", finish);
			child.once("close", finish);
			child.stdin.on("error", finish);
			child.stdin.write(`${JSON.stringify(saved)}\n`);
			const reader = readPackets(child.stdout);
			const readStatus = async () => {
				const record = await reader.next();
				if (record.done || record.value.length > 8192) throw new Error("Capture worker unavailable");
				return status.parse(JSON.parse(record.value.toString("utf8")));
			};
			if ((await readStatus()).result !== "requesting") return "unavailable";
			requested = true;
			clearTimeout(timer);
			timer = setTimeout(finish, 130_000);
			const result = await readStatus();
			if (current !== attempt || result.result === "cancelled") return "cancelled";
			if (result.result !== "ready") return "failed";
			try {
				await onFirstGrant?.();
				if (current !== attempt) return "cancelled";
				await tokens.replace(result.token);
			} catch {
				log.warn("Unable to remember screen selection");
			}
			if (current !== attempt) return "cancelled";
			packets = reader;
			return "ready";
		} catch {
			// Only a missing dependency or unsupported portal may fall back to Electron.
			// A rejected system picker must never cause a second permission prompt.
			if (current !== attempt && !workerEnded) return "cancelled";
			return requested ? "failed" : "unavailable";
		} finally {
			clearTimeout(timer);
			if (current === attempt && !packets) close();
		}
	}
	async function nextFrame() {
		const reader = packets;
		if (!reader || reading === reader) return null;
		reading = reader;
		try {
			const next = await reader.next();
			if (!next.done && reader === packets) return next.value;
		} catch {
			if (reader === packets) log.warn("Screen stream ended");
		} finally {
			if (reading === reader) reading = undefined;
		}
		if (reader === packets) close();
		return null;
	}
	function cancelPending() {
		if (!packets) close();
	}
	return { open, close, nextFrame, cancelPending };
}
