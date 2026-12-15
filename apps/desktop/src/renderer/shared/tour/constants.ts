/** Product tour localStorage keys — each tour runs at most once. */
export const SIDEBAR_TOUR_STORAGE_KEY = "agent567.tour.sidebar.completed";
export const CAPABILITIES_TOUR_STORAGE_KEY = "agent567.tour.capabilities.completed";

export const REPLAY_TOUR_EVENT = "agent567-replay-workspace-tour";

export function replayWorkspaceTour(): void {
	window.dispatchEvent(new Event(REPLAY_TOUR_EVENT));
}

/** DOM anchors via data-tour attribute. */
export const TOUR_ANCHORS = {
	newSession: "sidebar-nav-new-session",
	mode: "new-session-mode",
	model: "conversation-model",
	editor: "conversation-editor",
	sidebarProjects: "sidebar-projects",
	sidebarConversations: "sidebar-conversations",
	sidebarAbilities: "sidebar-nav-abilities",
	sidebarKnowledge: "sidebar-nav-knowledge",
	sidebarAutomation: "sidebar-nav-automation",
	capabilitiesBanner: "capabilities-banner",
	capabilitiesSearchAdd: "capabilities-search-add",
	capabilitiesScope: "capabilities-scope",
	capabilitiesList: "capabilities-list",
} as const;

export function tourSelector(anchor: string): string {
	return `[data-tour="${anchor}"]`;
}
