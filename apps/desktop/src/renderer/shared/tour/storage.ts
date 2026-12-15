import { readPreference, writePreference } from "@shared/lib/local-preferences";

export function isTourCompleted(storageKey: string): boolean {
	const completed = readPreference(storageKey);
	// Private mode / blocked storage: treat as completed so we do not loop.
	return completed === undefined || completed === "1";
}

export function markTourCompleted(storageKey: string): void {
	writePreference(storageKey, "1");
}
