// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@shared/i18n", () => ({
	i18n: { t: (key: string) => key },
}));

const { useTheme, useThemeActions } = await import("./useTheme.js");
const { ThemeController } = await import("../theme/ThemeController.js");

function installThemeApi(setNativeTheme: ReturnType<typeof vi.fn>) {
	const onNativeChanged = vi.fn((_handler: (info: { shouldUseDarkColors: boolean }) => void) => vi.fn());
	const subscribe = vi.fn(() => vi.fn());
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			theme: {
				set: setNativeTheme,
				getNative: vi.fn(async () => ({ source: "dark", shouldUseDarkColors: true })),
				onNativeChanged,
				onModeRequested: subscribe,
				onChangeRequested: subscribe,
				onStateRequested: subscribe,
				onHelpRequested: subscribe,
			},
		},
	});
	return onNativeChanged;
}

function renderModes(deferUpdate = false) {
	const transitions: { update: () => void; finish: () => void }[] = [];
	Object.defineProperty(document, "startViewTransition", {
		configurable: true,
		value: (update: () => void) => {
			const finished = new Promise<void>((finish) => transitions.push({ update, finish }));
			if (!deferUpdate) update();
			return { ready: Promise.resolve(), finished };
		},
	});
	const setNativeTheme = vi.fn(async (_mode: string) => {});
	const onNativeChanged = installThemeApi(setNativeTheme);
	function ModeHarness(): JSX.Element {
		const { mode, setMode, setThemeName } = useTheme();
		return (
			<>
				<output>{mode}</output>
				<button type="button" onClick={() => void setMode("dark")}>dark</button>
				<button type="button" onClick={() => void setMode("light")}>light</button>
				<button type="button" onClick={() => void setMode("auto")}>auto</button>
				<button type="button" onClick={() => setThemeName("sand")}>sand</button>
			</>
		);
	}
	render(
		<Provider store={createStore()}>
			<ThemeController />
			<ModeHarness />
		</Provider>,
	);
	return { transitions, setNativeTheme, onNativeChanged };
}

describe("useTheme", () => {
	beforeEach(() => {
		localStorage.clear();
		document.documentElement.removeAttribute("class");
		document.documentElement.removeAttribute("data-mode");
		document.documentElement.removeAttribute("data-theme");
		document.documentElement.removeAttribute("data-theme-transition");
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
		});
		Object.defineProperty(document, "startViewTransition", {
			configurable: true,
			value: (update: () => void) => {
				update();
				return { ready: Promise.resolve(), finished: Promise.resolve() };
			},
		});
		Object.defineProperty(document.documentElement, "animate", {
			configurable: true,
			value: vi.fn(() => ({}) as Animation),
		});
	});

	it("先切页面，再等最后一次揭示结束后同步原生窗口", async () => {
		const { transitions, setNativeTheme } = renderModes();
		await act(async () => {});
		expect(setNativeTheme).toHaveBeenCalledWith("dark");
		setNativeTheme.mockClear();
		fireEvent.click(screen.getByText("light"));
		expect(screen.getByRole("status").textContent).toBe("light");
		expect(document.documentElement.dataset.mode).toBe("light");
		fireEvent.click(screen.getByText("sand"));
		await act(async () => transitions[0].finish());
		expect(setNativeTheme).not.toHaveBeenCalled();
		await act(async () => transitions[1].finish());
		expect(setNativeTheme.mock.calls).toEqual([["light"]]);
	});

	it("连续切换明暗模式时只同步最后一次选择", async () => {
		const { transitions, setNativeTheme } = renderModes();
		await act(async () => {});
		setNativeTheme.mockClear();
		fireEvent.click(screen.getByRole("button", { name: "light" }));
		fireEvent.click(screen.getByRole("button", { name: "dark" }));
		await act(async () => transitions[1].finish());
		expect(document.documentElement.dataset.mode).toBe("dark");
		expect(setNativeTheme.mock.calls).toEqual([["dark"]]);
		await act(async () => transitions[0].finish());
		expect(setNativeTheme.mock.calls).toEqual([["dark"]]);
	});

	it("切换模式时紧接着改配色，迟到的快照更新不能覆盖最后的选择", async () => {
		const { transitions } = renderModes(true);
		fireEvent.click(screen.getByText("light"));
		fireEvent.click(screen.getByText("sand"));
		act(() => transitions[1].update());
		act(() => transitions[0].update());
		await act(async () => {
			for (const transition of transitions) transition.finish();
		});
		expect(document.documentElement.dataset.mode).toBe("light");
		expect(document.documentElement.dataset.theme).toBe("sand");
		expect(screen.getByRole("status").textContent).toBe("light");
	});

	it("转回自动模式立即读取系统外观，旧的手动同步不能覆盖系统更新", async () => {
		const { transitions, setNativeTheme, onNativeChanged } = renderModes();
		fireEvent.click(screen.getByText("light"));
		fireEvent.click(screen.getByText("auto"));
		await act(async () => {});
		expect(setNativeTheme).toHaveBeenLastCalledWith("system");
		expect(document.documentElement.dataset.mode).toBe("dark");
		fireEvent.click(screen.getByText("sand"));
		expect(document.documentElement.dataset.mode).toBe("dark");
		const notify = onNativeChanged.mock.calls[0][0];
		act(() => notify({ shouldUseDarkColors: false }));
		await act(async () => {
			transitions[2].finish();
			transitions[1].finish();
			transitions[0].finish();
		});
		expect(document.documentElement.dataset.mode).toBe("light");
		expect(setNativeTheme).not.toHaveBeenCalledWith("light");
	});

	it("自动模式下原生查询的旧结果不能覆盖较新的系统通知", async () => {
		const { transitions, onNativeChanged } = renderModes();
		let finishQuery!: () => void;
		vi.mocked(window.agent567.theme.getNative).mockImplementationOnce(
			() => new Promise((resolve) => {
				finishQuery = () => resolve({ source: "system", shouldUseDarkColors: true });
			}),
		);
		await act(async () => fireEvent.click(screen.getByText("auto")));
		act(() => onNativeChanged.mock.calls[0][0]({ shouldUseDarkColors: false }));
		await act(async () => {
			finishQuery();
			transitions[0].finish();
		});
		expect(document.documentElement.dataset.mode).toBe("light");
	});

	it("只使用主题写操作的组件不会订阅主题状态", () => {
		installThemeApi(vi.fn(async () => {}));
		const actionOnlyRender = vi.fn();

		function ActionOnly(): null {
			useThemeActions();
			actionOnlyRender();
			return null;
		}

		function ThemeNameHarness(): JSX.Element {
			const { themeName, setThemeName } = useTheme();
			return <button onClick={() => setThemeName("sand")}>{themeName}</button>;
		}

		render(
			<Provider store={createStore()}>
				<ActionOnly />
				<ThemeNameHarness />
			</Provider>,
		);

		fireEvent.click(screen.getByRole("button"));

		expect(screen.getByRole("button", { name: "sand" })).toBeTruthy();
		expect(actionOnlyRender).toHaveBeenCalledTimes(1);
	});
});
