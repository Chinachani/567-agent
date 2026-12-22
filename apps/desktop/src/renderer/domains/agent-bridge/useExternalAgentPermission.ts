import type { AgentApprovalMode } from "@567agent/agent-bridge";
import { useEffect, useState } from "react";

export function useExternalAgentPermission(key: "agentBridgeSendEnabled" | "agentBridgeApprovalEnabled") {
	const [enabled, setEnabled] = useState<boolean>();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<"load" | "save">();
	const loading = enabled === undefined && error === undefined;

	useEffect(() => {
		if (!loading) return;
		let current = true;
		void window.agent567.config.get().then(
			(config) => {
				if (current) setEnabled(config[key] === true);
			},
			() => {
				if (current) setError("load");
			},
		);
		return () => {
			current = false;
		};
	}, [key, loading]);

	async function save(next: boolean) {
		if (enabled === undefined || saving) return;
		setSaving(true);
		setError(undefined);
		try {
			await window.agent567.config.set({ [key]: next });
			setEnabled(next);
		} catch {
			setError("save");
		} finally {
			setSaving(false);
		}
	}

	function retry() {
		setError(undefined);
	}

	return { enabled, saving, error, save, retry };
}

export type ExternalAgentPermission = ReturnType<typeof useExternalAgentPermission>;

export function useExternalAgentApprovalMode() {
	const [mode, setMode] = useState<AgentApprovalMode>();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<"load" | "save">();
	const loading = mode === undefined && error === undefined;

	useEffect(() => {
		if (!loading) return;
		let current = true;
		void window.agent567.config.get().then(
			(config) => {
				if (!current) return;
				if (
					config.agentBridgeApprovalMode === "review" ||
					config.agentBridgeApprovalMode === "ask" ||
					config.agentBridgeApprovalMode === "deny"
				) {
					setMode(config.agentBridgeApprovalMode);
					return;
				}
				setMode(config.agentBridgeApprovalEnabled === true ? "ask" : "review");
			},
			() => {
				if (current) setError("load");
			},
		);
		return () => {
			current = false;
		};
	}, [loading]);

	async function save(next: AgentApprovalMode) {
		if (mode === undefined || saving) return;
		setSaving(true);
		setError(undefined);
		try {
			await window.agent567.config.set({ agentBridgeApprovalMode: next });
			setMode(next);
		} catch {
			setError("save");
		} finally {
			setSaving(false);
		}
	}

	function retry() {
		setError(undefined);
	}

	return { mode, saving, error, save, retry };
}

export type ExternalAgentApprovalPermission = ReturnType<typeof useExternalAgentApprovalMode>;
