import {
	CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION,
	CODING_AGENT_TOOL_ROUND_LIMIT_CONFIGURATION,
} from "@567agent/coding-agent/settings";
import type { DesktopRuntimeConfigurationCatalog } from "@preload/api";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import type { ModelCallLimitSettingsModel } from "@vetta-org/theme-ui/settings";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

const limits = {
	modelCallLimit: CODING_AGENT_MODEL_CALL_LIMIT_CONFIGURATION,
	toolRoundLimit: CODING_AGENT_TOOL_ROUND_LIMIT_CONFIGURATION,
};

type LimitKind = keyof typeof limits;

function readValue(kind: LimitKind, catalog?: DesktopRuntimeConfigurationCatalog) {
	const definition = limits[kind];
	const entry = catalog?.entries.find(({ configurationId }) => configurationId === definition.id);
	if (catalog && !entry) throw new Error(`Missing configuration: ${definition.id}`);
	const value = entry ? entry.value : definition.defaultValue;
	if (kind === "toolRoundLimit") {
		const { enabled, maxRounds } = limits.toolRoundLimit.codec.decode(value);
		return { enabled, count: maxRounds };
	}
	const { enabled, maxCalls } = limits.modelCallLimit.codec.decode(value);
	return { enabled, count: maxCalls };
}

export function useModelCallLimitSettingsModel(kind: LimitKind = "modelCallLimit"): ModelCallLimitSettingsModel {
	const { t } = useTranslation("settings");
	const defaults = readValue(kind);
	const [applied, setApplied] = useState<ReturnType<typeof readValue>>();
	const [enabled, setEnabled] = useState<boolean>(defaults.enabled);
	const [limit, setLimit] = useState(String(defaults.count));
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<"loadFailed" | "saveFailed">();
	const [saved, setSaved] = useState(false);
	const [reload, setReload] = useState(0);
	const inFlight = useRef(false);
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	useEffect(() => {
		let cancelled = false;
		if (reload > 0) setSaved(false);
		setLoading(true);
		setError(undefined);
		void (async () => {
			await waitForCommittedPaint();
			if (cancelled) return;
			try {
				const value = readValue(kind, await window.agent567.runtimeConfiguration.list());
				if (cancelled) return;
				setApplied(value);
				setEnabled(value.enabled);
				setLimit(String(value.count));
				setSaved(false);
			} catch {
				if (!cancelled) setError("loadFailed");
			} finally {
				if (!cancelled) setLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [kind, reload]);
	const parsed = /^\d+$/.test(limit.trim()) ? Number(limit.trim()) : NaN;
	const valid = Number.isSafeInteger(parsed) && parsed > 0;
	const invalid = enabled && !valid;
	const count = valid ? parsed : (applied?.count ?? defaults.count);
	const dirty = Boolean(applied && (enabled !== applied.enabled || count !== applied.count));
	const canSave = Boolean(applied && dirty && !invalid && !loading && !saving);
	const save = async (): Promise<void> => {
		if (!canSave || inFlight.current) return;
		inFlight.current = true;
		setSaving(true);
		setSaved(false);
		setError(undefined);
		try {
			await waitForCommittedPaint();
			if (!mounted.current) return;
			const patch = { enabled, [kind === "toolRoundLimit" ? "maxRounds" : "maxCalls"]: count };
			const value = readValue(kind, await window.agent567.runtimeConfiguration.set(limits[kind].id, patch));
			if (!mounted.current) return;
			setApplied(value);
			setLimit(String(value.count));
			setSaved(true);
		} catch {
			if (mounted.current) setError("saveFailed");
		} finally {
			inFlight.current = false;
			if (mounted.current) setSaving(false);
		}
	};
	return {
		loading,
		saving,
		enabled,
		limit,
		invalid,
		canSave,
		error: error ? t(`modelCallLimit.${error}`) : undefined,
		status: loading ? t("modelCallLimit.loading") : saved ? t("modelCallLimit.saved") : undefined,
		labels: {
			title: t(`${kind}.title`),
			limit: t(`${kind}.limit`),
			description: t(`${kind}.description`),
			maxCalls: t(`${kind}.maxCalls`),
			timing: t(`${kind}.timing`),
			unlimited: t(`${kind}.unlimited`),
			invalid: t("modelCallLimit.invalid"),
			save: t("modelCallLimit.save"),
			saving: t("modelCallLimit.saving"),
			reset: t("modelCallLimit.reset"),
			retry: t("modelCallLimit.retry"),
		},
		actions: {
			setEnabled: (value) => {
				setEnabled(value);
				setSaved(false);
			},
			setLimit: (value) => {
				setLimit(value);
				setSaved(false);
			},
			save: () => {
				void save();
			},
			reset: () => {
				setEnabled(defaults.enabled);
				setLimit(String(defaults.count));
				setSaved(false);
				setError(undefined);
			},
			reload: () => {
				if (error === "saveFailed") void save();
				else setReload((value) => value + 1);
			},
		},
	};
}
