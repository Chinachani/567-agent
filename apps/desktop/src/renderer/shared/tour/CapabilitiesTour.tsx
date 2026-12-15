import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { CAPABILITIES_TOUR_STORAGE_KEY, TOUR_ANCHORS, tourSelector } from "./constants";
import { runProductTour } from "./runTour";

export function CapabilitiesTour(): null {
	const { t } = useTranslation(["skills", "common"]);

	useEffect(
		() =>
			runProductTour({
				readySelector: tourSelector(TOUR_ANCHORS.capabilitiesBanner),
				storageKey: CAPABILITIES_TOUR_STORAGE_KEY,
				labels: {
					next: t("common:tour.next"),
					skip: t("common:tour.skip"),
					prev: t("common:tour.prev"),
					done: t("common:tour.done"),
					progress: t("common:tour.progress"),
				},
				steps: [
					{
						element: tourSelector(TOUR_ANCHORS.capabilitiesBanner),
						popover: {
							title: t("skills:tour.capabilities.banner.title"),
							description: t("skills:tour.capabilities.banner.description"),
							side: "bottom",
							align: "start",
						},
					},
					{
						element: tourSelector(TOUR_ANCHORS.capabilitiesSearchAdd),
						popover: {
							title: t("skills:tour.capabilities.searchAdd.title"),
							description: t("skills:tour.capabilities.searchAdd.description"),
							side: "bottom",
							align: "start",
						},
					},
					{
						element: tourSelector(TOUR_ANCHORS.capabilitiesScope),
						popover: {
							title: t("skills:tour.capabilities.scope.title"),
							description: t("skills:tour.capabilities.scope.description"),
							side: "bottom",
							align: "end",
						},
					},
					{
						element: tourSelector(TOUR_ANCHORS.capabilitiesList),
						popover: {
							title: t("skills:tour.capabilities.list.title"),
							description: t("skills:tour.capabilities.list.description"),
							side: "top",
							align: "center",
						},
					},
				],
			}),
		[t],
	);

	return null;
}
