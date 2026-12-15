import { useShortcutScope } from "@shared/shortcuts";
import { dialogTabBindings } from "@shared/shortcuts/dialog-tab-bindings";
import { useAtom, useStore } from "jotai";
import { useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ConfirmDialogViewProps } from "../components/ui/ConfirmDialogView";
import { confirmDialogAtom } from "../store/atoms";

export function useConfirmDialogModel(): ConfirmDialogViewProps {
	const { t } = useTranslation("common");
	const [state, setState] = useAtom(confirmDialogAtom);
	const store = useStore();
	const overlayRef = useRef<HTMLDivElement>(null);

	const onCancel = useCallback(() => {
		if (!state || store.get(confirmDialogAtom) !== state) return;
		setState(null);
		state.onCancel?.();
	}, [setState, state, store]);

	const onConfirm = useCallback(() => {
		// 退出动画期间仍可能收到第二次点击，旧弹窗不能再次执行或关闭下一次确认。
		if (!state || store.get(confirmDialogAtom) !== state) return;
		setState(null);
		state.onConfirm(state.checkbox?.checked ?? false);
	}, [setState, state, store]);

	const onCheckboxCheckedChange = useCallback(
		(checked: boolean) => {
			setState((current) =>
				current === state && current?.checkbox
					? { ...current, checkbox: { ...current.checkbox, checked } }
					: current,
			);
		},
		[setState, state],
	);

	useShortcutScope({
		id: "modal:confirm-dialog",
		kind: "modal",
		active: state != null,
		exclusive: true,
		bindings: [...dialogTabBindings(overlayRef), { key: "escape", run: onCancel }],
	});

	return useMemo(
		() => ({
			labels: {
				cancel: t("actions.cancel"),
				confirm: t("actions.confirm"),
			},
			onCancel,
			onCheckboxCheckedChange,
			onConfirm,
			overlayRef,
			state: state
				? {
						cancelLabel: state.cancelLabel,
						checkbox: state.checkbox,
						confirmLabel: state.confirmLabel,
						message: state.message,
						title: state.title,
						variant: state.variant,
					}
				: null,
		}),
		[onCancel, onCheckboxCheckedChange, onConfirm, state, t],
	);
}
