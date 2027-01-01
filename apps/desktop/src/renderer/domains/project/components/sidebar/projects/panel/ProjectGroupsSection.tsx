import { isSshProjectUri } from "@567agent/ssh-transport/project-uri";
import { useProjectLocationLabel } from "../../../../hooks/useProjectLocationLabel";
import { ProjectGroup } from "../ProjectGroup";
import type { ProjectsPanelModel } from "./types";

interface ProjectGroupsSectionProps {
	model: ProjectsPanelModel;
	scrollParent: HTMLElement | null;
}

export function ProjectGroupsSection({
	model,
	scrollParent,
}: ProjectGroupsSectionProps): JSX.Element {
	const locationLabel = useProjectLocationLabel(model.filteredProjects.some((project) => isSshProjectUri(project.cwd)));
	return (
		<>
			{model.filteredProjects.map((project) => (
				<ProjectGroup
					key={project.cwd}
					project={project}
					locationLabel={locationLabel(project.cwd)}
					scrollParent={scrollParent}
					sessions={model.projectSessions(project.cwd)}
					isExpanded={model.expandedProjects.has(project.cwd)}
					sessionsLoading={model.projectSessionsLoading(project.cwd)}
					isActive={model.actions.isProjectActive(project.cwd)}
					activeSessionPath={model.activeSessionPath}
					activeTeamSessionId={model.activeTeamSessionId}
					onExpand={model.actions.expandProject}
					onCollapse={model.actions.collapseProject}
					onNavigateProject={model.actions.navigateProject}
					onNewSession={model.actions.batchNewSession}
					onSelectSession={model.actions.selectSession}
					onDeleteSession={model.actions.deleteConversation}
					onRenameSession={model.actions.renameSession}
				/>
			))}
			{model.showBatchGroup &&
				model.batchProjects.map(({ project, sessions }) => (
					<ProjectGroup
						key={project.cwd}
						project={project}
						scrollParent={scrollParent}
						sessions={sessions}
						isExpanded={model.expandedBatchProjects.has(project.cwd)}
						sessionsLoading={false}
						isActive={model.actions.isProjectActive(project.cwd)}
						activeSessionPath={model.activeSessionPath}
						activeTeamSessionId=""
						onExpand={model.actions.expandBatchProject}
						onCollapse={model.actions.collapseBatchProject}
						onNavigateProject={model.actions.navigateProject}
						onNewSession={model.actions.batchNewSession}
						onSelectSession={model.actions.selectBatchSession}
						onDeleteSession={model.actions.deleteConversation}
						onRenameSession={model.actions.renameSession}
					/>
				))}
		</>
	);
}
