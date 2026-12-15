import { Button } from "@shared/components/ui/button";
import { defaultConversationCwdAtom } from "@shared/store/atoms";
import { useMatches, useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { REPLAY_TOUR_EVENT, SIDEBAR_TOUR_STORAGE_KEY, TOUR_ANCHORS, tourSelector } from "./constants";
import { runProductTour } from "./runTour";

const editor = tourSelector(TOUR_ANCHORS.editor);
const projectSelector = ".new-session-project-selector";
const homeSteps = [
	["newSession", tourSelector(TOUR_ANCHORS.newSession), "right"],
	["mode", tourSelector(TOUR_ANCHORS.mode), "bottom"],
	["project", projectSelector, "bottom"],
	["model", tourSelector(TOUR_ANCHORS.model), "top"],
	["message", editor, "top"],
	[
		"history",
		`${tourSelector(TOUR_ANCHORS.sidebarConversations)}, ${tourSelector(TOUR_ANCHORS.sidebarProjects)}`,
		"right",
	],
	["abilities", tourSelector(TOUR_ANCHORS.sidebarAbilities), "right"],
	["knowledge", tourSelector(TOUR_ANCHORS.sidebarKnowledge), "right"],
	["automation", tourSelector(TOUR_ANCHORS.sidebarAutomation), "right"],
	["settings", '[data-theme-surface-root="sidebar.bottomBar"]', "right"],
] as const;

interface DemoTarget {
	container: HTMLElement;
	refresh: () => void;
}

function MessageDemo({ refresh }: { refresh: () => void }): JSX.Element {
	const { t } = useTranslation("common");
	const [sent, setSent] = useState(false);
	useLayoutEffect(() => {
		refresh();
	}, [refresh, sent]);

	return (
		<div className="mt-2 flex flex-col gap-2 rounded-lg border border-border bg-background p-2 text-foreground">
			<strong className="text-[11px] font-medium text-muted-foreground">{t("tour.demo.label")}</strong>
			<div className="self-end rounded-lg bg-secondary px-2 py-1 text-secondary-foreground">
				{t("tour.demo.prompt")}
			</div>
			{sent ? (
				<output className="px-1">
					<strong className="block font-medium">{t("tour.demo.replyLabel")}</strong>
					{t("tour.demo.reply")}
				</output>
			) : (
				<Button type="button" size="sm" className="self-end" onClick={() => setSent(true)}>
					{t("tour.demo.send")}
				</Button>
			)}
		</div>
	);
}

export function SidebarTour(): JSX.Element | null {
	const { t } = useTranslation("common");
	const matches = useMatches();
	const onHome = matches.at(-1)?.pathname === "/new-session";
	const navigate = useNavigate();
	const cwd = useAtomValue(defaultConversationCwdAtom);
	const [replay, setReplay] = useState(false);
	const [demo, setDemo] = useState<DemoTarget | null>(null);

	useEffect(() => {
		function replayTour() {
			setReplay(true);
			void navigate({ to: "/new-session", search: { cwd } });
		}
		window.addEventListener(REPLAY_TOUR_EVENT, replayTour);
		return () => window.removeEventListener(REPLAY_TOUR_EVENT, replayTour);
	}, [navigate, cwd]);

	useEffect(() => {
		if (!onHome) return;
		const sidebarToggle = `button[title="${t("appShell.sidebarTrigger.open")}"], button[title="${t("appShell.sidebarTrigger.expand")}"]`;
		const steps = [...homeSteps, ["sidebar", sidebarToggle, "bottom"]] as const;
		return runProductTour({
			storageKey: SIDEBAR_TOUR_STORAGE_KEY,
			replay,
			readySelector: `${editor}, ${projectSelector}, ${tourSelector(TOUR_ANCHORS.mode)}`,
			labels: {
				next: t("tour.next"),
				prev: t("tour.prev"),
				done: t("tour.done"),
				skip: t("tour.skip"),
				progress: t("tour.progress"),
			},
			steps: steps.map(([key, element, side]) => ({
				element,
				popover: {
					title: t(`tour.${key}.title`),
					description: t(`tour.${key}.description`),
					side,
					align: side === "right" ? "start" : "center",
				},
			})),
			onPopoverRender(popover, { driver }) {
				setDemo(
					driver.getActiveElement()?.matches(editor)
						? { container: popover.description, refresh: driver.refresh }
						: null,
				);
			},
			onEnd() {
				setDemo(null);
				setReplay(false);
			},
		});
	}, [onHome, replay, t]);

	return demo && createPortal(<MessageDemo refresh={demo.refresh} />, demo.container);
}
