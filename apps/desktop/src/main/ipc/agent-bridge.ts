import { isLocalAgentClient, type LocalAgentClientId } from "@567agent/agent-bridge";
import { type IpcMainInvokeEvent, ipcMain, type WebContents } from "electron";
import { z } from "zod";
import { AGENT_BRIDGE_CHANNELS as channels } from "../../shared/agent-bridge-ipc.js";
import { desktopAgentApprovals, getDesktopAgentBridge } from "../agent-bridge/desktop-agent-bridge-instance.js";
import { persistExternalAgentCliPath } from "../config/desktop-config-store.js";
import { addExternalHistoryEstimates } from "../models/external-history-pricing.js";
import { getCachedCatalog } from "../models/presets/sync.js";
import { assertTrustedMainRenderer } from "./trusted-renderer.js";

const uuid = z.string().uuid();
const scope = z.strictObject({
	hostId: z.string().min(1).max(128).nullable(),
	project: z.string().min(1).max(8192),
	client: z.custom<LocalAgentClientId>(isLocalAgentClient),
});
const send = z.strictObject({
	scope,
	selectionId: uuid,
	requestId: uuid,
	prompt: z
		.string()
		.trim()
		.min(1)
		.max(64 * 1024),
	model: z
		.string()
		.trim()
		.min(1)
		.max(512)
		.regex(/^[^\p{Cc}]+$/u)
		.optional(),
	reasoningEffort: z
		.string()
		.trim()
		.min(1)
		.max(128)
		.regex(/^[^\p{Cc}]+$/u)
		.optional(),
	checkedUnconfirmedRequestId: uuid.optional(),
	targetId: z
		.string()
		.regex(/^[a-f0-9]{64}$/u)
		.optional(),
	expectedStateRevision: z
		.string()
		.regex(/^[a-f0-9]{64}$/u)
		.optional(),
});
const executablePath = z.strictObject({
	client: z.custom<LocalAgentClientId>(isLocalAgentClient),
	path: z.string().trim().max(8192).nullable(),
});

export function registerAgentBridgeIpc(owner: WebContents): () => void {
	const detachApprovals = desktopAgentApprovals.attach(owner);
	const handle = (channel: string, run: (...args: unknown[]) => unknown) => {
		ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
			assertTrustedMainRenderer(event, owner);
			return run(...args);
		});
	};
	handle(channels.SOURCES, () => getDesktopAgentBridge().sources());
	handle(channels.CATALOG, (selection, cursor) =>
		getDesktopAgentBridge().catalog(scope.parse(selection), uuid.optional().parse(cursor)),
	);
	handle(channels.CREATE, (selection) => getDesktopAgentBridge().create(scope.parse(selection)));
	handle(channels.FORK, (selection, selectionId) =>
		getDesktopAgentBridge().fork(scope.parse(selection), uuid.parse(selectionId)),
	);
	handle(channels.SAVED, (selection) => getDesktopAgentBridge().saved(scope.parse(selection)));
	handle(channels.SET_SAVED, (selection, selectionId, save) =>
		getDesktopAgentBridge().setSaved(scope.parse(selection), uuid.parse(selectionId), z.boolean().parse(save)),
	);
	handle(channels.HISTORY, async (selection, selectionId) => {
		const target = scope.parse(selection);
		const history = await getDesktopAgentBridge().history(target, uuid.parse(selectionId));
		return target.client === "codex"
			? addExternalHistoryEstimates(target.client, history, await getCachedCatalog())
			: history;
	});
	handle(channels.MODELS, (selection, id) => getDesktopAgentBridge().models(scope.parse(selection), uuid.parse(id)));
	handle(channels.ASSERT_SEND_READY, (selection, selectionId) =>
		getDesktopAgentBridge().assertSendReady(scope.parse(selection), uuid.parse(selectionId)),
	);
	handle(channels.SEND, (request) => getDesktopAgentBridge().send(send.parse(request)));
	handle(channels.RECENT, (selection) => getDesktopAgentBridge().recent(scope.parse(selection)));
	handle(channels.CHAT_STATUS, (selection, id, requestId) =>
		getDesktopAgentBridge().chatStatus(scope.parse(selection), uuid.parse(id), uuid.optional().parse(requestId)),
	);
	handle(channels.STATUS, (selection, id, requestId) =>
		getDesktopAgentBridge().status(scope.parse(selection), uuid.parse(id), uuid.optional().parse(requestId)),
	);
	handle(channels.CHECK_ACP_DELIVERY, (selection, id, requestId) =>
		getDesktopAgentBridge().checkAcpDelivery(scope.parse(selection), uuid.parse(id), uuid.parse(requestId)),
	);
	handle(channels.LIST_APPROVALS, () => desktopAgentApprovals.list(owner));
	handle(channels.RESPOND_TO_APPROVAL, (id, approved) =>
		desktopAgentApprovals.respond(owner, uuid.parse(id), z.boolean().parse(approved)),
	);
	handle(channels.SET_EXECUTABLE, (input) => {
		const parsed = executablePath.parse(input);
		return persistExternalAgentCliPath(parsed.client, parsed.path ?? undefined);
	});
	return () => {
		detachApprovals();
		for (const channel of Object.values(channels)) ipcMain.removeHandler(channel);
	};
}
