import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/external-agent.mjs", import.meta.url));
let root: string;
let cwd: string;
let bin: string;
let log: string;
const children = new Set<ChildProcessWithoutNullStreams>();

beforeEach(async () => {
	// Node and Bun can return different spellings for a Windows 8.3 temporary path.
	root = await mkdtemp(join(await realpath(tmpdir()), "agent567-bridge-"));
	cwd = join(root, "sample project");
	bin = join(root, "bin");
	log = join(root, "fixture.jsonl");
	await Promise.all([mkdir(cwd), mkdir(bin)]);
	await Promise.all(
		["dsh", "pi", "codex", "agy", "opencode", "claude"].map((client) => {
			const win = process.platform === "win32";
			const script = win
				? `@echo off\r\n"${process.execPath}" "${fixture}" ${client} %*\r\n`
				: `#!/bin/sh\nexec "${process.execPath}" "${fixture}" ${client} "$@"\n`;
			return writeFile(join(bin, win ? `${client}.cmd` : client), script, { mode: 0o700 });
		}),
	);
});

afterEach(async () => {
	for (const child of children) child.kill();
	await rm(root, { force: true, recursive: true });
});

interface Frame {
	type: string;
	status?: string;
	text?: string;
	client?: string;
	resumable?: boolean;
	taskId?: string;
	sessionId?: string;
	externalSessionId?: string;
	executionId?: string;
	attempt?: number;
	errorMessage?: string;
	event?: { type: string; text?: string };
	groups?: { cwd: string; sessions: Frame[] }[];
}

function start(args: string[], observe?: (frame: Frame, child: ChildProcessWithoutNullStreams) => void) {
	const child = spawn("bun", ["run", cli, "agents", ...args], {
		cwd,
		env: {
			...process.env,
			PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
			AGENT567_CODING_AGENT_DIR: join(root, "data"),
			BRIDGE_FIXTURE_LOG: log,
		},
		stdio: "pipe",
	});
	children.add(child);
	const frames: Frame[] = [];
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
		stdout += chunk;
		const lines = stdout.split("\n");
		stdout = lines.pop() ?? "";
		for (const line of lines) {
			const frame: Frame = JSON.parse(line);
			frames.push(frame);
			observe?.(frame, child);
		}
	});
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
		stderr += chunk;
	});
	return new Promise<{ code: number | null; frames: Frame[]; stderr: string }>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code) => {
			children.delete(child);
			resolve({ code, frames, stderr });
		});
	});
}

function taskId(run: { frames: Frame[] }): string {
	const task = run.frames.at(-1)?.taskId;
	if (!task) throw new Error("Missing result task ID");
	return task;
}

describe("567-agent agents", () => {
	it.each(["antigravity", "opencode"])(
		"creates and resumes a native %s ACP session with its selected model",
		async (client) => {
			const initial = await start(["run", client, "--model", "hydrogen-high", "--prompt", "ping"]);
			expect(initial.frames.at(-1)).toMatchObject({
				status: "completed",
				model: "hydrogen-high",
				text: "fixture:ping",
			});
			const previous = initial.frames.at(-1);
			const check = await start(["status", taskId(initial)]);
			expect(check.frames).toEqual([previous]);
			const resume = await start(["resume", taskId(initial), "--prompt", "follow up"]);
			expect(resume.frames.at(-1)).toMatchObject({
				status: "completed",
				model: "hydrogen-high",
				externalSessionId: previous?.externalSessionId,
				text: "fixture:follow up",
			});
			const rejected = await start(["run", client, "--model", "missing-model", "--prompt", "do not send"]);
			expect(rejected.frames.at(-1)).toMatchObject({
				status: "failed",
				errorMessage: expect.stringContaining("missing-model"),
			});
			const wireLog = await readFile(log, "utf8");
			expect(wireLog).not.toContain("do not send");
		},
		20_000,
	);

	it("reports an Antigravity account limit as a failed run and keeps a disconnected delivery unconfirmed", async () => {
		const quota = await start(["run", "antigravity", "--prompt", "quota"]);
		expect(quota.code).toBe(1);
		expect(quota.frames.at(-1)).toMatchObject({
			status: "failed",
			resumable: false,
			errorMessage: expect.stringContaining("Individual quota reached"),
		});
		const lost = await start(["run", "antigravity", "--prompt", "disconnect", "--timeout-ms", "2000"]);
		expect(lost.code).toBe(2);
		expect((await start(["status", taskId(lost)])).frames.at(-1)).toMatchObject({
			status: "unconfirmed",
			resumable: false,
		});
		const wireLog = await readFile(log, "utf8");
		expect(wireLog.match(/"text":"disconnect"/gu)).toHaveLength(1);
	}, 20_000);

	it("persists ACP turn usage across CLI restarts and distinguishes zero from an absent measurement", async () => {
		const first = await start(["run", "antigravity", "--prompt", "usage hit"]);
		const task = taskId(first);
		const reported = first.frames.at(-1);
		expect(reported, first.stderr).toMatchObject({
			status: "completed",
			usage: {
				inputTokens: 40,
				outputTokens: 12,
				cachedReadTokens: 24,
				cachedWriteTokens: 0,
				thoughtTokens: 4,
				totalTokens: 52,
			},
		});
		expect((await start(["status", task])).frames).toEqual([reported]);
		const zero = await start(["resume", task, "--prompt", "usage zero"]);
		expect(zero.frames.at(-1)).toHaveProperty("usage", { cachedReadTokens: 0, cachedWriteTokens: 0 });
		const missing = await start(["resume", task, "--prompt", "follow up"]);
		expect(missing.frames.at(-1)).toMatchObject({ status: "completed" });
		expect(missing.frames.at(-1)).not.toHaveProperty("usage");
		expect((await start(["status", task])).frames).toEqual([missing.frames.at(-1)]);
	}, 20_000);

	it("reopens the same Claude Code session ID after a CLI restart", async () => {
		const first = await start(["run", "claude", "--prompt", "ping", "--timeout-ms", "2000"]);
		expect(first.frames.at(-1)).toMatchObject({ status: "completed", text: "fixture:ping" });
		const followUp = await start(["resume", taskId(first), "--prompt", "follow up", "--timeout-ms", "2000"]);
		expect(followUp.frames.at(-1)).toMatchObject({
			status: "completed",
			text: "fixture:follow up",
			externalSessionId: first.frames.at(-1)?.externalSessionId,
		});
	}, 20_000);

	it.each(["dsh", "pi", "codex"])(
		"runs %s, lists the grouped session, reopens it and deduplicates both requests",
		async (client) => {
			const prompt = "first\u2028part";
			const request = randomUUID();
			const followUp = randomUUID();
			const run = await start(["run", client, "--request-id", request, "--prompt", prompt, "--timeout-ms", "2000"]);
			expect(run.stderr).toBe("");
			expect(run.code, JSON.stringify(run.frames.at(-1))).toBe(0);
			expect(run.frames.filter(({ event }) => event?.type === "text_delta").map(({ event }) => event?.text)).toEqual(
				[`fixture:${prompt}`],
			);
			const result = run.frames.at(-1);
			expect(result).toMatchObject({
				taskId: request,
				status: "completed",
				text: `fixture:${prompt}`,
				resumable: true,
			});
			const listed = await start(["list", "--client", client, "--cwd", cwd]);
			expect(listed.frames[0]?.groups).toEqual([
				{ cwd: await realpath(cwd), sessions: [expect.objectContaining({ client, taskId: request })] },
			]);
			const resume = ["resume", request, "--request-id", followUp, "--prompt", "second", "--timeout-ms", "2000"];
			const next = await start(resume);
			expect(next.stderr).toBe("");
			expect(next.code).toBe(0);
			expect(next.frames.at(-1)).toMatchObject({
				attempt: 2,
				text: "fixture:second",
				sessionId: result?.sessionId,
				externalSessionId: result?.externalSessionId,
			});
			expect(next.frames.at(-1)?.executionId).not.toBe(result?.executionId);
			const wireLog = await readFile(log, "utf8");
			expect(wireLog).toContain("decision");
			expect((await start(resume)).frames).toEqual([next.frames.at(-1)]);
			expect((await start(["run", client, "--request-id", request, "--prompt", prompt])).frames).toEqual([result]);
			expect(await readFile(log, "utf8")).toBe(wireLog);
		},
		30_000,
	);

	it("reads a project-scoped native Codex page with groups, without resuming a thread", async () => {
		const result = await start(["catalog", "codex", "--cwd", cwd]);
		expect(result.code, result.stderr).toBe(0);
		expect(result.frames).toEqual([
			{
				type: "catalog",
				client: "codex",
				cwd: await realpath(cwd),
				nextCursor: "next-fixture",
				groups: [
					{
						section: { id: "category-1", name: "Work" },
						sessions: [expect.objectContaining({ externalSessionId: "grouped", title: "Fix project" })],
					},
					{ sessions: [expect.objectContaining({ externalSessionId: "ungrouped", title: "Recent session" })] },
				],
			},
		]);
		expect((await start(["catalog", "codex", "--cwd", cwd, "--cursor", "next-fixture"])).frames[0]?.groups).toEqual(
			[],
		);
		const wireLog = await readFile(log, "utf8");
		expect(wireLog).not.toMatch(/thread\/(?:start|resume)|turn\/start/u);
	}, 20_000);

	it("keeps a lost admission unconfirmed after restart and refuses to replay", async () => {
		const run = await start(["run", "codex", "--prompt", "lose-ack", "--timeout-ms", "2000"]);
		expect(run.code).toBe(2);
		expect(run.frames.at(-1)).toMatchObject({
			status: "unconfirmed",
			resumable: false,
			errorMessage: expect.stringContaining("malformed JSON"),
		});
		const id = taskId(run);
		expect((await start(["status", id])).frames[0]?.status).toBe("unconfirmed");
		expect((await start(["resume", id, "--prompt", "repeat"])).stderr).toContain("no confirmed resumable session");
		expect((await readFile(log, "utf8")).match(/"method":"turn\/start"/gu)).toHaveLength(1);
	}, 20_000);

	it.runIf(process.platform !== "win32")(
		"interrupts only the admitted Codex turn and blocks a concurrent duplicate",
		async () => {
			const request = randomUUID();
			const args = ["run", "codex", "--request-id", request, "--prompt", "hold", "--timeout-ms", "10000"];
			let duplicate: Awaited<ReturnType<typeof start>> | undefined;
			const active = await start(args, (frame, child) => {
				if (frame.event?.type !== "text_delta") return;
				void start(args).then((result) => {
					duplicate = result;
					child.kill("SIGINT");
				});
			});
			expect(duplicate?.frames.at(-1)).toMatchObject({ taskId: request, status: "unconfirmed" });
			expect(duplicate?.code).toBe(2);
			expect(active.code).toBe(130);
			expect(active.frames.at(-1)).toMatchObject({ status: "cancelled", resumable: true });
			const wireLog = await readFile(log, "utf8");
			expect(wireLog.match(/"method":"turn\/start"/gu)).toHaveLength(1);
			expect(wireLog).toContain('"method":"turn/interrupt"');
		},
		20_000,
	);

	it.runIf(process.platform !== "win32").each([
		{ client: "dsh", status: "unconfirmed", code: 2 },
		{ client: "pi", status: "cancelled", code: 130 },
	])(
		"reports $status after interrupting $client",
		async ({ client, status, code }) => {
			const result = await start(["run", client, "--prompt", "hold", "--timeout-ms", "10000"], (frame, child) => {
				if (frame.event?.type === "text_delta") child.kill("SIGINT");
			});
			expect(result.frames.at(-1)).toMatchObject({ status, text: "fixture:hold" });
			expect(result.code).toBe(code);
		},
		20_000,
	);

	it.runIf(process.platform !== "win32")(
		"preserves the attempt when the CLI is killed before it can store a result",
		async () => {
			const request = randomUUID();
			const args = ["run", "codex", "--request-id", request, "--prompt", "hold", "--timeout-ms", "10000"];
			const active = await start(args, (frame, child) => {
				if (frame.event?.type === "text_delta") child.kill("SIGKILL");
			});
			expect(active.frames.at(-1)?.type).toBe("event");
			const result = await start(args);
			expect(result.code).toBe(2);
			expect(result.frames.at(-1)).toMatchObject({ taskId: request, status: "unconfirmed", resumable: false });
			expect((await readFile(log, "utf8")).match(/"method":"turn\/start"/gu)).toHaveLength(1);
		},
		20_000,
	);

	it("distinguishes a terminal Codex failure from transport uncertainty", async () => {
		const run = await start(["run", "codex", "--prompt", "fail"]);
		expect(run.code).toBe(1);
		expect(run.frames.at(-1)).toMatchObject({ status: "failed", errorMessage: "Codex provider failed" });
	});

	it("settles a Pi command handled without model work", async () => {
		const run = await start(["run", "pi", "--prompt", "handled", "--timeout-ms", "2000"]);
		expect(run.code, JSON.stringify(run.frames.at(-1))).toBe(0);
		expect(run.frames.at(-1)).toMatchObject({ status: "completed", resumable: false });
	});
});
