import { type Config, type Driver, type DriveStep, driver } from "driver.js";
import "driver.js/dist/driver.css";
import "./driver-theme.css";
import { isSetupWizardCompleted, SETUP_WIZARD_COMPLETED_EVENT } from "../setup-wizard/storage";
import { isTourCompleted, markTourCompleted } from "./storage";

interface RunTourOptions {
	storageKey: string;
	replay?: boolean;
	readySelector: string;
	steps: (DriveStep & { element: string })[];
	labels: {
		next: string;
		prev: string;
		done: string;
		skip: string;
		progress: string;
	};
	onPopoverRender?: Config["onPopoverRender"];
	onEnd?: () => void;
}

function visibleAnchor(selector: string): Element | undefined {
	return Array.from(document.querySelectorAll(selector)).find((element) => {
		if (element.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
		const { width, height } = element.getBoundingClientRect();
		return width > 0 && height > 0 && getComputedStyle(element).visibility === "visible";
	});
}

/** One driver at a time. Route cleanup cancels a tour without recording a user decision. */
export function runProductTour(options: RunTourOptions): (() => void) | undefined {
	const { storageKey, labels, replay } = options;
	if (!replay && isTourCompleted(storageKey)) return;

	let instance: Driver | undefined;
	let timer: number | undefined;
	const observer = new MutationObserver(schedule);
	function stopWaiting() {
		window.removeEventListener(SETUP_WIZARD_COMPLETED_EVENT, schedule);
		window.clearTimeout(timer);
		observer.disconnect();
	}

	function schedule() {
		// Let the route, sidebar and any closing setup dialog finish their transitions.
		if (timer === undefined) timer = window.setTimeout(start, 320);
	}

	function start() {
		timer = undefined;
		if (
			document.body.classList.contains("driver-active") ||
			visibleAnchor('dialog[open], [role="dialog"], [role="alertdialog"]') ||
			!visibleAnchor(options.readySelector)
		) {
			observer.observe(document.body, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: ["open", "hidden", "inert", "aria-hidden", "class"],
			});
			return;
		}
		stopWaiting();
		if (!replay && isTourCompleted(storageKey)) return;
		const steps = options.steps
			.filter(({ element }) => visibleAnchor(element))
			.map((step) => ({
				...step,
				// Re-resolve after responsive layout changes. driver.js skips a missing result at runtime.
				element: () => visibleAnchor(step.element)!,
			}));
		if (!steps.length) return;
		instance = driver({
			animate: !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
			allowClose: true,
			disableActiveInteraction: true,
			skipMissingElement: true,
			overlayOpacity: 0.45,
			stagePadding: 6,
			stageRadius: 10,
			popoverOffset: 12,
			showProgress: true,
			showButtons: ["next", "previous", "close"],
			progressText: labels.progress,
			nextBtnText: labels.next,
			prevBtnText: labels.prev,
			doneBtnText: labels.done,
			popoverClass: "agent567-driver-popover",
			steps,
			onPopoverRender(popover, context) {
				popover.closeButton.textContent = labels.skip;
				popover.closeButton.setAttribute("aria-label", labels.skip);
				options.onPopoverRender?.(popover, context);
			},
			// onDestroyed can be skipped if the user dismisses during the first animation frame.
			onDestroyStarted() {
				markTourCompleted(storageKey);
				close();
			},
		});
		instance.drive();
	}

	function close() {
		if (!instance) return;
		instance.destroy();
		instance = undefined;
		options.onEnd?.();
	}

	if (isSetupWizardCompleted()) schedule();
	else window.addEventListener(SETUP_WIZARD_COMPLETED_EVENT, schedule);

	return () => {
		stopWaiting();
		close();
	};
}
