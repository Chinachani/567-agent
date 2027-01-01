import type { McpAvailableTool, McpServerConfigData } from "@preload/api-types/mcp";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { ipcErrorMessage } from "@shared/lib/ipc-error";
import { useEffect, useState } from "react";
import { redactSensitiveText } from "../../../../shared/sentry-privacy";

export function useMcpToolsModel(serverName: string, enabled: boolean, server: McpServerConfigData | undefined) {
	// Saving only the selection must keep the preview, scroll position and focused button intact.
	const revision = server && JSON.stringify({ ...server, pinnedTools: undefined });
	const [attempt, setAttempt] = useState(0);
	const [state, setState] = useState<{
		tools: McpAvailableTool[];
		phase: "loading" | "ready" | "error";
		error?: string;
	}>({
		tools: [],
		phase: "loading",
	});
	useEffect(() => {
		// Configuration changes and explicit retries start a fresh discovery.
		void revision;
		void attempt;
		let active = true;
		setState({ tools: [], phase: "loading" });
		if (enabled) {
			void waitForCommittedPaint().then(async () => {
				if (!active) return;
				try {
					const tools = await window.agent567.mcp.listTools(serverName);
					if (active) setState({ tools, phase: "ready" });
				} catch (reason) {
					const error =
						reason instanceof Error || typeof reason === "string" ? ipcErrorMessage(reason) : undefined;
					if (active)
						setState({ tools: [], phase: "error", error: error ? redactSensitiveText(error) : undefined });
				}
			});
		}
		return () => {
			active = false;
		};
	}, [serverName, enabled, revision, attempt]);
	return { ...state, retry: () => setAttempt((value) => value + 1) };
}
