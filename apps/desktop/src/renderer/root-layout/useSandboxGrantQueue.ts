import { useEffect } from "react";
import type { SandboxPermissionDrawerState } from "../shared/store/ui-atoms";

type Grant = Parameters<Parameters<typeof window.agent567.session.onSandboxGrantRequest>[0]>[0];

export function useSandboxGrantQueue(setDrawer: (drawer: SandboxPermissionDrawerState | null) => void) {
	useEffect(() => {
		const session = window.agent567.session;
		const queue: Grant[] = [];
		const showFirst = () => {
			const request = queue[0];
			if (!request) return setDrawer(null);
			const decide = (decision: "allow_once" | "allow_session" | "deny") => {
				if (queue[0] !== request) return;
				queue.shift();
				void session.respondToSandboxGrant(request.requestId, decision);
				showFirst();
			};
			setDrawer({
				requestId: request.requestId,
				runtimeId: request.sessionId,
				title: request.title,
				message: request.message,
				sensitive: request.sensitive,
				onConfirm: () => decide("allow_once"),
				onCancel: () => decide("deny"),
				onAllowSession: request.sensitive ? undefined : () => decide("allow_session"),
			});
		};
		const unsubscribe = session.onSandboxGrantRequest((request) => {
			queue.push(request);
			if (queue.length === 1) showFirst();
		});
		const unsubscribeResolved = session.onSandboxGrantResolved(({ requestId, sessionId }) => {
			const index = queue.findIndex((item) => item.requestId === requestId && item.sessionId === sessionId);
			if (index === -1) return;
			queue.splice(index, 1);
			if (index === 0) showFirst();
		});
		return () => {
			unsubscribe();
			unsubscribeResolved();
			queue.length = 0;
		};
	}, [setDrawer]);
}
