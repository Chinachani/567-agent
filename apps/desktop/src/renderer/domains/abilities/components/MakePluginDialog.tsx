import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import {
	activeInputDraftKeyAtom,
	activeSessionAtom,
	appendExpertHandoffDraft,
	applyInputActionWorkingState,
	defaultConversationCwdAtom,
	newSessionInputDraftKey,
	pluginInputActionsAtom,
} from "@shared/store/atoms";
import { useNavigate } from "@tanstack/react-router";
import {
	Button,
	Input,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	TEXTAREA_FILL_CLASS,
} from "@vetta-org/ui";
import { getDefaultStore, useAtomValue } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";

export function MakePluginDialog({ source, onClose }: { source?: string; onClose: () => void }) {
	const { t } = useTranslation(["abilities", "common"]);
	const navigate = useNavigate();
	const cwd = useAtomValue(defaultConversationCwdAtom);
	const actions = useAtomValue(pluginInputActionsAtom);
	const workbench = actions.find(
		(action) => action.pluginId === "plugin-workbench" && action.actionId === "plugin-workbench:mode",
	);
	const [name, setName] = useState("");
	const [idea, setIdea] = useState(source ? t("maker.source", { source }) : "");
	const [error, setError] = useState(false);
	const [busy, setBusy] = useState(false);
	async function openDraft() {
		if (!cwd || !workbench || !idea.trim() || busy) return;
		setBusy(true);
		try {
			const prompt = [
				name.trim() && t("maker.named", { name: name.trim() }),
				idea.trim(),
				!source && t("maker.instructions"),
			]
				.filter(Boolean)
				.join("\n\n");
			appendExpertHandoffDraft(cwd, prompt);
			await navigate({ to: "/new-session", search: { cwd: encodeURIComponent(cwd) } });
			// The new-session page clears the previous session's actions on mount.
			await waitForCommittedPaint();
			const store = getDefaultStore();
			if (store.get(activeSessionAtom) || store.get(activeInputDraftKeyAtom) !== newSessionInputDraftKey(cwd)) return;
			const action = store.get(pluginInputActionsAtom).find((entry) => entry.actionId === workbench.actionId);
			if (action && action.onToggle?.(true) !== false)
				applyInputActionWorkingState({ actionIds: [action.actionId], knowledgeRetrieval: false });
		} catch {
			setError(true);
			setBusy(false);
		}
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !busy) onClose();
			}}
		>
			<DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{t("maker.title")}</DialogTitle>
					<DialogDescription>{t("maker.hint")}</DialogDescription>
				</DialogHeader>
				<label className="text-[13px]">
					{t("maker.name")}
					<Input
						className="mt-1"
						disabled={busy}
						value={name}
						onChange={(event) => setName(event.target.value)}
						maxLength={96}
					/>
				</label>
				<label className="text-[13px]">
					{t("maker.idea")}
					<textarea
						className={`${TEXTAREA_FILL_CLASS} mt-1 min-h-28 w-full rounded-lg border border-border p-3 text-[13px] focus-visible:ring-1 focus-visible:ring-ring`}
						value={idea}
						disabled={busy}
						onChange={(event) => setIdea(event.target.value)}
						placeholder={t("maker.example")}
						maxLength={4000}
					/>
				</label>
				<details className="text-[12px] text-muted-foreground">
					<summary className="cursor-pointer text-foreground">{t("maker.share")}</summary>
					<p className="mt-2">{t("maker.export")}</p>
					<p className="mt-2">{t("maker.publish")}</p>
				</details>
				{(!workbench || !cwd || error) && (
					<p role="alert" className="text-[12px] text-destructive">
						{error ? t("maker.failed") : t("maker.unavailable")}
					</p>
				)}
				<DialogFooter>
					<Button variant="ghost" onClick={onClose} disabled={busy}>
						{t("common:actions.cancel")}
					</Button>
					<Button
						variant="primary"
						disabled={busy || !cwd || !workbench || !idea.trim()}
						onClick={() => void openDraft()}
					>
						{t("maker.start")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
