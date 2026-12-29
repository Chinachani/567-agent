import { AsyncLocalStorage } from "node:async_hooks";
import { constants, type Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename, extname, normalize } from "node:path";
import type { Api, Context, Model, StreamOptions } from "@567agent/ai";
import type { InteractivePrompt } from "./prompt-request-schema.js";

const OFFICE_MIME = new Map([
	[".doc", "application/msword"],
	[".xls", "application/vnd.ms-excel"],
	[".ppt", "application/vnd.ms-powerpoint"],
	[".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
	[".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
	[".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
	[".odt", "application/vnd.oasis.opendocument.text"],
	[".ods", "application/vnd.oasis.opendocument.spreadsheet"],
	[".odp", "application/vnd.oasis.opendocument.presentation"],
]);
const MAX_BYTES = 12 * 1024 * 1024;
const MAX_SELECTIONS = 32;
const SELECTION_TTL = 30 * 60_000;

interface Selection {
	path: string;
	mimeType: string;
	stat: Stats;
	expires: number;
}

// A path reference alone (including one restored from history) never authorizes a read.
const selections = new WeakMap<object, Map<string, Selection>>();

export async function rememberOfficeSelection(sender: object, paths: readonly string[]): Promise<void> {
	const pending = selections.get(sender) ?? new Map<string, Selection>();
	selections.set(sender, pending);
	const office = paths
		.flatMap((path) => {
			const mimeType = OFFICE_MIME.get(extname(path).toLowerCase());
			return mimeType ? [{ path, mimeType }] : [];
		})
		.slice(0, MAX_SELECTIONS);
	const selected = await Promise.all(
		office.map(async (file) => ({
			...file,
			stat: await lstat(file.path).catch(() => undefined),
		})),
	);
	for (const { path, stat, mimeType } of selected) {
		const key = normalize(path);
		pending.delete(key);
		if (!stat?.isFile() || !stat.size || stat.size > MAX_BYTES) continue;
		if (pending.size >= MAX_SELECTIONS) pending.delete(pending.keys().next().value!);
		pending.set(key, { path, stat, mimeType, expires: Date.now() + SELECTION_TTL });
	}
}

interface OfficeTurn {
	sessionId: string;
	modelKey?: string;
	text: string;
	files: Selection[];
}

const localTurn = new AsyncLocalStorage<OfficeTurn | undefined>();

export async function runWithOfficeSelection<T>(
	sender: object,
	sessionId: string,
	{ request, localFiles }: InteractivePrompt,
	run: () => Promise<T>,
): Promise<T> {
	const pending = selections.get(sender);
	if (!pending?.size) return localTurn.run(undefined, run);
	const files: Selection[] = [];
	let remaining = MAX_BYTES;
	for (const path of localFiles) {
		const key = normalize(path);
		const file = pending.get(key);
		if (!file) continue;
		pending.delete(key);
		if (file.expires <= Date.now() || file.stat.size > remaining) continue;
		remaining -= file.stat.size;
		files.push(file);
	}
	if (!files.length) return localTurn.run(undefined, run);
	const turn = { sessionId, modelKey: request.modelKey, text: request.text, files };
	try {
		return await localTurn.run(turn, run);
	} finally {
		turn.files = [];
	}
}

function sameFile(a: Stats, b: Stats): boolean {
	return (
		b.isFile() &&
		a.dev === b.dev &&
		a.ino === b.ino &&
		a.size === b.size &&
		a.mtimeMs === b.mtimeMs &&
		a.ctimeMs === b.ctimeMs
	);
}

async function readOriginal(file: Selection, signal: AbortSignal): Promise<string | undefined> {
	const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		if (!sameFile(file.stat, await handle.stat())) return;
		const data = Buffer.alloc(file.stat.size);
		let offset = 0;
		while (offset < data.length) {
			signal.throwIfAborted();
			const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
			if (!bytesRead) return;
			offset += bytesRead;
		}
		if (sameFile(file.stat, await handle.stat())) return data.toString("base64");
	} finally {
		await handle.close();
	}
}

export function takeOfficeLoader(
	model: Model<Api>,
	context: Context,
	sessionId?: string,
): StreamOptions["loadOfficeFiles"] {
	const turn = localTurn.getStore();
	if (!turn?.files.length || turn.sessionId !== sessionId) return;
	if (turn.modelKey && turn.modelKey !== `${model.provider}/${model.id}`) return;
	const user = context.messages.at(-1);
	if (user?.role !== "user") return;
	const text =
		typeof user.content === "string" ? user.content : user.content.find((part) => part.type === "text")?.text;
	if (text !== turn.text) return;
	const files = turn.files;
	turn.files = [];
	if (model.api !== "openai-completions" || model.officeInput !== true) return;
	return async (signal) => {
		const originals = [];
		for (const file of files) {
			signal.throwIfAborted();
			// Missing or replaced files retain the normal attachment reference and skill path.
			const data = await readOriginal(file, signal).catch(() => undefined);
			signal.throwIfAborted();
			if (data) originals.push({ filename: basename(file.path), mimeType: file.mimeType, data });
		}
		return originals;
	};
}
