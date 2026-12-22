import type { CodingAgentRuntimeToolRegistration } from "@567agent/coding-agent/runtime";
import type { RuntimeToolDefinition } from "@567agent/runtime-core/kernel";
import { type Static, type TObject, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { desktopScreenControl } from "./desktop-screen-control-service.js";
import { SCREEN_DESCRIPTIONS, screenToolAvailable } from "./screen-turn.js";

const strict = { additionalProperties: false } as const;
const coordinate = Type.Number({ minimum: 0, maximum: 1 });
const point = { x: coordinate, y: coordinate };
const empty = Type.Object({}, strict);
const inputSchema = Type.Object(
	{
		observationId: Type.String({ minLength: 1, maxLength: 80 }),
		action: Type.Union([
			Type.Object({ action: Type.Literal("move"), ...point }, strict),
			Type.Object({ action: Type.Literal("click"), ...point }, strict),
			Type.Object(
				{
					action: Type.Literal("scroll"),
					...point,
					steps: Type.Union([
						Type.Integer({ minimum: -5, maximum: -1 }),
						Type.Integer({ minimum: 1, maximum: 5 }),
					]),
				},
				strict,
			),
			Type.Object(
				{
					action: Type.Literal("text"),
					text: Type.String({
						minLength: 1,
						maxLength: 120,
						pattern: "^[^\\x00-\\x1f\\x7f-\\x9f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]+$",
					}),
				},
				strict,
			),
			Type.Object(
				{
					action: Type.Literal("key"),
					code: Type.Union(
						["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].map(
							(key) => Type.Literal(key),
						),
					),
				},
				strict,
			),
		]),
	},
	strict,
);
export type ScreenInputRequest = Static<typeof inputSchema>;
const locateSchema = Type.Object(
	{
		observationId: Type.String({ minLength: 1, maxLength: 80 }),
		query: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
	},
	strict,
);
export type ScreenLocateRequest = Static<typeof locateSchema>;

function define<S extends TObject>(
	name: keyof typeof SCREEN_DESCRIPTIONS,
	schema: S,
	execute: RuntimeToolDefinition<Static<S>>["execute"],
): CodingAgentRuntimeToolRegistration {
	return {
		scopeUse: ["conversation", "project"],
		isAvailable: () => screenToolAvailable(name === "screen_input"),
		category: "external",
		resultProjection: "preserve",
		tool: {
			name,
			label: name,
			description: SCREEN_DESCRIPTIONS[name],
			inputSchema: schema,
			validateInput(input) {
				if (!Value.Check(schema, input)) throw new Error(`Invalid ${name} parameters.`);
				return input as Static<S>;
			},
			execute,
		},
	};
}

export function createScreenControlTools(
	service = desktopScreenControl,
): readonly CodingAgentRuntimeToolRegistration[] {
	return [
		define("screen_observe", empty, (request) => service.observe(request)),
		define("screen_input", inputSchema, (request) => service.input(request)),
		define("screen_locate", locateSchema, (request) => service.locate(request)),
		define("screen_stop", empty, (request) => service.stop(request)),
	];
}
