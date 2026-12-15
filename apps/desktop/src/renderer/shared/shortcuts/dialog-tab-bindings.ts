import type { RefObject } from "react";
import type { ShortcutBinding } from "./scope-stack";

/** 操作菜单和确认框只包含输入框和按钮。每次按键时重新读取当前步骤可聚焦的控件。 */
export function dialogTabBindings(dialog: RefObject<HTMLElement | null>): ShortcutBinding[] {
	const cycleFocus = (event: KeyboardEvent) => {
		const controls = dialog.current?.querySelectorAll<HTMLElement>(
			"input:enabled, button:enabled:not([tabindex='-1'])",
		);
		if (!controls?.length) return;
		const active = document.activeElement;
		const current = active instanceof HTMLElement ? Array.from(controls).indexOf(active) : -1;
		const next = current < 0 ? (event.shiftKey ? controls.length - 1 : 0) : current + (event.shiftKey ? -1 : 1);
		controls[(next + controls.length) % controls.length].focus();
	};
	return [
		{ key: "tab", run: cycleFocus },
		{ key: "shift+tab", run: cycleFocus },
	];
}
