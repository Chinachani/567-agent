export interface DirectImageCommand {
	prompt: string;
}

/** Parses the explicit desktop direct-image command. Ordinary image requests stay model-routed. */
export function parseDirectImageCommand(text: string): DirectImageCommand | null {
	const trimmed = text.trim();
	const match = /^\/(?:image|draw|绘图|画图|生图)(?:\s+([\s\S]*))?$/i.exec(trimmed);
	if (!match?.[1]?.trim()) return null;
	return { prompt: match[1].trim() };
}
