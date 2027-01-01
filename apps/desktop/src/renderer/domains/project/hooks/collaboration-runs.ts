import type { ProjectCollaborationTaskView } from "@vetta-org/theme-ui/project";
import type { TFunction } from "i18next";
import type { ProjectCollaborationTask } from "@/shared/project-collaboration";

export interface CollaborationStep extends ProjectCollaborationTaskView {
	rootId: string;
	started: boolean;
	endReason: ProjectCollaborationTask["endReason"];
}

export function collaborationRuns(steps: CollaborationStep[], t: TFunction<"project">) {
	const groups = new Map<string, CollaborationStep[]>();
	for (const step of steps) {
		const group = groups.get(step.rootId);
		if (group) group.push(step);
		else groups.set(step.rootId, [step]);
	}
	return [...groups].map(([rootId, items]) => {
		const first = items[0];
		const latest = items.reduce((left, right) => (left.updatedAt > right.updatedAt ? left : right));
		const active =
			items.find((item) => item.status === "running") ??
			items.find((item) => item.status === "queued" || item.status === "waiting");
		const stopping = items.some((item) => item.status === "running" && item.endReason);
		const finished = items.some((item) => item.endReason === "finish");
		const problem = items.find((item) => ["attention", "failed", "interrupted"].includes(item.status));
		const current = active ?? problem ?? latest;
		const summary: ProjectCollaborationTaskView = {
			...first,
			id: rootId,
			status: current.status,
			statusLabel: stopping
				? t("collaboration.run.stopping")
				: finished
					? t("collaboration.run.finished")
					: current.statusLabel,
			targetName: current.targetName,
			updatedAt: latest.updatedAt,
			updatedLabel: latest.updatedLabel,
			// The shared project list searches this field. Include every step in the run.
			result:
				items.length === 1
					? first.result
					: items
							.map((item) =>
								[
									item.objective,
									item.sourceName,
									item.targetName,
									item.kindLabel,
									item.statusLabel,
									item.result,
									item.error,
								].join(" "),
							)
							.join(" "),
		};
		return {
			summary,
			steps: items,
			stopping,
			finished,
			canStopRun: items.filter((item) => ["queued", "running", "waiting"].includes(item.status)).length > 1,
			canFinish: Boolean(active && !stopping && !finished && items.some((item) => item.result?.trim())),
		};
	});
}
