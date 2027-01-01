import type { Tool } from "../types.js";

type WrappedFunction<T> = { type: "function"; function: T };
export type OpenAIToolChoice =
	| "auto"
	| "none"
	| "required"
	| { type: "function"; name: string }
	| WrappedFunction<{ name: string }>;

// Gateways may supply a Chat declaration to Responses or vice versa. Keep
// the name, description and schema together when both shapes are present.
function declaration<T extends { name: string }>(value: T | WrappedFunction<T>): T {
	if ("name" in value && typeof value.name === "string" && value.name.trim()) return value;
	if (
		"function" in value &&
		value.type === "function" &&
		typeof value.function?.name === "string" &&
		value.function.name.trim()
	) {
		return value.function;
	}
	throw new Error("Missing function name");
}

export function functionTool(tool: Tool | WrappedFunction<Tool>): Tool {
	return declaration(tool);
}

export function responsesToolChoice(choice: OpenAIToolChoice) {
	if (typeof choice === "string") return choice;
	return { type: "function" as const, name: declaration(choice).name };
}

export function chatToolChoice(choice: OpenAIToolChoice) {
	if (typeof choice === "string") return choice;
	return { type: "function" as const, function: { name: declaration(choice).name } };
}
