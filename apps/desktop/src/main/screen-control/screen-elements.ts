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

type DisplayBounds = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export function normalizeScreenElements(
	value: unknown,
	display: DisplayBounds,
	query: string | undefined,
): ScreenElement[] {
	const parsed = elementsSchema.safeParse(value);
	if (!parsed.success) return [];
	const needle = query?.trim().toLocaleLowerCase();
	const result: ScreenElement[] = [];
	for (const element of parsed.data) {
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
	let child: ReturnType<typeof execFile> | undefined;
	const output = new Promise<string>((resolve, reject) => {
		child = execFile(
			command,
			[...args],
			{ encoding: "utf8", timeout: 2_000, maxBuffer: 256 * 1024 },
			(error, stdout) => {
				if (error) reject(error);
				else resolve(String(stdout));
			},
		);
	});
	const cancel = () => child?.kill();
	signal.addEventListener("abort", cancel, { once: true });
	try {
		child?.stdin?.end(`${JSON.stringify(request)}\n`);
		return JSON.parse((await output).trim());
	} finally {
		signal.removeEventListener("abort", cancel);
	}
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

export async function locateScreenElements(
	focus: string,
	wayland: boolean,
	display: DisplayBounds,
	query: string | undefined,
	signal: AbortSignal,
): Promise<ScreenElement[]> {
	if (process.platform !== "linux" && process.platform !== "win32") return [];
	const request = { focus, wayland };
	try {
		const raw = process.platform === "linux" ? await runLinux(request, signal) : await runWindows(request, signal);
		return normalizeScreenElements(raw, display, query);
	} catch {
		return [];
	}
}
