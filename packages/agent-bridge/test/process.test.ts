import { describe, expect, it } from "vitest";
import { JsonRpcLineClient, type LineProcess } from "../src/process.js";

class FakeLineProcess implements LineProcess {
	private readonly lineListeners = new Set<(line: string) => void>();
	private readonly exitListeners = new Set<
		(exit: { code: number | null; signal?: string | null; error?: string }) => void
	>();
	readonly writes: string[] = [];

	async writeLine(line: string): Promise<void> {
		this.writes.push(line);
	}

	onLine(listener: (line: string) => void): () => void {
		this.lineListeners.add(listener);
		return () => this.lineListeners.delete(listener);
	}

	onExit(listener: (exit: { code: number | null; signal?: string | null; error?: string }) => void): () => void {
		this.exitListeners.add(listener);
		return () => this.exitListeners.delete(listener);
	}

	async close(): Promise<void> {}
	async kill(): Promise<void> {}

	emit(line: string): void {
		for (const listener of this.lineListeners) listener(line);
	}

	exit(): void {
		for (const listener of this.exitListeners) listener({ code: 1 });
	}
}

describe("JsonRpcLineClient", () => {
	it("correlates responses and ignores notifications", async () => {
		const process = new FakeLineProcess();
		const client = new JsonRpcLineClient(process);
		const request = client.request("initialize", { cwd: "/workspace" });
		const frame = JSON.parse(process.writes[0] ?? "{}");
		process.emit(JSON.stringify({ jsonrpc: "2.0", method: "session.status", params: { status: "running" } }));
		process.emit(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: { ok: true } }));
		expect(await request).toEqual({ ok: true });
	});

	it("rejects pending requests when the process exits", async () => {
		const process = new FakeLineProcess();
		const client = new JsonRpcLineClient(process);
		const request = client.request("session/prompt", { sessionId: "s1" });
		process.exit();
		await expect(request).rejects.toThrow("agent process exited with code 1");
	});

	it("maps protocol errors to ordinary Error values", async () => {
		const process = new FakeLineProcess();
		const client = new JsonRpcLineClient(process);
		const request = client.request("session/prompt");
		const frame = JSON.parse(process.writes[0] ?? "{}");
		process.emit(
			JSON.stringify({ jsonrpc: "2.0", id: frame.id, error: { code: -32602, message: "invalid params" } }),
		);
		await expect(request).rejects.toThrow("invalid params (-32602)");
	});
});
