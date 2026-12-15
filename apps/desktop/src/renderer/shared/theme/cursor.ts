import { removePreference } from "@shared/lib/local-preferences";

export type CursorStyle = "default";

/** 当前使用的存储键：值是 CursorStyle。 */
export const CURSOR_STORAGE_KEY = "agent567-cursor-style";

/** 已退役的开关键（true/false），仅清理。 */
export const LEGACY_CURSOR_STORAGE_KEY = "agent567-custom-cursor";

export function isCursorStyle(value: string | null | undefined): value is CursorStyle {
	return value === "default";
}

export function getStoredCursorStyle(): CursorStyle {
	removePreference(CURSOR_STORAGE_KEY);
	removePreference(LEGACY_CURSOR_STORAGE_KEY);
	return "default";
}

export function applyCursorStyle(_style: CursorStyle): void {
	document.documentElement.classList.remove("custom-cursor");
}

export function setStoredCursorStyle(_style: CursorStyle): void {
	applyStoredCursorStyle();
}

export function applyStoredCursorStyle(): void {
	applyCursorStyle(getStoredCursorStyle());
}

/** @deprecated 使用 applyStoredCursorStyle */
export const applyStoredCustomCursor = applyStoredCursorStyle;
