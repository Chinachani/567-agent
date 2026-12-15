import { SplashFooter, SplashInputHeader, SplashNotice } from "@vetta-org/theme-ui/overlays/SplashParts";
import { projectNameError } from "@vetta-org/theme-ui/project/NewProjectDialogView";
import { Button } from "@vetta-org/ui/button";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useEscapeKey } from "./useEscapeKey";

interface AddProjectNameStepProps {
	onConfirm: (name: string) => Promise<string>;
	onCreated: () => void;
	onBack: () => void;
	/** 已被占用的项目名；命中时在确认那一刻拦下，否则重名会静默复用旧项目。 */
	isNameTaken: (name: string) => boolean;
}

/** 新建项目：头部变成项目名输入框。 */
export function AddProjectNameStep({
	onConfirm,
	onCreated,
	onBack,
	isNameTaken,
}: AddProjectNameStepProps): JSX.Element {
	const { t } = useTranslation("project");
	const input = useRef<HTMLInputElement>(null);
	const [name, setName] = useState("");
	const [error, setError] = useState("");
	const [creating, setCreating] = useState(false);
	useEscapeKey(onBack);

	const submit = async (): Promise<void> => {
		if (creating) return;
		const trimmed = name.trim();
		const issue = projectNameError(trimmed, isNameTaken);
		if (issue) {
			setError(t(`newProjectDialog.${issue}`));
			input.current?.focus();
			return;
		}
		setError("");
		setCreating(true);
		try {
			await onConfirm(trimmed);
		} catch (cause) {
			setCreating(false);
			setError(t("newProjectDialog.failed", { message: cause instanceof Error ? cause.message : String(cause) }));
			return;
		}
		// 用户可能已返回并打开另一项，旧请求完成时只关闭发起它的步骤。
		if (input.current) onCreated();
	};

	return (
		<>
			<SplashInputHeader
				icon="icon-[solar--add-folder-linear]"
				label={t("newProjectDialog.title")}
				placeholder={t("newProjectDialog.placeholder")}
				inputRef={input}
				disabled={creating}
				value={name}
				invalid={Boolean(error)}
				backLabel={t("addProjectSplash.back")}
				onBack={onBack}
				onChange={(value) => {
					setName(value);
					setError("");
				}}
				onSubmit={() => void submit()}
			/>
			<SplashNotice tone={error ? "error" : "muted"}>{error || t("newProjectDialog.description")}</SplashNotice>
			<SplashFooter className="py-2">
				<span>{t("addProjectSplash.hintBack")}</span>
				<Button
					variant="primary"
					size="sm"
					className="ml-auto"
					title={t("addProjectSplash.hintCreate")}
					disabled={creating}
					onClick={() => void submit()}
				>
					{creating ? t("newProjectDialog.creating") : t("newProjectDialog.create")}
				</Button>
			</SplashFooter>
		</>
	);
}
