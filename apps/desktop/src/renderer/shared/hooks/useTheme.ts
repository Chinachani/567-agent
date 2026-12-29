import { i18n } from "@shared/i18n";
import { readPreference, writePreference } from "@shared/lib/local-preferences";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { useCallback, useEffect, useMemo } from "react";
import type { DesktopThemeSnapshot } from "../../../preload/api-types/theme";
import { cursorStyleAtom, resolvedThemeAtom, type ThemeMode, themeModeAtom, themeNameAtom } from "../store/atoms";
import {
	applyTheme,
	getStoredThemeMode,
	MODE_STORAGE_KEY,
	type ResolvedMode,
	resolveThemeMode,
	THEME_STORAGE_KEY,
	type ThemeTransitionOptions,
	whenThemeRevealed,
	withThemeTransition,
} from "../theme/apply";
import { getStoredCursorStyle, setStoredCursorStyle } from "../theme/cursor";
import { DEFAULT_THEME_ID, resolveThemeId, THEMES } from "../theme/themes";

const COLOR_THEME_LABEL_KEYS = {
	mono: "colorThemes.mono",
	default: "colorThemes.default",
	sand: "colorThemes.sand",
} as const;

function getThemeSnapshot(): DesktopThemeSnapshot {
	const storedThemeId = readPreference(THEME_STORAGE_KEY);
	const root = document.documentElement;
	const resolvedMode = root.getAttribute("data-mode");
	return {
		mode: getStoredThemeMode(),
		themeId: resolveThemeId(storedThemeId && storedThemeId.length > 0 ? storedThemeId : DEFAULT_THEME_ID),
		resolved: resolvedMode === "light" || resolvedMode === "dark" ? resolvedMode : null,
		appliedThemeId: root.getAttribute("data-theme"),
		cursorStyle: getStoredCursorStyle(),
	};
}

export interface ThemeActions {
	setMode: (
		newMode: ThemeMode,
		transitionOptions?: ThemeTransitionOptions,
		themeNameOverride?: string,
	) => Promise<void>;
	setThemeName: (name: string, transitionOptions?: ThemeTransitionOptions) => void;
}

/**
 * 只暴露稳定写操作，不订阅主题 atom。
 * 根布局、桥接器等只需要发起切换的调用方不会再因主题变化整棵重渲染。
 */
export function useThemeActions(): ThemeActions {
	const store = useStore();

	// 快速切换时浏览器可能跳过上一次快照。最后一次更新需同时提交模式与配色。
	const applySelection = useCallback(
		(mode: ThemeMode, name: string, options?: ThemeTransitionOptions) => {
			withThemeTransition(() => {
				// 已在自动模式时沿用原生校正结果，切配色不能退回 matchMedia 的预估值。
				const resolved =
					mode === "auto" && store.get(themeModeAtom) === "auto"
						? store.get(resolvedThemeAtom)
						: resolveThemeMode(mode);
				store.set(themeModeAtom, mode);
				store.set(themeNameAtom, name);
				store.set(resolvedThemeAtom, resolved);
				applyTheme(resolved, name);
			}, options);
		},
		[store],
	);

	const setMode = useCallback(
		(newMode: ThemeMode, options?: ThemeTransitionOptions, themeNameOverride?: string): Promise<void> => {
			writePreference(MODE_STORAGE_KEY, newMode);
			const name = resolveThemeId(themeNameOverride ?? readPreference(THEME_STORAGE_KEY) ?? DEFAULT_THEME_ID);
			applySelection(newMode, name, options);
			return Promise.resolve();
		},
		[applySelection],
	);

	const setThemeName = useCallback(
		(name: string, options?: ThemeTransitionOptions) => {
			const nextName = resolveThemeId(name);
			writePreference(THEME_STORAGE_KEY, nextName);
			applySelection(getStoredThemeMode(), nextName, options);
		},
		[applySelection],
	);

	return useMemo(() => ({ setMode, setThemeName }), [setMode, setThemeName]);
}

export function useTheme() {
	const mode = useAtomValue(themeModeAtom);
	const resolved = useAtomValue(resolvedThemeAtom);
	const themeName = useAtomValue(themeNameAtom);
	const { setMode, setThemeName } = useThemeActions();

	return { mode, resolved, themeName, setMode, setThemeName };
}

/** 全局主题生命周期。只能由应用根部的 ThemeController 挂载一次。 */
export function useThemeController(): void {
	const mode = useAtomValue(themeModeAtom);
	const setResolved = useSetAtom(resolvedThemeAtom);
	const setThemeNameAtom = useSetAtom(themeNameAtom);
	const setCursorStyleAtom = useSetAtom(cursorStyleAtom);
	const { setMode, setThemeName } = useThemeActions();

	// applyInitialTheme() 已在 React 挂载前完成页面着色。这里仅异步同步 nativeTheme，
	// auto 模式再用原生结果校正 matchMedia 的同步预估。
	useEffect(() => {
		let cancelled = false;
		if (mode !== "auto") {
			setResolved(mode);
			// 原生外观翻转会触发整窗样式重算，避开揭示动画。
			void whenThemeRevealed().then(() => {
				if (!cancelled) void window.agent567.theme.set(mode).catch(() => {});
			});
			return () => {
				cancelled = true;
			};
		}

		function applyNative(resolved: ResolvedMode) {
			if (cancelled || getStoredThemeMode() !== "auto") return;
			const currentTheme = resolveThemeId(readPreference(THEME_STORAGE_KEY) ?? DEFAULT_THEME_ID);
			setResolved(resolved);
			applyTheme(resolved, currentTheme);
		}

		let nativeChanged = false;
		const unsubscribe = window.agent567.theme.onNativeChanged((info) => {
			nativeChanged = true;
			applyNative(info.shouldUseDarkColors ? "dark" : "light");
		});
		async function followSystem() {
			await window.agent567.theme.set("system").catch(() => {});
			if (cancelled) return;
			// 查询发出后收到的系统通知比查询结果更新。
			nativeChanged = false;
			const native = await window.agent567.theme.getNative().catch(() => null);
			if (nativeChanged) return;
			applyNative(native ? (native.shouldUseDarkColors ? "dark" : "light") : resolveThemeMode("auto"));
		}
		void followSystem();
		return () => {
			cancelled = true;
			unsubscribe();
		};
	}, [mode, setResolved]);

	useEffect(() => {
		return window.agent567.theme.onModeRequested(({ mode: requestedMode }) => {
			void setMode(requestedMode);
		});
	}, [setMode]);

	useEffect(() => {
		return window.agent567.theme.onChangeRequested(async ({ mode: requestedMode, themeId, cursorStyle }) => {
			if (cursorStyle !== undefined) {
				setStoredCursorStyle(cursorStyle);
				setCursorStyleAtom(cursorStyle);
			}
			if (requestedMode !== undefined) {
				if (typeof themeId === "string") {
					const nextThemeId = resolveThemeId(themeId);
					writePreference(THEME_STORAGE_KEY, nextThemeId);
					setThemeNameAtom(nextThemeId);
					await setMode(requestedMode, undefined, nextThemeId);
					return getThemeSnapshot();
				}
				await setMode(requestedMode, undefined, themeId);
				return getThemeSnapshot();
			}
			if (typeof themeId === "string") {
				setThemeName(themeId);
			}
			return getThemeSnapshot();
		});
	}, [setCursorStyleAtom, setMode, setThemeName, setThemeNameAtom]);

	useEffect(() => {
		return window.agent567.theme.onStateRequested(getThemeSnapshot);
	}, []);

	useEffect(() => {
		return window.agent567.theme.onHelpRequested(() => ({
			state: getThemeSnapshot(),
			themes: THEMES.map(({ id, label }) => {
				const labelKey = COLOR_THEME_LABEL_KEYS[id as keyof typeof COLOR_THEME_LABEL_KEYS];
				return {
					id,
					label: labelKey ? i18n.t(`settings:${labelKey}`) : label,
				};
			}),
		}));
	}, []);
}
