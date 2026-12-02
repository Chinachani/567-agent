import type { AgentHistoryMessage, AgentSessionHistory } from "./contracts.js";
import { type LineProcess, record, text } from "./process.js";
import type { AgentTurnObserver, ExternalAgentSession, ExternalTurnResult } from "./turn.js";

function contentText(value: unknown): string | undefined {
	if (typeof value === "string") return value || undefined;
	if (!Array.isArray(value)) return undefined;
	const output = value
		.map((part) => {
			const row = record(part);
			const type = text(row.type);
			if (type === "text" || type === "thinking") return text(row.text) ?? text(row.thinking) ?? "";
			if (type === "tool_use") {
				const name = text(row.name) ?? "tool";
				const input =
					row.input === undefined ? "" : typeof row.input === "string" ? row.input : JSON.stringify(row.input);
				return [name, input].filter(Boolean).join("\n");
			}
			if (type === "tool_result") return contentText(row.content) ?? "";
			return "";
		})
		.join("");
	return output || undefined;
}

type ClaudePart = { readonly role: "assistant" | "thinking" | "tool" | "user"; readonly text: string };

function contentParts(value: unknown): ClaudePart[] {
	if (typeof value === "string") return value ? [{ role: "assistant", text: value }] : [];
	if (!Array.isArray(value)) return [];
	return value.flatMap((part): ClaudePart[] => {
		const row = record(part);
		switch (text(row.type)) {
			case "text":
				return text(row.text) ? [{ role: "assistant", text: text(row.text)! }] : [];
			case "thinking":
				return text(row.thinking) ? [{ role: "thinking", text: text(row.thinking)! }] : [];
			case "tool_use": {
				const name = text(row.name) ?? "tool";
				const input =
					row.input === undefined ? "" : typeof row.input === "string" ? row.input : JSON.stringify(row.input);
				const value = [name, input].filter(Boolean).join("\n");
				return value ? [{ role: "tool", text: value }] : [];
			}
			case "tool_result": {
				const value = contentText(row.content);
				return value ? [{ role: "tool", text: value }] : [];
			}
			default:
				return [];
		}
	});
}

function eventSessionId(row: Record<string, unknown>): string | undefined {
	return text(row.sessionId) ?? text(row.session_id) ?? text(record(row.message).session_id);
}

function eventTime(row: Record<string, unknown>): number | undefined {
	const raw = row.timestamp;
	if (typeof raw === "number" && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
	if (typeof raw === "string") {
		const parsed = Date.parse(raw);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
}

function modelFrom(row: Record<string, unknown>): string | undefined {
	return text(record(row.message).model) ?? text(row.model);
}

function eventParts(row: Record<string, unknown>): ClaudePart[] {
	const type = text(row.type);
	if (type === "assistant") return contentParts(record(row.message).content);
	if (type === "user")
		return contentParts(record(row.message).content).map((part) => ({ role: "user", text: part.text }));
	if (type === "tool_use" || type === "tool_result")
		return contentParts(record(row.message).content ?? row.content).map((part) => ({
			role: "tool",
			text: part.text,
		}));
	if (type === "content_block_delta") {
		const delta = record(row.delta);
		if (text(delta.thinking)) return [{ role: "thinking", text: text(delta.thinking)! }];
		if (text(delta.text)) return [{ role: "assistant", text: text(delta.text)! }];
		if (text(row.text)) return [{ role: "assistant", text: text(row.text)! }];
	}
	return [];
}

function parseHistory(lines: readonly string[], sessionId: string, cwd: string): AgentSessionHistory {
	const messages: AgentHistoryMessage[] = [];
	let model: string | undefined;
	let modelProvider: string | undefined;
	for (const line of lines) {
		let row: Record<string, unknown>;
		try {
			row = record(JSON.parse(line));
		} catch {
			continue;
		}
		if (eventSessionId(row) && eventSessionId(row) !== sessionId) continue;
		if (row.isSidechain === true || row.isMeta === true) continue;
		const foundModel = modelFrom(row);
		if (foundModel) {
			model = foundModel;
			if (foundModel.toLowerCase().includes("claude")) modelProvider = "anthropic";
		}
		for (const part of eventParts(row)) {
			if (part.role === "user" || part.role === "assistant" || part.role === "thinking" || part.role === "tool")
				messages.push({ role: part.role, text: part.text, at: eventTime(row) });
		}
	}
	const limit = 128 * 1024;
	let remaining = limit;
	const bounded = messages.flatMap((message) => {
		if (remaining <= 0) return [];
		const value = message.text.slice(0, remaining);
		remaining -= value.length;
		return [{ ...message, text: value }];
	});
	return {
		externalSessionId: sessionId,
		cwd,
		model,
		modelProvider,
		messages: bounded,
		truncated: bounded.length < messages.length,
	};
}

interface ActivePrompt {
	readonly resolve: (result: ExternalTurnResult) => void;
	readonly observer: AgentTurnObserver;
	readonly timer: ReturnType<typeof setTimeout>;
	readonly abort: () => void;
	text: string;
}

export async function openClaude(
	process: LineProcess,
	options: { externalSessionId: string },
): Promise<ExternalAgentSession> {
	let active: ActivePrompt | undefined;
	const finish = (result: ExternalTurnResult) => {
		const current = active;
		if (!current) return;
		clearTimeout(current.timer);
		current.observer.signal.removeEventListener("abort", current.abort);
		active = undefined;
		current.resolve(result);
	};
	const unsubscribe = process.onLine((line) => {
		const current = active;
		if (!current) return;
		let row: Record<string, unknown>;
		try {
			row = record(JSON.parse(line));
		} catch {
			return;
		}
		const rowSessionId = eventSessionId(row);
		if (rowSessionId && rowSessionId !== options.externalSessionId) return;
		const type = text(row.type);
		for (const part of eventParts(row)) {
			if (part.role === "assistant") {
				current.text = `${current.text}${part.text}`.slice(0, 64 * 1024);
				current.observer.emit({ type: "text_delta", text: part.text });
			} else if (part.role === "thinking") {
				current.observer.emit({ type: "thinking_delta", text: part.text });
			} else if (part.role === "tool") {
				current.observer.emit({ type: "tool_started", toolName: part.text });
			}
		}
		if (type !== "result") return;
		const error = row.is_error === true || text(row.subtype)?.startsWith("error") === true;
		const resultText = text(row.result);
		finish(
			error
				? {
						status: "failed",
						text: current.text || resultText,
						errorMessage: resultText ?? "Claude Code turn failed",
					}
				: { status: "completed", text: current.text || resultText },
		);
	});
	const exitCleanup = process.onExit((exit) => {
		if (active) finish({ status: "unconfirmed", errorMessage: exit.error ?? "Claude Code process exited" });
	});
	return {
		externalSessionId: options.externalSessionId,
		async prompt(prompt: string, observer: AgentTurnObserver): Promise<ExternalTurnResult> {
			if (active) return { status: "failed", errorMessage: "Claude Code already has an active prompt" };
			const result = await new Promise<ExternalTurnResult>((resolve) => {
				const timer = setTimeout(
					() =>
						finish({ status: "unconfirmed", errorMessage: "Claude Code did not finish within the time limit" }),
					observer.timeoutMs,
				);
				const abort = () => finish({ status: "unconfirmed", errorMessage: "Claude Code prompt was interrupted" });
				active = { resolve, observer, timer, abort, text: "" };
				observer.signal.addEventListener("abort", abort, { once: true });
				void process
					.writeLine(
						JSON.stringify({
							type: "user",
							message: { role: "user", content: [{ type: "text", text: prompt }] },
						}),
					)
					.catch((error: unknown) =>
						finish({
							status: "unconfirmed",
							errorMessage: error instanceof Error ? error.message : String(error),
						}),
					);
			});
			return result;
		},
		close: async () => {
			if (active) finish({ status: "unconfirmed", errorMessage: "Claude Code connection closed" });
			unsubscribe();
			exitCleanup();
			await process.close();
		},
	};
}

export function readClaudeHistory(lines: readonly string[], sessionId: string, cwd: string): AgentSessionHistory {
	return parseHistory(lines, sessionId, cwd);
}
