import { execFile } from "node:child_process";
import { z } from "zod";
import linuxElements from "./linux-elements.py?raw";
import windowsElements from "./windows-elements.ps1?raw";

export interface ScreenElement {
	readonly role: string;
	readonly name: string;
	readonly description?: string;
	readonly automationId?: string;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

const elementSchema = z.object({
	role: z.string().min(1).max(80),
	name: z.string().max(300),
	description: z.string().max(300).optional(),
	automationId: z.string().max(200).optional(),
	x: z.number().finite(),
	y: z.number().finite(),
	width: z.number().finite().positive(),
	height: z.number().finite().positive(),
});
const elementsSchema = z.array(elementSchema).max(160);
const snapshotSchema = z.object({ elements: elementsSchema, complete: z.boolean() });
export interface ElementSnapshot {
	elements: ScreenElement[];
	complete: boolean;
}

type DisplayBounds = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export function normalizeScreenElements(
	value: unknown,
	display: DisplayBounds,
	query: string | undefined,
): ScreenElement[] {
	const parsed = elementsSchema.safeParse(value);
	if (!parsed.success) return [];
	return filterElements(parsed.data, display, query);
}

function filterElements(elements: ScreenElement[], display: DisplayBounds, query?: string) {
	const seen = new Set<string>();
	const needle = query?.trim().toLocaleLowerCase();
	const result: ScreenElement[] = [];
	for (const element of elements) {
		const searchable = [element.role, element.name, element.description, element.automationId]
			.filter(Boolean)
			.join(" ")
			.toLocaleLowerCase();
		if (needle && !searchable.includes(needle)) continue;
		const left = Math.max(element.x, display.x);
		const top = Math.max(element.y, display.y);
		const right = Math.min(element.x + element.width, display.x + display.width);
		const bottom = Math.min(element.y + element.height, display.y + display.height);
		if (right <= left || bottom <= top) continue;
		const key = JSON.stringify(element);
		if (seen.has(key)) continue;
		seen.add(key);
		result.push({
			role: element.role,
			name: element.name,
			...(element.description ? { description: element.description } : {}),
			...(element.automationId ? { automationId: element.automationId } : {}),
			x: (left - display.x) / display.width,
			y: (top - display.y) / display.height,
			width: (right - left) / display.width,
			height: (bottom - top) / display.height,
		});
		if (result.length >= 40) break;
	}
	return result;
}

async function runHelper(
	command: string,
	args: readonly string[],
	request: object,
	signal: AbortSignal,
): Promise<unknown> {
	signal.throwIfAborted();
	const output = await new Promise<string>((resolve, reject) => {
		const child = execFile(
			command,
			[...args],
			{ encoding: "utf8", signal, timeout: 2_000, maxBuffer: 256 * 1024, windowsHide: true },
			(error, stdout) => {
				if (error) reject(error);
				else resolve(String(stdout));
			},
		);
		child.stdin?.on("error", () => child.kill());
		child.stdin?.end(JSON.stringify(request));
	});
	return JSON.parse(output.trim());
}

async function runLinux(request: object, signal: AbortSignal): Promise<unknown> {
	return runHelper("/usr/bin/python3", ["-I", "-c", linuxElements], request, signal);
}

async function runWindows(request: object, signal: AbortSignal): Promise<unknown> {
	const encoded = Buffer.from(windowsElements, "utf16le").toString("base64");
	return runHelper(
		"powershell.exe",
		["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
		request,
		signal,
	);
}

export async function inspectWindowsField(focus: string, inserted: number, signal: AbortSignal) {
	try {
		const marker = await runWindows({ operation: "field", focus, inserted }, signal);
		if (typeof marker === "string" && /^[a-f0-9]{64}$/.test(marker)) return marker;
	} catch {
		signal.throwIfAborted();
	}
}

async function readAccessibility(request: object, signal: AbortSignal) {
	try {
		if (process.platform === "linux") return await runLinux(request, signal);
		if (process.platform === "win32") return await runWindows(request, signal);
	} catch {
		signal.throwIfAborted();
	}
}

export async function readElementFocus(wayland: boolean, signal: AbortSignal) {
	const focus = await readAccessibility({ operation: "focus", wayland }, signal);
	if (typeof focus === "string" && (wayland ? /^[a-f0-9]{64}$/ : /^[1-9][0-9]{0,19}$/).test(focus)) return focus;
}

export function parseElementSnapshot(
	raw: unknown,
	display: DisplayBounds,
	query?: string,
): ElementSnapshot | undefined {
	const parsed = snapshotSchema.safeParse(raw);
	if (!parsed.success) return;
	return { elements: filterElements(parsed.data.elements, display, query), complete: parsed.data.complete };
}

export async function locateScreenElements(
	focus: string,
	wayland: boolean,
	display: DisplayBounds,
	query: string | undefined,
	signal: AbortSignal,
): Promise<ElementSnapshot | undefined> {
	// X11 binds the focus XID and verified multi-monitor geometry in one adapter token.
	if (process.platform === "linux" && !wayland && focus.startsWith("[")) {
		const [xid, region] = JSON.parse(focus);
		focus = String(xid);
		display = region;
	}
	const raw = await readAccessibility({ focus, wayland }, signal);
	return parseElementSnapshot(raw, display, query);
}
