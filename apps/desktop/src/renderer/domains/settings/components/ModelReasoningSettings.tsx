import { Button } from "@shared/components/ui/button";
import { MotionSelect } from "@vetta-org/theme-ui/settings";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { parseModelReasoningOverride } from "../../../../shared/model-reasoning";
import { CheckboxField } from "./SettingsFormFields";

type ReasoningMode = "auto" | "enabled" | "disabled";

type ModelReasoningMetadata = {
	reasoning?: boolean;
	reasoningLevels?: string[];
	defaultReasoningLevel?: string;
};

export function ModelReasoningSettings({
	providerId,
	modelId,
	metadata,
	override,
}: {
	providerId: string;
	modelId: string;
	metadata: ModelReasoningMetadata;
	override?: Record<string, unknown>;
}): JSX.Element {
	const { t } = useTranslation("settings");
	const initialMode: ReasoningMode =
		typeof override?.reasoning === "boolean" ? (override.reasoning ? "enabled" : "disabled") : "auto";
	const [mode, setMode] = useState<ReasoningMode>(initialMode);

	const metadataLevels = [
		...new Set(
			(metadata.reasoningLevels ?? []).filter(
				(level): level is string => typeof level === "string" && level.length > 0,
			),
		),
	];
	const overrideLevels = Array.isArray(override?.reasoningLevels)
		? override.reasoningLevels.filter(
				(item): item is string => typeof item === "string" && item.length > 0,
			)
		: [];
	const availableLevels = [...new Set([...metadataLevels, ...overrideLevels])];
	const [selectedLevels, setSelectedLevels] = useState<string[]>(
		overrideLevels.length > 0 ? overrideLevels : metadataLevels,
	);
	const [preferred, setPreferred] = useState(
		typeof override?.defaultReasoningLevel === "string"
			? override.defaultReasoningLevel
			: metadata.defaultReasoningLevel,
	);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<"saved" | "failed">();

	const defaultLevel = preferred && selectedLevels.includes(preferred) ? preferred : selectedLevels[0];
	let valid = true;
	try {
		if (mode === "enabled") {
			parseModelReasoningOverride({
				reasoning: true,
				reasoningLevels: selectedLevels,
				defaultReasoningLevel: defaultLevel,
			});
		}
	} catch {
		valid = false;
	}

	function toggleLevel(level: string): void {
		const next = selectedLevels.includes(level)
			? selectedLevels.filter((value) => value !== level)
			: [...selectedLevels, level];
		setSelectedLevels(next);
		if (preferred === level || !next.includes(preferred ?? "")) {
			setPreferred(next[0]);
		}
		setNotice(undefined);
	}

	async function save(): Promise<void> {
		if (busy || !valid) return;
		setBusy(true);
		setNotice(undefined);
		try {
			await window.agent567.models.setReasoning(
				providerId,
				modelId,
				mode === "auto"
					? null
					: {
							reasoning: mode === "enabled",
							reasoningLevels: mode === "enabled" ? selectedLevels : [],
							...(mode === "enabled" && { defaultReasoningLevel: defaultLevel }),
						},
			);
			setNotice("saved");
		} catch {
			setNotice("failed");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<span className="text-[12px] font-medium">{t("modelReasoning.title")}</span>
				<MotionSelect
					aria-label={t("modelReasoning.title")}
					value={mode}
					disabled={busy}
					onValueChange={(value) => {
						if (value === "auto" || value === "enabled" || value === "disabled") {
							setMode(value);
							setNotice(undefined);
						}
					}}
					options={(["auto", "enabled", "disabled"] as const).map((value) => ({
						value,
						label:
							value === "auto"
								? t("modelReasoning.auto")
								: value === "enabled"
									? t("modelReasoning.enabled")
									: t("modelReasoning.disabled"),
					}))}
				/>
			</div>
			<p className="text-[11px] text-muted-foreground">{t("modelReasoning.help")}</p>
			{mode === "enabled" && (
				<>
					<div className="space-y-2">
						<p className="text-[12px]">{t("modelReasoning.levels")}</p>
						{availableLevels.length > 0 ? (
							<div className="grid grid-cols-2 gap-2 rounded-lg border border-border/40 bg-card/30 p-3">
								{availableLevels.map((level) => (
									<CheckboxField
										key={level}
										checked={selectedLevels.includes(level)}
										disabled={busy}
										onChange={() => toggleLevel(level)}
										label={level}
									/>
								))}
							</div>
						) : (
							<p className="text-[12px] text-muted-foreground">{t("modelReasoning.levelsEmpty")}</p>
						)}
					</div>
					{selectedLevels.length > 0 && (
						<MotionSelect
							aria-label={t("modelReasoning.default")}
							value={defaultLevel ?? ""}
							disabled={busy}
							onValueChange={(value) => {
								setPreferred(value);
								setNotice(undefined);
							}}
							options={selectedLevels.map((value) => ({ value, label: value }))}
						/>
					)}
					{!valid && (
						<p role="alert" className="text-[12px] text-destructive">
							{t("modelReasoning.invalid")}
						</p>
					)}
				</>
			)}
			<Button
				size="sm"
				variant="outline"
				disabled={busy || !valid}
				onClick={() => void save()}
			>
				{t(busy ? "modelContext.saving" : "modelReasoning.save")}
			</Button>
			{notice && (
				<p role="status" className={notice === "failed" ? "text-destructive" : "text-muted-foreground"}>
					{notice === "saved" ? t("modelReasoning.saved") : t("modelReasoning.failed")}
				</p>
			)}
		</div>
	);
}
