// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { initI18n } from "@shared/i18n";
import { abilityUpdateCountAtom } from "@shared/store/atoms";
import { useSidebarModel } from "./useSidebarModel";
import { SIDEBAR_NAV_LAYOUT_STORAGE_KEY } from "./sidebar-nav-layout";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate, useMatches: () => [{ pathname: "/" }] }));
vi.mock("../../hooks/useNewChatNavigation", () => ({ useNewChatNavigation: () => vi.fn() }));
it("drops moved settings entries from saved sidebar navigation while keeping workspace actions", () => {
	initI18n();
	localStorage.setItem(
		SIDEBAR_NAV_LAYOUT_STORAGE_KEY,
		JSON.stringify({
			version: 2,
			pinned: ["/settings/models", "/agent-bridge", "/abilities"],
			more: ["/settings/context", "/settings/appearance", "/settings/extensions", "/automation"],
		}),
	);
	const store = createStore();
	const { result } = renderHook(() => useSidebarModel({ onCollapse: vi.fn() }), {
		wrapper: ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>,
	});
	const items = [...result.current.navItems, ...result.current.moreNavItems];
	expect(items.some((item) => item.key.startsWith("/settings/"))).toBe(false);
	expect(items.some((item) => item.key === "/agent-bridge")).toBe(false);
	expect(items.map((item) => item.key)).toEqual(expect.arrayContaining(["new-session", "/abilities", "/automation"]));
});

it("shows known ability updates in both navigation regions and hides the badge after the last update", () => {
	initI18n();
	localStorage.removeItem(SIDEBAR_NAV_LAYOUT_STORAGE_KEY);
	const store = createStore();
	const { result } = renderHook(() => useSidebarModel({ onCollapse: vi.fn() }), {
		wrapper: ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>,
	});
	const pinned = () => result.current.navItems.find((item) => item.key === "/abilities");
	const more = () => result.current.moreNavItems.find((item) => item.key === "/abilities");
	expect(pinned()?.badge).toBeUndefined();
	act(() => store.set(abilityUpdateCountAtom, 2));
	expect(pinned()?.badge).toEqual({ kind: "count", count: 2 });
	expect(pinned()?.title).toContain("2");
	expect(result.current.navItems.find((item) => item.key === "/knowledge")?.badge?.kind).toBe("text");
	act(() => result.current.actions.unpinNavItem("/abilities"));
	act(() => store.set(abilityUpdateCountAtom, 1));
	const item = more();
	if (!item) throw new Error("Missing abilities navigation item");
	expect(item.badge).toEqual({ kind: "count", count: 1 });
	act(() => result.current.actions.openNavItem(item));
	expect(navigate).toHaveBeenLastCalledWith({ to: "/abilities" });
	act(() => store.set(abilityUpdateCountAtom, 0));
	expect(more()?.badge).toBeUndefined();
	expect(more()?.title).toBeUndefined();
	localStorage.removeItem(SIDEBAR_NAV_LAYOUT_STORAGE_KEY);
});

it("exposes knowledge and automation by default while keeping an explicitly customized pinned region", () => {
	initI18n();
	localStorage.removeItem(SIDEBAR_NAV_LAYOUT_STORAGE_KEY);
	const firstStore = createStore();
	const first = renderHook(() => useSidebarModel({ onCollapse: vi.fn() }), {
		wrapper: ({ children }: { children: ReactNode }) => <Provider store={firstStore}>{children}</Provider>,
	});
	expect(first.result.current.navItems.map((item) => item.key)).toEqual(
		expect.arrayContaining(["/knowledge", "/automation"]),
	);
	first.unmount();
	localStorage.setItem(
		SIDEBAR_NAV_LAYOUT_STORAGE_KEY,
		JSON.stringify({ version: 2, pinned: ["/abilities"], more: ["/knowledge", "/automation", "/agents"] }),
	);
	const store = createStore();
	const customized = renderHook(() => useSidebarModel({ onCollapse: vi.fn() }), {
		wrapper: ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>,
	});
	expect(customized.result.current.navItems.map((item) => item.key)).toEqual(["new-session", "/abilities"]);
	expect(customized.result.current.moreNavItems.map((item) => item.key)).toEqual(
		expect.arrayContaining(["/knowledge", "/automation"]),
	);
	customized.unmount();
	localStorage.removeItem(SIDEBAR_NAV_LAYOUT_STORAGE_KEY);
});
