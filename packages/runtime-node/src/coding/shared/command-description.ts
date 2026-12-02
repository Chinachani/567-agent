import type { CommandToolName } from "./command-tool.js";

export function createCommandToolDescription(toolName: CommandToolName): string {
	const platformNote =
		toolName === "shell"
			? "\n\nOn Windows, this tool uses PowerShell 7 (pwsh) when it is installed and falls back to Windows PowerShell 5 only when PowerShell 7 is unavailable."
			: "";
	return `Execute a ${toolName} command in the current working directory. Returns stdout and stderr. Output may be truncated and saved to a temporary file. Supports foreground execution, timeout, and managed background execution.${platformNote}`;
}
