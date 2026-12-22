import type { IpcRenderer } from "electron";
import {
	AGENT_BRIDGE_APPROVALS_CHANGED,
	AGENT_BRIDGE_CHANNELS as channels,
	type DesktopAgentBridgeApi,
} from "../../shared/agent-bridge-ipc.js";

export function createAgentBridgeApi(
	ipc: Pick<IpcRenderer, "invoke" | "on" | "removeListener">,
): DesktopAgentBridgeApi {
	return {
		sources: () => ipc.invoke(channels.SOURCES),
		catalog: (scope, cursor) => ipc.invoke(channels.CATALOG, scope, cursor),
		create: (scope) => ipc.invoke(channels.CREATE, scope),
		fork: (scope, selectionId) => ipc.invoke(channels.FORK, scope, selectionId),
		saved: (scope) => ipc.invoke(channels.SAVED, scope),
		setSaved: (scope, selectionId, save) => ipc.invoke(channels.SET_SAVED, scope, selectionId, save),
		history: (scope, selectionId) => ipc.invoke(channels.HISTORY, scope, selectionId),
		models: (scope, selectionId) => ipc.invoke(channels.MODELS, scope, selectionId),
		assertSendReady: (scope, selectionId) => ipc.invoke(channels.ASSERT_SEND_READY, scope, selectionId),
		send: (request) => ipc.invoke(channels.SEND, request),
		recent: (scope) => ipc.invoke(channels.RECENT, scope),
		chatStatus: (scope, selectionId, requestId) => ipc.invoke(channels.CHAT_STATUS, scope, selectionId, requestId),
		status: (scope, selectionId, requestId) => ipc.invoke(channels.STATUS, scope, selectionId, requestId),
		checkAcpDelivery: (scope, selectionId, requestId) =>
			ipc.invoke(channels.CHECK_ACP_DELIVERY, scope, selectionId, requestId),
		listApprovals: () => ipc.invoke(channels.LIST_APPROVALS),
		onApprovalsChanged: (handler) => {
			const notify = () => handler();
			ipc.on(AGENT_BRIDGE_APPROVALS_CHANGED, notify);
			return () => ipc.removeListener(AGENT_BRIDGE_APPROVALS_CHANGED, notify);
		},
		respondToApproval: (approvalId, approved) => ipc.invoke(channels.RESPOND_TO_APPROVAL, approvalId, approved),
		setExecutablePath: (client, path) => ipc.invoke(channels.SET_EXECUTABLE, { client, path }),
	};
}
