import { readPreference, writePreference } from "@shared/lib/local-preferences";
import { LAST_ACTIVE_SESSION_STORAGE_KEY } from "../store/last-active-session-storage";
import { CAPABILITIES_TOUR_STORAGE_KEY, SIDEBAR_TOUR_STORAGE_KEY } from "../tour/constants";

/** First-run setup wizard completion — show once, skip/finish both write this. */
export const SETUP_WIZARD_STORAGE_KEY = "agent567-setup-wizard-completed";

export const SETUP_WIZARD_COMPLETED_EVENT = "agent567-setup-wizard-completed";

/** Re-open the setup wizard from Settings (does not clear the completed flag). */
export const SETUP_WIZARD_OPEN_EVENT = "agent567-setup-wizard-open";

/**
 * Signals that the user already used the app before this wizard shipped.
 * Avoid forcing the wizard on upgrade installs.
 * Keys must only appear after real prior usage (not set on brand-new first launch).
 */
const PRIOR_USAGE_STORAGE_KEYS = [
	SIDEBAR_TOUR_STORAGE_KEY,
	CAPABILITIES_TOUR_STORAGE_KEY,
	LAST_ACTIVE_SESSION_STORAGE_KEY,
] as const;

export function isSetupWizardCompleted(): boolean {
	const completed = readPreference(SETUP_WIZARD_STORAGE_KEY);
	// Blocked storage must not loop the wizard on every startup.
	if (completed === undefined || completed === "1") return true;
	if (!PRIOR_USAGE_STORAGE_KEYS.some((key) => readPreference(key))) return false;
	writePreference(SETUP_WIZARD_STORAGE_KEY, "1");
	return true;
}

export function markSetupWizardCompleted(): void {
	writePreference(SETUP_WIZARD_STORAGE_KEY, "1");
	window.dispatchEvent(new Event(SETUP_WIZARD_COMPLETED_EVENT));
}

/** Open the setup wizard again (e.g. from Settings → General). */
export function openSetupWizard(): void {
	window.dispatchEvent(new Event(SETUP_WIZARD_OPEN_EVENT));
}
