import type { Project, SessionInfo } from "@shared/store/atoms";
import { resolveDesktopSessionOpenTarget } from "@/shared/session-access";
import { COMMAND_MENU_GROUP_LIMIT, type CommandMenuSession } from "../types";

function isOpenable(session: SessionInfo): session is CommandMenuSession["session"] {
	return !!session.access && resolveDesktopSessionOpenTarget(session.access) !== "unavailable";
}

export function listCachedRecentSessions(
	projects: readonly Project[],
	imCwd: string,
	sessionsByCwd: ReadonlyMap<string, readonly SessionInfo[]>,
): CommandMenuSession[] {
	const sources = new Map<string, Pick<CommandMenuSession, "sourceKind" | "sourceName">>();
	for (const project of projects) {
		if (project.type === "batch") continue;
		sources.set(project.cwd, {
			sourceKind: project.isDefault ? "conversation" : "project",
			sourceName: project.isDefault ? undefined : project.name,
		});
	}
	if (imCwd) sources.set(imCwd, { sourceKind: "claw" });

	const recentByPath = new Map<string, CommandMenuSession>();
	for (const [sourceCwd, source] of sources) {
		for (const session of sessionsByCwd.get(sourceCwd) ?? []) {
			if (!isOpenable(session)) continue;
			const previous = recentByPath.get(session.path);
			if (!previous || session.modifiedAt > previous.session.modifiedAt) {
				recentByPath.set(session.path, { ...source, sourceCwd, session });
			}
		}
	}
	// 只维护菜单能显示的几项，同一时间按路径首次出现的顺序排列。
	const recent: CommandMenuSession[] = [];
	for (const entry of recentByPath.values()) {
		const time = entry.session.modifiedAt;
		if (recent.length === COMMAND_MENU_GROUP_LIMIT && time <= recent[recent.length - 1].session.modifiedAt) continue;
		const index = recent.findIndex((item) => item.session.modifiedAt < time);
		recent.splice(index < 0 ? recent.length : index, 0, entry);
		if (recent.length > COMMAND_MENU_GROUP_LIMIT) recent.pop();
	}
	return recent;
}
