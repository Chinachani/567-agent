import { record, text } from "./process.js";

// IDs are sent back to the client. Truncating one can select a different model or effort.
export function modelId(value: unknown): string | undefined {
	const id = text(value);
	return id && id.length <= 512 ? id : undefined;
}

export function reasoningId(value: unknown): string | undefined {
	const id = text(value);
	return id && id.length <= 128 ? id : undefined;
}

export function optionLabel(value: string): string {
	return value.slice(0, 256).replace(/[\uD800-\uDBFF]$/u, "");
}

export function reasoningOptions(entries: Iterable<unknown>, idField: "value" | "reasoningEffort") {
	const options = new Map<string, { id: string; label: string }>();
	for (const entry of entries) {
		const row = record(entry);
		const id = reasoningId(row[idField]);
		if (!id || options.has(id)) continue;
		const label = idField === "value" ? optionLabel(text(row.name) ?? id) : id;
		options.set(id, { id, label });
		if (options.size === 32) break;
	}
	return Array.from(options.values());
}
