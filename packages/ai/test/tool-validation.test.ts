import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import { ToolArgumentsValidationError, validateToolArguments } from "../src/utils/validation.js";

describe("tool argument validation", () => {
	it("preserves exact union members even when a sibling requires numeric coercion", () => {
		const tool = {
			name: "configure",
			description: "Set options",
			parameters: Type.Object({
				flag: Type.Union([Type.Null(), Type.Boolean()]),
				offset: Type.Union([Type.Null(), Type.Integer()]),
				label: Type.Union([Type.Null(), Type.String()]),
				rows: Type.Array(Type.Union([Type.String(), Type.Number()])),
				"page/size~": Type.Integer(),
			}),
		};
		const input = { flag: false, offset: 0, label: "", rows: [3, "5"], "page/size~": "7" };
		const call = { type: "toolCall" as const, id: "one", name: tool.name, arguments: input };
		expect(validateToolArguments(tool, call)).toEqual({ ...input, "page/size~": 7 });
		expect(input["page/size~"]).toBe("7");
	});

	it("keeps referenced nullable unions intact on repeated calls and rejects invalid inputs", () => {
		const tool = {
			name: "append",
			description: "Append row",
			parameters: Type.Object({
				value: Type.Unsafe({
					anyOf: [
						{ type: "string", nullable: true },
						{ type: "number", $id: "urn:test:amount" },
					],
				}),
			}),
		};
		function validate(value: unknown) {
			return validateToolArguments(tool, { type: "toolCall", id: "two", name: tool.name, arguments: { value } });
		}
		expect(validate(42)).toEqual({ value: 42 });
		expect(validate(null)).toEqual({ value: null });
		expect(() => validate({})).toThrow(ToolArgumentsValidationError);
	});

	it("reports only the selected discriminated operation branch", () => {
		const tool = {
			name: "edit",
			description: "Apply typed operations",
			parameters: Type.Object({
				operations: Type.Array(
					Type.Unsafe({
						oneOf: [
							Type.Object({ type: Type.Literal("add"), nodeId: Type.String() }, { additionalProperties: false }),
							Type.Object(
								{ type: Type.Literal("connect"), sourceNodeId: Type.String(), targetNodeId: Type.String() },
								{ additionalProperties: false },
							),
						],
					}),
				),
			}),
		};

		try {
			validateToolArguments(tool, {
				type: "toolCall",
				id: "call",
				name: "edit",
				arguments: { operations: [{ type: "connect", sourceNodeId: "source" }] },
			});
			expect.unreachable("expected validation failure");
		} catch (error) {
			const message = String(error);
			expect(message).toContain("must have required property 'targetNodeId'");
			expect(message).not.toContain("must have required property 'nodeId'");
			expect(message).not.toContain("must be equal to constant");
		}
	});

	it("names an unexpected property instead of returning an opaque additional-properties error", () => {
		const tool = {
			name: "edit",
			description: "Apply one operation",
			parameters: Type.Object({
				operation: Type.Object(
					{ type: Type.Literal("configure"), semanticRole: Type.Optional(Type.String()) },
					{ additionalProperties: false },
				),
			}),
		};

		expect(() =>
			validateToolArguments(tool, {
				type: "toolCall",
				id: "call",
				name: "edit",
				arguments: { operation: { type: "configure", role: "referenceImages" } },
			}),
		).toThrow("must NOT have additional properties 'role'");
	});

	it("exposes structured issues while preserving the existing detailed message", () => {
		const tool = {
			name: "write",
			description: "Write a file",
			parameters: Type.Object({
				path: Type.String(),
				content: Type.String(),
				description: Type.Optional(Type.String({ maxLength: 10 })),
			}),
		};

		try {
			validateToolArguments(tool, {
				type: "toolCall",
				id: "call",
				name: "write",
				arguments: { path: "report.md", description: "far too long", privateContent: "do not expose" },
			});
			expect.unreachable("expected validation failure");
		} catch (error) {
			expect(error).toBeInstanceOf(ToolArgumentsValidationError);
			if (!(error instanceof ToolArgumentsValidationError)) return;
			expect(error.toolName).toBe("write");
			expect(error.issues).toEqual([
				{ path: "content", message: "must have required property 'content'" },
				{ path: "description", message: "must NOT have more than 10 characters" },
			]);
			expect(error.message).toContain('Validation failed for tool "write"');
			expect(error.message).toContain("do not expose");
		}
	});
});
