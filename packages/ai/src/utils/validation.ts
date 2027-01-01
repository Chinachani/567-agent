import { Ajv, type ErrorObject, type SchemaObject, type ValidateFunction } from "ajv";
import addFormatsModule from "ajv-formats";

// Handle both default and named exports
const addFormats = (addFormatsModule as any).default || addFormatsModule;

import type { Tool, ToolCall } from "../types.js";
import { functionTool } from "./function-tool.js";

export interface ToolArgumentValidationIssue {
	readonly path: string;
	readonly message: string;
}

/** Structured Tool input failure; the message retains the historical detailed diagnostics for direct callers. */
export class ToolArgumentsValidationError extends Error {
	readonly toolName: string;
	readonly issues: readonly ToolArgumentValidationIssue[];

	constructor(
		toolName: string,
		issues: readonly ToolArgumentValidationIssue[],
		receivedArguments: Readonly<Record<string, unknown>>,
	) {
		super(
			`Validation failed for tool "${toolName}":\n${issues.map(formatToolArgumentValidationIssueLine).join("\n")}\n\n` +
				`Received arguments:\n${JSON.stringify(receivedArguments, null, 2)}`,
		);
		this.name = "ToolArgumentsValidationError";
		this.toolName = toolName;
		this.issues = Object.freeze(issues.map((issue) => Object.freeze({ ...issue })));
	}
}

/** Formats only schema paths and constraints, without echoing Tool arguments. */
export function formatToolArgumentValidationIssues(issues: readonly ToolArgumentValidationIssue[]): string {
	return issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
}

// Detect if we're in a browser extension environment with strict CSP
// Chrome extensions with Manifest V3 don't allow eval/Function constructor
const isBrowserExtension = typeof globalThis !== "undefined" && (globalThis as any).chrome?.runtime?.id !== undefined;

// Create a singleton AJV instance with formats (only if not in browser extension)
// AJV requires 'unsafe-eval' CSP which is not allowed in Manifest V3
function createValidator(coerceTypes: boolean): Ajv {
	const validator = new Ajv({
		allErrors: true,
		strict: false,
		coerceTypes,
		discriminator: true,
		addUsedSchema: false,
	});
	addFormats(validator);
	return validator;
}

let ajv: Ajv | undefined;
let coercingAjv: Ajv | undefined;
if (!isBrowserExtension) {
	try {
		ajv = createValidator(false);
	} catch (_e) {
		// AJV initialization failed (likely CSP restriction)
		console.warn("AJV validation disabled due to CSP restrictions");
	}
}

// Tool registries can re-materialize the same schema on each turn. Bound the
// compiled functions even when plugins replace a schema in place.
const validators = new Map<string, { schema: SchemaObject; exact: ValidateFunction; coerce?: ValidateFunction }>();

function compile(compiler: Ajv, schema: SchemaObject): ValidateFunction {
	try {
		return compiler.compile(schema);
	} finally {
		compiler.removeSchema(schema);
	}
}

function toolValidators(compiler: Ajv, parameters: Tool["parameters"]) {
	const key = JSON.stringify(parameters);
	let entry = validators.get(key);
	if (!entry) {
		const schema = withInferredDiscriminators(parameters) as SchemaObject;
		entry = { schema, exact: compile(compiler, schema) };
		if (validators.size >= 128) validators.delete(validators.keys().next().value!);
		validators.set(key, entry);
	}
	return entry;
}

// Ajv mutates values while trying alternate branches. Copy conversions only
// where the original value failed type checking, then revalidate the result.
function copyTypeConversion(target: unknown, source: unknown, pointer: string): void {
	const path = pointer.split("/").slice(1);
	for (const [index, part] of path.entries()) {
		const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
		if (!target || typeof target !== "object" || !Object.hasOwn(target, key)) return;
		if (!source || typeof source !== "object" || !Object.hasOwn(source, key)) return;
		const child = (source as Record<string, unknown>)[key];
		const record = target as Record<string, unknown>;
		if (index === path.length - 1) record[key] = child;
		target = record[key];
		source = child;
	}
}

/**
 * Finds a tool by name and validates the tool call arguments against its TypeBox schema
 * @param tools Array of tool definitions
 * @param toolCall The tool call from the LLM
 * @returns The validated arguments
 * @throws Error if tool is not found or validation fails
 */
export function validateToolCall(tools: Tool[], toolCall: ToolCall): any {
	const tool = tools.find((t) => functionTool(t).name === toolCall.name);
	if (!tool) {
		throw new Error(`Tool "${toolCall.name}" not found`);
	}
	return validateToolArguments(tool, toolCall);
}

/**
 * Validates tool call arguments against the tool's TypeBox schema
 * @param tool The tool definition with TypeBox schema
 * @param toolCall The tool call from the LLM
 * @returns The validated (and potentially coerced) arguments
 * @throws Error with formatted message if validation fails
 */
export function validateToolArguments(tool: Tool, toolCall: ToolCall): any {
	// Skip validation in browser extension environment (CSP restrictions prevent AJV from working)
	if (!ajv || isBrowserExtension) {
		// Trust the LLM's output without validation
		// Browser extensions can't use AJV due to Manifest V3 CSP restrictions
		return toolCall.arguments;
	}

	const checks = toolValidators(ajv, functionTool(tool).parameters);
	const validate = checks.exact;
	const args = structuredClone(toolCall.arguments);
	if (validate(args)) return args;
	const typeErrors = validate.errors?.filter((error) => error.keyword === "type");
	if (typeErrors?.length) {
		const candidate = structuredClone(args);
		coercingAjv ??= createValidator(true);
		checks.coerce ??= compile(coercingAjv, checks.schema);
		checks.coerce(candidate);
		for (const error of typeErrors) copyTypeConversion(args, candidate, error.instancePath);
		if (validate(args)) return args;
	}

	// Format validation errors nicely
	const reportedIssues = validate.errors
		?.filter((error: ErrorObject) => error.keyword !== "if")
		.map(toToolArgumentValidationIssue);
	const issues =
		reportedIssues && reportedIssues.length > 0
			? reportedIssues
			: [{ path: "root", message: "Unknown validation error" }];

	throw new ToolArgumentsValidationError(toolCall.name, issues, toolCall.arguments);
}

function toToolArgumentValidationIssue(error: ErrorObject): ToolArgumentValidationIssue {
	const path = error.instancePath ? error.instancePath.substring(1) : error.params.missingProperty || "root";
	const unexpectedProperty = error.keyword === "additionalProperties" ? error.params.additionalProperty : undefined;
	return {
		path,
		message: `${error.message}${unexpectedProperty ? ` '${unexpectedProperty}'` : ""}`,
	};
}

function formatToolArgumentValidationIssueLine(issue: ToolArgumentValidationIssue): string {
	return `  - ${issue.path}: ${issue.message}`;
}

function withInferredDiscriminators(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(withInferredDiscriminators);
	if (!schema || typeof schema !== "object") return schema;
	const mapped = Object.fromEntries(
		Object.entries(schema).map(([key, value]) => [key, withInferredDiscriminators(value)]),
	);
	const variants = Array.isArray(mapped.oneOf) ? mapped.oneOf : null;
	if (!variants || variants.length < 2 || mapped.discriminator !== undefined) return mapped;
	const propertyName = inferDiscriminatorProperty(variants);
	return propertyName ? { ...mapped, discriminator: { propertyName } } : mapped;
}

function inferDiscriminatorProperty(variants: readonly unknown[]): string | null {
	const firstProperties = schemaProperties(variants[0]);
	if (!firstProperties) return null;
	for (const propertyName of Object.keys(firstProperties)) {
		const values = variants.map((variant) => discriminatorValue(variant, propertyName));
		if (values.every((value) => value !== null) && new Set(values).size === values.length) {
			return propertyName;
		}
	}
	return null;
}

function discriminatorValue(variant: unknown, propertyName: string): string | null {
	if (!variant || typeof variant !== "object" || Array.isArray(variant)) return null;
	const record = variant as Record<string, unknown>;
	if (!Array.isArray(record.required) || !record.required.includes(propertyName)) return null;
	const property = schemaProperties(variant)?.[propertyName];
	if (!property || typeof property !== "object" || Array.isArray(property)) return null;
	const value = (property as Record<string, unknown>).const;
	return typeof value === "string" ? value : null;
}

function schemaProperties(schema: unknown): Record<string, unknown> | null {
	if (!schema || typeof schema !== "object" || Array.isArray(schema)) return null;
	const properties = (schema as Record<string, unknown>).properties;
	return properties && typeof properties === "object" && !Array.isArray(properties)
		? (properties as Record<string, unknown>)
		: null;
}
