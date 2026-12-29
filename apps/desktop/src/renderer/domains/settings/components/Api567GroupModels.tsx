import { Button } from "@shared/components/ui/button";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

export function Api567GroupModels({
	models,
	imageModels,
	selectedChatModel,
	onSelectChat,
	selectedImageModel,
	onSelectImage,
	busy,
}: {
	models: readonly string[];
	imageModels: readonly string[];
	selectedChatModel?: string;
	onSelectChat: (model: string) => void;
	selectedImageModel?: string;
	onSelectImage: (model: string) => void;
	busy: boolean;
}): JSX.Element {
	const { t } = useTranslation("settings");
	const imageSet = new Set(imageModels);
	const images = [...imageSet];
	const chat = [...new Set(models)].filter((id) => !imageSet.has(id));
	return (
		<div className="mt-4 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-5 border-t border-border pt-4">
			{chat.length > 0 && (
				<ModelChoices
					label={t("api567Models.chat")}
					hint={t("api567Models.chatHint")}
					items={chat}
					value={selectedChatModel}
				>
					{(id) => (
						<ModelChoice
							key={id}
							id={id}
							disabled={busy}
							kind="chat"
							selected={selectedChatModel === id}
							onClick={() => onSelectChat(id)}
						/>
					)}
				</ModelChoices>
			)}
			{images.length > 0 && (
				<ModelChoices
					label={t("api567Models.images")}
					hint={t("api567Models.imageHint")}
					items={images}
					value={selectedImageModel}
				>
					{(id) => (
						<ModelChoice
							key={id}
							id={id}
							disabled={busy}
							kind="image"
							selected={selectedImageModel === id}
							onClick={() => onSelectImage(id)}
						/>
					)}
				</ModelChoices>
			)}
		</div>
	);
}

function ModelChoices({
	label,
	hint,
	items,
	value,
	children,
}: {
	label: string;
	hint: string;
	items: string[];
	value?: string;
	children: (model: string) => ReactNode;
}): JSX.Element {
	const ordered = value && items.includes(value) ? [value, ...items.filter((id) => id !== value)] : items;
	return (
		<section aria-label={label} className="min-w-0 space-y-2">
			<div className="flex items-baseline justify-between gap-3 px-2">
				<h4 className="min-w-0 text-[13px] font-semibold text-foreground">{label}</h4>
				<span className="text-[12px] tabular-nums text-muted-foreground">{items.length}</span>
			</div>
			<p className="px-2 text-[12px] leading-relaxed text-muted-foreground">{hint}</p>
			<div className="theme-scroll-area grid max-h-80 grid-cols-1 overflow-y-auto overscroll-contain">
				{ordered.map(children)}
			</div>
		</section>
	);
}

function ModelChoice({
	id,
	kind,
	selected,
	disabled,
	onClick,
}: {
	id: string;
	kind: "chat" | "image";
	selected: boolean;
	disabled: boolean;
	onClick: () => void;
}): JSX.Element {
	return (
		<Button
			title={id}
			variant="ghost"
			disabled={disabled}
			aria-pressed={selected}
			onClick={onClick}
			className={[
				"h-10 w-full min-w-0 justify-between gap-2 rounded-lg px-2.5 text-[13px] font-normal text-foreground",
				"transition-colors hover:bg-accent active:bg-muted disabled:opacity-50 motion-reduce:transition-none",
				"focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
				"aria-pressed:bg-foreground/10 aria-pressed:font-medium aria-pressed:hover:bg-foreground/15",
				kind === "chat" ? "aria-pressed:text-chat-accent" : "aria-pressed:text-image-accent",
			].join(" ")}
		>
			<span dir="auto" className="min-w-0 truncate text-left">
				{id}
			</span>
			{selected && <span aria-hidden="true" className="icon-[solar--check-circle-linear] size-4 shrink-0" />}
		</Button>
	);
}
