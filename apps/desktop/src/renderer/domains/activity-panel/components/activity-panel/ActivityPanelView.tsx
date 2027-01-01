import { Button } from "@shared/components/ui/button";
import { useWorkbenchLayout } from "../../hooks/useWorkbenchLayout";
import { TabBar } from "@shared/components/ui/tab-bar";
import type { ActivityTabKey } from "@shared/lib/project-profile";
import { ActivityPanel as ActivityPanelPrimitive } from "@vetta-org/theme-ui/activity";
import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { useDockedOutlet } from "../../hooks/useDockedOutlet";
import { PluginTabPicker } from "../PluginTabPicker";
import { ActivityTabSurface } from "./ActivityTabSurface";
import type { ActivityPanelFrameProps } from "./ActivityPanelFrame";
import type { ActivityPanelActions, ActivityPanelModel } from "./types";

interface ActivityPanelViewProps {
	actions: ActivityPanelActions;
	Frame: ComponentType<ActivityPanelFrameProps>;
	model: ActivityPanelModel;
}

export function ActivityPanelView({
	actions,
	Frame,
	model,
}: ActivityPanelViewProps): JSX.Element {
	const { t } = useTranslation("project");
	const removeLabel = t("tabPicker.hideTab");
	const { t: chatT } = useTranslation("chat");
	const layout = useWorkbenchLayout();
	const standalone = layout != null && layout.view !== "split";
	const chatActive = layout?.view === "chat";
	const floating = layout?.view === "floating";
	const layoutLabel = standalone ? chatT("workbenchLayout.split") : chatT("workbenchLayout.expand");
	const floatLabel = floating ? chatT("workbenchLayout.hide") : chatT("workbenchLayout.float");
	// A closed docked panel must not keep its measurement-heavy visual tree alive.
	// Floating tabs are independent windows and remain mounted below.
	const renderDockedPanel = model.isOpen;
	const tabBar =
		renderDockedPanel &&
		(model.tabItems.length > 0 || model.floatingTabs.length > 0 || model.showTabPicker) ? (
				<TabBar
					className="min-w-0 flex-1"
					items={model.tabItems}
					activateOnFileDragHover
					listRef={model.mainTabListRef}
					value={chatActive ? null : model.activeTab}
					onChange={actions.onTabChange}
					onTabDragStart={model.narrowSheet ? undefined : actions.onTabDragStart}
					onTabDragMove={model.narrowSheet ? undefined : actions.onTabDragMove}
					onTabDragEnd={model.narrowSheet ? undefined : actions.onTabDragEnd}
					suppressLayoutAnimation={model.isResizing}
					onRemove={model.knowledgeHistory ? undefined : actions.onRemoveTab}
					removeLabel={removeLabel}
					onReorder={model.knowledgeHistory ? undefined : actions.onReorderTabs}
					onOverflowChange={model.knowledgeHistory ? undefined : actions.onOverflowChange}
				/>
			) : null;

	const tabPicker = renderDockedPanel && model.showTabPicker ? (
				<PluginTabPicker
					hiddenTabs={model.restorableTabs}
					onRestore={actions.onRestoreTab}
					overflowTabs={model.overflowTabs}
					onSelectOverflow={(key) => actions.onTabChange(key as ActivityTabKey)}
					availablePluginTabs={model.availablePluginTabs}
					onAttachPlugin={actions.onAttachPluginTab}
				/>
			) : null;
	const [dockedOutlet, registerDockedOutlet] = useDockedOutlet();

	const panelBody = renderDockedPanel ? (
		<>
			{tabBar || tabPicker || layout ? (
				<ActivityPanelPrimitive.Header className={standalone ? "no-drag h-10 items-center" : "no-drag"}>
					{layout && standalone && (
						<Button
							size="sm"
							variant="ghost"
							aria-pressed={chatActive}
							className="shrink-0 gap-1 aria-pressed:bg-accent"
							onClick={() => layout.select("chat")}
						>
							<span className="icon-[solar--chat-round-line-linear] size-4" />
							{chatT("workbenchLayout.chat")}
						</Button>
					)}
					{tabBar}
					{tabPicker}
					{layout && standalone && !chatActive && (
						<Button
							variant="ghost"
							size="icon-sm"
							title={floatLabel}
							aria-label={floatLabel}
							aria-pressed={floating}
							className="shrink-0 aria-pressed:bg-accent"
							onClick={() => layout.select(floating ? "panel" : "floating")}
						>
							<span className="icon-[solar--chat-square-linear] size-4" />
						</Button>
					)}
					{layout && (
						<Button
							variant="ghost"
							size="icon-sm"
							className="shrink-0"
							title={layoutLabel}
							aria-label={layoutLabel}
							onClick={() => layout.select(standalone ? "split" : "panel")}
						>
							<span className={standalone ? "icon-[solar--sidebar-minimalistic-linear] size-4" : "icon-[solar--full-screen-linear] size-4"} />
						</Button>
					)}
				</ActivityPanelPrimitive.Header>
			) : null}
			<Frame className={chatActive ? "hidden" : undefined}>
				<ActivityPanelPrimitive.Body ref={model.panelRef}>
					<div ref={registerDockedOutlet} className="flex min-h-0 flex-1 flex-col" />
				</ActivityPanelPrimitive.Body>
			</Frame>
		</>
	) : null;

	return (
		<>
			<ActivityPanelPrimitive.Root
				isOpen={model.isOpen}
				isResizing={model.isResizing}
				width={model.width}
				minWidth={model.minWidth}
				maxWidth={model.maxWidth}
				onOpenChange={(open) => {
					if (!open) actions.onClose();
				}}
				onResizeStart={actions.onResizeStart}
				onResize={actions.onResize}
				onResizeEnd={actions.onResizeEnd}
			>
				<ActivityPanelPrimitive.Desktop present={!model.narrowSheet} style={standalone ? { width: "100%" } : undefined}>
					<ActivityPanelPrimitive.Surface style={standalone ? { width: "100%" } : undefined}>{panelBody}</ActivityPanelPrimitive.Surface>
					{!standalone && <ActivityPanelPrimitive.ResizeHandle />}
				</ActivityPanelPrimitive.Desktop>
				<ActivityPanelPrimitive.Sheet present={model.bottomSheet}>
					{panelBody}
				</ActivityPanelPrimitive.Sheet>
			</ActivityPanelPrimitive.Root>
			{model.dockPreviewBounds && (
				<div
					aria-hidden
					className="pointer-events-none fixed z-30 rounded-t-lg border border-primary/50 bg-primary/10"
					style={{
						left: model.dockPreviewBounds.left,
						top: model.dockPreviewBounds.top,
						width: model.dockPreviewBounds.width,
						height: model.dockPreviewBounds.height,
					}}
				/>
			)}
			{model.mountedTabs.map((tab) => {
				const floating = model.floatingTabs.find((placement) => placement.key === tab.id) ?? null;
				if (!renderDockedPanel && floating === null) return null;
				return (
					<ActivityTabSurface
						key={`${model.workspaceId}:${tab.id}`}
						actions={actions}
						dockedOutlet={dockedOutlet}
						Frame={Frame}
						floating={floating}
						isActiveDocked={!chatActive && floating === null && tab.id === model.activeTab}
						removeLabel={removeLabel}
						tab={tab}
					/>
				);
			})}
		</>
	);
}
