// @vitest-environment jsdom
import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadShortcutBindings, resetAllShortcuts } from "../lib/shortcuts";
import { isSetupWizardCompleted } from "../setup-wizard/storage";
import { applyInitialTheme } from "../theme/apply";
import { getStoredSidebarStyle, setStoredSidebarStyle } from "../theme/sidebar-style";
import { SIDEBAR_TOUR_STORAGE_KEY } from "../tour/constants";
import { isTourCompleted } from "../tour/storage";
import { readLastActiveSession } from "./last-active-session-storage";

const values = new Map<string, string>();
const storage = {
	getItem: vi.fn((key: string) => values.get(key) ?? null),
	setItem: vi.fn((key: string, value: string) => void values.set(key, value)),
	removeItem: vi.fn((key: string) => void values.delete(key)),
};

beforeEach(() => {
	vi.resetModules();
	values.clear();
	vi.stubGlobal("localStorage", storage);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetAllMocks();
});

function blocked(): never {
	throw new Error("Storage blocked");
}

describe("desktop preference migration", () => {
	it("applies auto mode and upgrades a theme alias before React mounts", () => {
		values.set("vetta-theme", "auto");
		values.set("vetta-color-theme", "test");
		vi.stubGlobal("matchMedia", () => ({ matches: false }));
		applyInitialTheme();
		expect(document.documentElement.dataset.mode).toBe("light");
		expect(document.documentElement.dataset.theme).toBe("sand");
		expect(values).toEqual(
			new Map([
				["agent567-theme", "auto"],
				["agent567-color-theme", "sand"],
			]),
		);
	});

	it("keeps a new value, including an empty one, and retires the stale copy before a reset", () => {
		values.set("vetta-sidebar-style", "floating");
		values.set("agent567-sidebar-style", "");
		expect(getStoredSidebarStyle()).toBe("classic");
		expect(values.get("agent567-sidebar-style")).toBe("");
		values.delete("agent567-sidebar-style");
		expect(getStoredSidebarStyle()).toBe("classic");
	});

	it("keeps the old value on a failed write and retries on a later read", () => {
		values.set("vetta-sidebar-style", "floating");
		storage.setItem.mockImplementationOnce(blocked).mockImplementationOnce(blocked);
		expect(getStoredSidebarStyle()).toBe("floating");
		setStoredSidebarStyle("classic");
		expect(values.get("vetta-sidebar-style")).toBe("floating");
		expect(getStoredSidebarStyle()).toBe("floating");
		expect(values.get("agent567-sidebar-style")).toBe("floating");
		expect(values.has("vetta-sidebar-style")).toBe(false);
	});

	it("respects another window saving a new value during migration", () => {
		values.set("vetta-sidebar-style", "floating");
		storage.getItem
			.mockImplementationOnce(() => null)
			.mockImplementationOnce(() => {
				values.set("agent567-sidebar-style", "classic");
				return "floating";
			});
		expect(getStoredSidebarStyle()).toBe("classic");
		expect(values.get("agent567-sidebar-style")).toBe("classic");
		expect(storage.setItem).not.toHaveBeenCalled();
	});

	it("uses the new sandbox if another window already moved and removed the old key", async () => {
		const key = "agent567-session-execution-mode";
		storage.getItem.mockImplementation((name) => {
			if (name === "vetta-session-execution-mode") values.set(key, "sandbox");
			return values.get(name) ?? null;
		});
		const { sessionExecutionModeAtom } = await import("./chat-atoms");
		expect(createStore().get(sessionExecutionModeAtom)).toBe("sandbox");
	});

	it("keeps the source if a write silently does nothing", () => {
		values.set("vetta-sidebar-style", "floating");
		storage.setItem.mockImplementationOnce(() => {});
		expect(getStoredSidebarStyle()).toBe("floating");
		expect(values.get("vetta-sidebar-style")).toBe("floating");
	});

	it("uses the new value even if removing an older copy fails", () => {
		values.set("agent567-sidebar-style", "floating");
		values.set("vetta-sidebar-style", "classic");
		storage.removeItem.mockImplementationOnce(blocked);
		expect(getStoredSidebarStyle()).toBe("floating");
	});

	it("clears both session keys after a failed migration", async () => {
		const session = { cwd: "/test", sessionPath: "/test/example.jsonl" };
		values.set("vetta-last-active-session", JSON.stringify(session));
		storage.setItem.mockImplementation(blocked);
		const { lastActiveSessionAtom } = await import("./chat-atoms");
		const store = createStore();
		expect(store.get(lastActiveSessionAtom)).toEqual(session);
		store.set(lastActiveSessionAtom, null);
		expect(values.has("vetta-last-active-session")).toBe(false);
		expect(values.has("agent567-last-active-session")).toBe(false);
		expect(readLastActiveSession()).toBeNull();
	});

	it("keeps shortcuts retryable if config save fails and drops both copies on reset", async () => {
		const bindings = { "new-session": "mod+shift+n" };
		values.set("vetta-shortcuts", JSON.stringify(bindings));
		const set = vi.fn().mockRejectedValueOnce(new Error("config unavailable"));
		vi.stubGlobal("agent567", { config: { get: async () => ({}), set } });
		await expect(loadShortcutBindings()).rejects.toThrow("config unavailable");
		expect(values.get("agent567-shortcuts")).toBe(JSON.stringify(bindings));
		await expect(loadShortcutBindings()).resolves.toEqual(bindings);
		expect(set).toHaveBeenCalledWith({ shortcuts: { bindings } });
		expect(values.size).toBe(0);
		values.set("vetta-shortcuts", JSON.stringify(bindings));
		await resetAllShortcuts();
		await expect(loadShortcutBindings()).resolves.toEqual({});
	});

	it("uses legacy tour completion to skip setup on upgrade", () => {
		values.set("vetta.tour.sidebar.completed", "1");
		expect(isSetupWizardCompleted()).toBe(true);
		expect(isTourCompleted(SIDEBAR_TOUR_STORAGE_KEY)).toBe(true);
		expect(values.get("agent567.tour.sidebar.completed")).toBe("1");
		expect(values.get("agent567-setup-wizard-completed")).toBe("1");
	});

	it("never reads or copies tokens or unrelated plugin data", async () => {
		values.set("vetta-auth-token", "test-access");
		values.set("vetta-refresh-token", "test-refresh");
		values.set("vetta-plugin-private", "untouched");
		values.set("vetta-subscription-flags", '{"go_enabled":true}');
		const { subscriptionStatusAtom } = await import("./auth-atoms");
		expect(createStore().get(subscriptionStatusAtom).go_enabled).toBe(true);
		expect(storage.getItem.mock.calls.flat()).not.toContain("vetta-auth-token");
		expect(storage.getItem.mock.calls.flat()).not.toContain("vetta-refresh-token");
		expect(values).toEqual(
			new Map([
				["vetta-plugin-private", "untouched"],
				["agent567-subscription-flags", '{"go_enabled":true}'],
			]),
		);
	});

	it("keeps the factory default when both keys are absent", async () => {
		const { sessionExecutionModeAtom } = await import("./chat-atoms");
		expect(createStore().get(sessionExecutionModeAtom)).toBe("full-access");
	});

	it("retains sandbox when migration exceeds quota", async () => {
		values.set("vetta-session-execution-mode", "sandbox");
		storage.setItem.mockImplementation(blocked);
		const { sessionExecutionModeAtom } = await import("./chat-atoms");
		expect(createStore().get(sessionExecutionModeAtom)).toBe("sandbox");
		expect(values.get("vetta-session-execution-mode")).toBe("sandbox");
		expect(storage.setItem).toHaveBeenCalledWith("agent567-session-execution-mode", "sandbox");
	});

	it.each(["sandbox", "full-access"])("preserves the new %s choice over the previous setting", async (mode) => {
		values.set("vetta-session-execution-mode", mode === "sandbox" ? "full-access" : "sandbox");
		values.set("agent567-session-execution-mode", mode);
		const { sessionExecutionModeAtom } = await import("./chat-atoms");
		expect(createStore().get(sessionExecutionModeAtom)).toBe(mode);
		expect(values.has("vetta-session-execution-mode")).toBe(false);
	});

	it("uses sandbox for an unrecognized value", async () => {
		values.set("vetta-session-execution-mode", "unknown");
		const { sessionExecutionModeAtom } = await import("./chat-atoms");
		expect(createStore().get(sessionExecutionModeAtom)).toBe("sandbox");
	});

	it("survives blocked storage without broadening access or clearing unreadable records", async () => {
		storage.getItem.mockImplementation(blocked);
		storage.removeItem.mockImplementation(blocked);
		storage.setItem.mockImplementation(blocked);
		applyInitialTheme();
		expect(isSetupWizardCompleted()).toBe(true);
		expect(isTourCompleted(SIDEBAR_TOUR_STORAGE_KEY)).toBe(true);
		expect(readLastActiveSession()).toBeNull();
		expect(storage.removeItem).not.toHaveBeenCalled();
		await import("./auth-atoms");
		const { sessionExecutionModeAtom } = await import("./chat-atoms");
		expect(createStore().get(sessionExecutionModeAtom)).toBe("sandbox");
	});
});
