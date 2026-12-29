import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Api, Context, Model } from "@567agent/ai";
import { afterEach, beforeEach, expect, it } from "vitest";
import { rememberOfficeSelection, runWithOfficeSelection, takeOfficeLoader } from "./office-attachments.js";
import { parseInteractivePrompt } from "./prompt-request-schema.js";

const chat: Model<Api> = {
	id: "chat",
	provider: "local",
	name: "Chat",
	api: "openai-completions",
	baseUrl: "https://mock.test/v1",
	input: ["text"],
	reasoning: false,
	officeInput: true,
	contextWindow: 8192,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const context: Context = { messages: [{ role: "user", content: "read", timestamp: 1 }] };
let directory: string;
let sender: object;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "office-files-"));
	sender = {};
});
afterEach(async () => rm(directory, { recursive: true, force: true }));

function parseFiles(paths: string[]) {
	return parseInteractivePrompt({
		text: "read",
		modelKey: "local/chat",
		attachments: paths.map((path) => ({ kind: "file", path })),
	});
}

async function load(paths: string[], model = chat, window = sender) {
	return runWithOfficeSelection(window, "session", parseFiles(paths), async () => {
		const loader = takeOfficeLoader(model, context, "session");
		return loader?.(new AbortController().signal) ?? [];
	});
}

it("assigns MIME from the extension and skips unsupported or duplicate files", async () => {
	const formats = {
		DOC: "application/msword",
		xls: "application/vnd.ms-excel",
		ppt: "application/vnd.ms-powerpoint",
		docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
		odt: "application/vnd.oasis.opendocument.text",
		ods: "application/vnd.oasis.opendocument.spreadsheet",
		odp: "application/vnd.oasis.opendocument.presentation",
	};
	const paths = [...Object.keys(formats), "docm", "pdf", "txt"].map((ext) => join(directory, `report.${ext}`));
	await Promise.all(paths.map((path) => writeFile(path, "x")));
	await rememberOfficeSelection(sender, paths);
	expect(await load([...paths, paths[0]])).toEqual(
		Object.entries(formats).map(([ext, mimeType]) => ({
			filename: `report.${ext}`,
			mimeType,
			data: "eA==",
		})),
	);
	expect(await load(paths)).toEqual([]);
});

it("requires the selecting window, current message, session and model, and excludes SSH paths", async () => {
	const file = join(directory, "report.doc");
	await writeFile(file, "private");
	expect(await load([file])).toEqual([]);
	await rememberOfficeSelection(sender, [file]);
	expect(await load([file], chat, {})).toEqual([]);
	const ssh = parseFiles(["ssh://host-id/home/dev/report.doc"]);
	expect(ssh.localFiles).toEqual([]);
	expect(ssh.request.attachments).toEqual([{ kind: "file", path: "/home/dev/report.doc" }]);
	await runWithOfficeSelection(sender, "session", parseFiles([file]), async () => {
		expect(takeOfficeLoader(chat, context, "elsewhere")).toBeUndefined();
		expect(takeOfficeLoader({ ...chat, provider: "elsewhere" }, context, "session")).toBeUndefined();
		expect(
			takeOfficeLoader(chat, { messages: [{ role: "user", content: "other", timestamp: 2 }] }, "session"),
		).toBeUndefined();
		expect(takeOfficeLoader(chat, context, "session")).toBeDefined();
		expect(takeOfficeLoader(chat, context, "session")).toBeUndefined();
	});
});

it("keeps references only on Responses and unadvertised Chat, even after a model switch", async () => {
	const file = join(directory, "report.doc");
	await writeFile(file, "private");
	for (const model of [
		{ ...chat, api: "openai-responses" },
		{ ...chat, officeInput: undefined },
	]) {
		await rememberOfficeSelection(sender, [file]);
		expect(await load([file], model)).toEqual([]);
		expect(await load([file])).toEqual([]);
	}
});

it("skips replaced, missing, empty and oversized originals and enforces the aggregate byte budget", async () => {
	const paths = ["changed", "removed", "empty", "huge", "small", "excess"].map((name) =>
		join(directory, `${name}.ods`),
	);
	const [changed, removed, empty, huge, small, excess] = paths;
	await Promise.all(paths.map((path) => writeFile(path, "x")));
	await truncate(empty, 0);
	await truncate(huge, 12 * 1024 * 1024 + 1);
	await truncate(excess, 12 * 1024 * 1024);
	await rememberOfficeSelection(sender, paths);
	await writeFile(changed, "other");
	await rm(removed);
	expect((await load(paths)).map((file) => file.filename)).toEqual([basename(small)]);
});
