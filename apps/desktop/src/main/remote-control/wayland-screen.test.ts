import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { createWaylandScreen, readPackets } from "./wayland-screen.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ warn: vi.fn() }) }));

function packet(data: string) {
	const header = Buffer.alloc(4);
	header.writeUInt32BE(Buffer.byteLength(data));
	return Buffer.concat([header, Buffer.from(data)]);
}
function fixture() {
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		kill: vi.fn(),
	});
	spawn.mockReturnValueOnce(child);
	const tokens = { read: vi.fn(async () => "previous"), replace: vi.fn(async () => {}) };
	const ended = vi.fn();
	return { child, tokens, ended, monitor: createWaylandScreen(tokens, ended) };
}

it("rotates the restore token on approval and stops delivering frames on revoke", async () => {
	const { child, tokens, ended, monitor } = fixture();
	const opened = monitor.open();
	const data = Buffer.concat([
		packet('{"result":"requesting"}'),
		packet('{"result":"ready","token":"next"}'),
		packet("frame"),
	]);
	child.stdout.write(data.subarray(0, 1));
	child.stdout.write(data.subarray(1, 10));
	child.stdout.write(data.subarray(10));
	expect(await opened).toBe("ready");
	expect(child.stdin.read().toString()).toBe('"previous"\n');
	expect(tokens.replace).toHaveBeenCalledWith("next");
	expect(await monitor.nextFrame()).toEqual(Buffer.from("frame"));
	const pending = monitor.nextFrame();
	monitor.close();
	expect(await pending).toBeNull();
	expect(ended).toHaveBeenCalledTimes(1);
	expect(child.kill).toHaveBeenCalledOnce();
});

it("uses Electron only before requesting portal consent and respects cancellation", async () => {
	const missing = fixture();
	missing.child.stdout.end();
	expect(await missing.monitor.open()).toBe("unavailable");
	const { child, tokens, monitor } = fixture();
	child.stdout.end(Buffer.concat([packet('{"result":"requesting"}'), packet('{"result":"cancelled"}')]));
	expect(await monitor.open()).toBe("cancelled");
	expect(tokens.replace).not.toHaveBeenCalled();
});

it("rejects frames with invalid sizes and incomplete pipes", async () => {
	for (const chunk of [
		Buffer.from([255, 255, 255, 255]),
		Buffer.from([0, 0, 0, 0]),
		packet("incomplete").subarray(0, 5),
	]) {
		await expect(readPackets(Readable.from([chunk])).next()).rejects.toThrow();
	}
});

it("does not fall back to another picker if sharing is revoked before the first response", async () => {
	const { monitor, child } = fixture();
	const result = monitor.open();
	await vi.waitFor(() => expect(child.stdin.readableLength).toBeGreaterThan(0));
	monitor.cancelPending();
	expect(await result).toBe("cancelled");
	expect(child.kill).toHaveBeenCalledOnce();
});

it("does not terminate an active viewer when only future automatic access is disabled", async () => {
	const { monitor, child } = fixture();
	child.stdout.write(
		Buffer.concat([packet('{"result":"requesting"}'), packet('{"result":"ready","token":null}'), packet("image")]),
	);
	expect(await monitor.open()).toBe("ready");
	monitor.cancelPending();
	expect(await monitor.nextFrame()).toEqual(Buffer.from("image"));
	monitor.close();
});

it("stores a first token only after the user and portal have approved the monitor", async () => {
	const { child, tokens, monitor } = fixture();
	const remember = vi.fn(async () => {
		expect(tokens.replace).not.toHaveBeenCalled();
	});
	const opening = monitor.open(remember);
	child.stdout.write(Buffer.concat([packet('{"result":"requesting"}'), packet('{"result":"ready","token":"first"}')]));
	expect(await opening).toBe("ready");
	expect(tokens.read).not.toHaveBeenCalled();
	expect(child.stdin.read().toString()).toBe("null\n");
	expect(remember).toHaveBeenCalledOnce();
	expect(tokens.replace).toHaveBeenCalledWith("first");
	monitor.close();
});
