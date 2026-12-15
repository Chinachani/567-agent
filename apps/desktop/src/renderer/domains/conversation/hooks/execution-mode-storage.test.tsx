// @vitest-environment jsdom
import { useGeneralSettingsModel } from "@domains/settings/components/useGeneralSettingsModel";
import { initI18n } from "@shared/i18n";
import { activeSessionAtom, sessionExecutionModeAtom } from "@shared/store/atoms";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { useAppInit } from "./useAppInit";
import { useDefaultExecutionModeSelectorModel } from "./useExecutionModeSelectorModel";

const projects = vi.hoisted(() => ({ refreshProjects: vi.fn(async () => {}) }));
vi.mock("@domains/batch-tasks/hooks/useBatchTasks", () => ({ useBatchTasks: () => projects }));
vi.mock("@domains/project/hooks/useProjects", () => ({ useProjectActions: () => projects }));
vi.mock("@shared/components/cloud-slots", () => ({ cloudEnabled: false }));

const key = "agent567-session-execution-mode";
const get = vi.fn();
const set = vi.fn();
const setExecutionMode = vi.fn();
let store: ReturnType<typeof createStore>;

function wrapper({ children }: { children: ReactNode }) {
	return <Provider store={store}>{children}</Provider>;
}

beforeAll(() => {
	initI18n();
});

beforeEach(() => {
	store = createStore();
	store.set(sessionExecutionModeAtom, "sandbox");
	localStorage.setItem(key, "sandbox");
	get.mockResolvedValue({});
	vi.stubGlobal("agent567", { config: { get, set }, session: { setExecutionMode } });
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("keeps restored sandbox through startup and settings hydration when config omits the default", async () => {
	await act(async () => {
		renderHook(useAppInit, { wrapper });
		renderHook(useGeneralSettingsModel, { wrapper });
	});
	expect(get).toHaveBeenCalledTimes(2);
	expect(store.get(sessionExecutionModeAtom)).toBe("sandbox");
	expect(localStorage.getItem(key)).toBe("sandbox");
});

it("syncs an explicit config sandbox to the renderer", async () => {
	store.set(sessionExecutionModeAtom, "full-access");
	localStorage.setItem(key, "full-access");
	get.mockResolvedValue({ defaultExecutionMode: "sandbox" });
	renderHook(useAppInit, { wrapper });
	await waitFor(() => expect(store.get(sessionExecutionModeAtom)).toBe("sandbox"));
	expect(localStorage.getItem(key)).toBe("sandbox");
});

it("never persists an unconfirmed full-access switch from the settings page or session selector", async () => {
	const persisted: Array<string | null> = [];
	const reject = () => {
		persisted.push(localStorage.getItem(key));
		return Promise.reject(new Error("rejected"));
	};
	vi.spyOn(console, "error").mockImplementation(() => {});
	set.mockImplementationOnce(reject);
	setExecutionMode.mockImplementationOnce(reject);
	store.set(activeSessionAtom, { cwd: "/test", sessionPath: "/test/chat", runtimeId: "test" });
	const settings = renderHook(useGeneralSettingsModel, { wrapper });
	await act(async () => settings.result.current.actions.changeExecutionMode("full-access"));
	expect(store.get(sessionExecutionModeAtom)).toBe("sandbox");
	const selector = renderHook(useDefaultExecutionModeSelectorModel, { wrapper });
	await act(async () => selector.result.current.onSelect("full-access"));
	expect(persisted).toEqual(["sandbox", "sandbox"]);
	expect(store.get(sessionExecutionModeAtom)).toBe("sandbox");
	expect(localStorage.getItem(key)).toBe("sandbox");
});
