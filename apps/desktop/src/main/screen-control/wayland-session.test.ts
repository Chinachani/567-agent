import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { openWaylandSession } from "./wayland-session.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ warn: vi.fn() }) }));

const focus = "e".repeat(64);
const monitor = {
	result: "monitor",
	node: 47,
	devices: 3,
	properties: { position: [0, 0], size: [2560, 1600], logical_size: [1280, 800], source_type: 1 },
};
function fixture(input = true) {
	const controller = new AbortController();
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		kill: vi.fn(),
	});
	spawn.mockReturnValueOnce(child);
	function reply(payload: unknown) {
		const data = Buffer.from(JSON.stringify(payload));
		const header = Buffer.alloc(4);
		header.writeUInt32BE(data.length);
		child.stdout.write(Buffer.concat([header, data]));
	}
	const opening = openWaylandSession(
		{ x: 0, y: 0, width: 1280, height: 800, soleMonitor: true },
		"display",
		controller,
		input,
	);
	reply({ result: "requesting" });
	return { child, controller, opening, reply };
}
afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

it("uses logical Wayland coordinates and waits for the worker acknowledgement before reporting delivery", async () => {
	const { opening, reply, child, controller } = fixture();
	reply(monitor);
	const session = await opening;
	expect(spawn.mock.calls[0][1].at(-1)).toBe("--agent");
	reply({ result: "frame", focus });
	reply("jpeg");
	expect((await session.capture()).focus).toBe(focus);
	expect(JSON.parse(child.stdin.read().toString())).toEqual({ action: "capture", verify: false });
	const pending = session.dispatch({ action: "click", x: 1, y: 0.5 }, focus);
	expect(JSON.parse(child.stdin.read().toString())).toEqual({ action: "click", x: 1279, y: 399.5, focus });
	reply({ result: "stale" });
	expect(await pending).toBe(false);
	const key = session.dispatch({ action: "key", code: "Home" }, focus);
	expect(JSON.parse(child.stdin.read().toString()).events).toEqual([
		[102, 1],
		[102, 0],
	]);
	reply({ result: "sent" });
	expect(await key).toBe(true);
	const text = session.dispatch({ action: "text", text: "A3" }, focus);
	expect(JSON.parse(child.stdin.read().toString()).events).toEqual([
		[42, 1],
		[30, 1],
		[30, 0],
		[42, 0],
		[4, 1],
		[4, 0],
	]);
	child.emit("exit");
	await expect(text).rejects.toThrow();
	expect(session.active).toBe(false);
	expect(controller.signal.aborted).toBe(true);
	expect(child.kill).toHaveBeenCalledOnce();
});

it.each([false, true])("keeps a view-only grant read-only (input setting %s)", async (input) => {
	const { opening, reply, child, controller } = fixture(input);
	reply({ ...monitor, devices: input ? 1 : 3 });
	const session = await opening;
	expect(spawn.mock.calls[0][1].at(-1)).toBe(input ? "--agent" : "--observe");
	expect(await session.dispatch({ action: "click", x: 0.5, y: 1 }, focus)).toBe(false);
	expect(child.stdin.read()).toBeNull();
	expect(session.active).toBe(false);
	controller.abort();
});

it.each([
	{ result: "cancelled" },
	{ ...monitor, properties: { ...monitor.properties, source_type: 2 } },
	{ ...monitor, properties: { ...monitor.properties, logical_size: [720, 900] } },
	{ ...monitor, properties: { ...monitor.properties, position: [1280, 0] } },
])("closes ambiguous or declined shares without opening a second picker", async (response) => {
	const { opening, reply, child } = fixture();
	reply(response);
	await expect(opening).rejects.toThrow();
	expect(spawn).toHaveBeenCalledOnce();
	expect(child.kill).toHaveBeenCalledOnce();
});

it("releases an idle portal and interrupts a stalled screenshot", async () => {
	vi.useFakeTimers();
	const { opening, reply, child } = fixture();
	reply(monitor);
	const session = await opening;
	const pending = session.capture();
	vi.advanceTimersByTime(10_001);
	await expect(pending).rejects.toThrow();
	expect(child.kill).toHaveBeenCalledOnce();
});
