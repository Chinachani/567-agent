export interface StableMarkdownSplit {
	readonly committed: readonly string[];
	readonly tail: string;
}

interface FenceMarker {
	readonly char: "`" | "~";
	readonly len: number;
	readonly markerEnd: number;
	readonly indent: number;
}

function stripLineEnding(line: string): string {
	return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function readFenceMarker(line: string): FenceMarker | null {
	let index = 0;
	while (index < 3 && line[index] === " ") index += 1;
	const char = line[index];
	if (char !== "`" && char !== "~") return null;
	let len = 0;
	while (line[index + len] === char) len += 1;
	if (len < 3) return null;
	return { char, len, indent: index, markerEnd: index + len };
}

function isFenceOpeningLine(line: string): FenceMarker | null {
	const fence = readFenceMarker(line);
	if (!fence) return null;
	// CommonMark：只有反引号围栏的 info string 不能含反引号，波浪线围栏的 info string 可以含 `~`。
	if (fence.char === "`" && line.includes("`", fence.markerEnd)) return null;
	return fence;
}

function isFenceClosingLine(line: string, fenceChar: FenceMarker["char"], fenceLen: number): boolean {
	const fence = readFenceMarker(line);
	if (!fence || fence.char !== fenceChar || fence.len < fenceLen) return false;
	for (let index = fence.markerEnd; index < line.length; index += 1) {
		const char = line[index];
		if (char !== " " && char !== "\t") return false;
	}
	return true;
}

/**
 * Split append-only markdown so completed top-level fenced blocks can be frozen.
 *
 * Freeze closed top-level fences and large runs of independent prose.
 * Indented fences stay in the tail so list items that wrap a code block are not
 * split into two documents. Keep ambiguous blocks (lists, HTML, math, reference
 * links, indented code) together. Only freeze prose at a complete blank line.
 */
export function splitStableMarkdownBlocks(text: string): StableMarkdownSplit {
	// Footnotes have document-wide numbering, including across code fences.
	if (!text || text.includes("[^")) return { committed: [], tail: text };

	const committed: string[] = [];
	let start = 0;
	let index = 0;
	let inFence = false;
	let fenceChar: FenceMarker["char"] = "`";
	let fenceLen = 0;
	let commitOnClose = false;
	let plain = true;

	const commitThrough = (end: number): void => {
		if (end <= start || end > text.length) return;
		const block = text.slice(start, end);
		if (block.trim().length === 0) {
			start = end;
			return;
		}
		committed.push(block);
		start = end;
	};

	while (index < text.length) {
		const lineStart = index;
		const newline = text.indexOf("\n", index);
		const lineEnd = newline === -1 ? text.length : newline + 1;
		const line = stripLineEnding(text.slice(lineStart, newline === -1 ? text.length : newline));

		if (inFence) {
			if (isFenceClosingLine(line, fenceChar, fenceLen)) {
				inFence = false;
				if (commitOnClose && lineEnd < text.length) {
					commitThrough(lineEnd);
					plain = true;
				}
				commitOnClose = false;
			}
			index = lineEnd;
			continue;
		}

		if (plain && /^(?:[ \t]|[-+*>~]|\d+[.)]\s)|[<[$\\`]/.test(line)) plain = false;
		if (plain && !line && lineEnd - start >= 2048 && lineEnd < text.length) commitThrough(lineEnd);
		const opening = isFenceOpeningLine(line);
		if (opening) {
			plain = false;
			inFence = true;
			fenceChar = opening.char;
			fenceLen = opening.len;
			commitOnClose = opening.indent === 0;
		}
		index = lineEnd;
	}

	return { committed, tail: text.slice(start) };
}
