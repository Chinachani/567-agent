import type { IpcRenderer } from "electron";
import { PROJECT_COLLABORATION_CHANNELS } from "../../shared/project-collaboration.js";
import type { DesktopApi } from "../api.js";
import { onIpcEvent } from "./helper.js";

const CHANNELS = {
	EXPORT: "vetta:project:export",
	IMPORT: "vetta:project:import",
	CLONE: "vetta:project:clone",
	CANCEL_CLONE: "vetta:project:clone-cancel",
	READ_META: "vetta:project:read-meta",
	LIST: "vetta:projects:list",
	CREATE: "vetta:projects:create",
	OPEN: "vetta:projects:open",
	RENAME: "vetta:projects:rename",
	ARCHIVE: "vetta:projects:archive",
	UNARCHIVE: "vetta:projects:unarchive",
	REMOVE: "vetta:projects:remove",
} as const;

export function createProjectApi(ipc: IpcRenderer): Pick<DesktopApi, "project"> {
	return {
		project: {
			readCollaboration: (cwd, refresh) => ipc.invoke(PROJECT_COLLABORATION_CHANNELS.read, cwd, refresh),
			updateCollaboration: (cwd, patch) => ipc.invoke(PROJECT_COLLABORATION_CHANNELS.update, cwd, patch),
			controlCollaboration: (cwd, control) => ipc.invoke(PROJECT_COLLABORATION_CHANNELS.control, cwd, control),
			readWorktrees: (cwd) => ipc.invoke(PROJECT_COLLABORATION_CHANNELS.readWorktrees, cwd),
			createWorktree: (cwd, startRef) => ipc.invoke(PROJECT_COLLABORATION_CHANNELS.createWorktree, cwd, startRef),
			removeWorktree: (cwd, path) => ipc.invoke(PROJECT_COLLABORATION_CHANNELS.removeWorktree, cwd, path),
			onCollaborationChanged: (handler) => onIpcEvent(ipc, PROJECT_COLLABORATION_CHANNELS.changed, handler),
			export: (projectDir) => ipc.invoke(CHANNELS.EXPORT, projectDir),
			import: () => ipc.invoke(CHANNELS.IMPORT),
			clone: (input) => ipc.invoke(CHANNELS.CLONE, input),
			cancelClone: (requestId) => ipc.invoke(CHANNELS.CANCEL_CLONE, requestId),
			readMeta: (projectDir) => ipc.invoke(CHANNELS.READ_META, projectDir),
			list: () => ipc.invoke(CHANNELS.LIST),
			create: (input) => ipc.invoke(CHANNELS.CREATE, input),
			open: (input) => ipc.invoke(CHANNELS.OPEN, input),
			rename: (input) => ipc.invoke(CHANNELS.RENAME, input),
			archive: (path) => ipc.invoke(CHANNELS.ARCHIVE, path),
			unarchive: (path) => ipc.invoke(CHANNELS.UNARCHIVE, path),
			remove: (path) => ipc.invoke(CHANNELS.REMOVE, path),
		},
	};
}
