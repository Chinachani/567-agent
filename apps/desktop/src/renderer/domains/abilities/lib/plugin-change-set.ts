import type { PluginChangeSet } from "../types";
export function changeSet<T extends string>(previous: readonly T[], next: readonly T[]): PluginChangeSet<T> {
	const before = new Set(previous);
	const after = new Set(next);
	return {
		added: next.filter((value) => !before.has(value)),
		removed: previous.filter((value) => !after.has(value)),
		retained: next.filter((value) => before.has(value)),
	};
}
