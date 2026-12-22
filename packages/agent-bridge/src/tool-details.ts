import type { AgentHistoryMessage } from "./contracts.js";
import { record, text } from "./process.js";

/** Keep displayable arguments only. Raw client objects may include environment and authentication data. */
export function toolInputText(input: unknown): string | undefined {
	const fields = record(input);
	const display = Object.entries(fields).filter(
		([key, value]) =>
			[
				"command",
				"cmd",
				"filePath",
				"file_path",
				"path",
				"pattern",
				"query",
				"directory",
				"cwd",
				"description",
				"CommandLine",
				"AbsolutePath",
			].includes(key) &&
			typeof value === "string" &&
			value.length > 0,
	);
	return display.length ? JSON.stringify(Object.fromEntries(display), null, 2).slice(0, 4096) : undefined;
}

export function toolStatus(value: unknown): AgentHistoryMessage["toolStatus"] {
	const status = text(value) ?? text(record(value).status) ?? text(record(value).state);
	switch (status) {
		case "pending":
			return "pending";
		case "running":
		case "in_progress":
			return "in_progress";
		case "completed":
			return "completed";
		case "error":
		case "failed":
			return "failed";
	}
}
