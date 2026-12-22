import type { DesktopAgentDelivery } from "../../../shared/agent-bridge-ipc";

export function errorText(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.replace(/^Error invoking remote method 'agent567:agent-bridge:[^']+': (?:Error: )?/u, "");
}

export function isActive(delivery: DesktopAgentDelivery | null | undefined) {
	return (
		delivery?.status === "starting" ||
		delivery?.status === "queued" ||
		delivery?.status === "running" ||
		delivery?.status === "waiting_user" ||
		delivery?.status === "waiting_external"
	);
}

export function isWriterConflict(delivery: DesktopAgentDelivery | null | undefined) {
	return (
		delivery?.errorCode === "session_writer_conflict" ||
		/ already has an active writer|thread is already open in another client/iu.test(delivery?.errorMessage ?? "")
	);
}
