import type { openSessionFnRef } from "@shared/store/atoms";

export interface RootLayoutActions {
	closeOverlay: () => void;
	openOverlay: () => void;
	scheduleOverlayClose: () => void;
	toggleSidebar: () => void;
}

export interface RootLayoutModel {
	actions: RootLayoutActions;
	settingsMode: boolean;
	narrow: boolean;
	onOpenSession: NonNullable<typeof openSessionFnRef.current>;
	overlayOpen: boolean;
	routePending: boolean;
	sidebarCollapsed: boolean;
	/** 左栏宽度（px）：左栏占位与侧边栏面板必须同源，见 SidebarDock。 */
	sidebarWidth: number;
}
