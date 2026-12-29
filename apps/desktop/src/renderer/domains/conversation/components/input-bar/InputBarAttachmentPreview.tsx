import { Button } from "@shared/components/ui/button";
import type { AppshotAttachment } from "@shared/store/atoms";
import { useId } from "react";
import { AppshotCard } from "../AppshotCard";

export interface InputBarAttachmentPreviewProps {
	readonly open: boolean;
	readonly renderContent: boolean;
	readonly className?: string;
	readonly pendingMessageEdit: boolean;
	readonly pendingEditHint: string;
	readonly cancelPendingEditLabel: string;
	readonly appshotAttachment: AppshotAttachment | null;
	readonly images: ReadonlyArray<{
		readonly path: string;
		readonly name: string;
		readonly url: string;
		readonly label: string;
	}>;
	readonly removeImageLabel: string;
	readonly onCancelPendingEdit: () => void;
	readonly onRemoveAppshot: () => void;
	readonly onOpenImagePreview: (index: number) => void;
	readonly onRemoveImage: (path: string) => void;
}

/** Non-inline attachment previews rendered above the editor. */
export function InputBarAttachmentPreview({
	open,
	renderContent,
	className,
	pendingMessageEdit,
	pendingEditHint,
	cancelPendingEditLabel,
	appshotAttachment,
	images,
	removeImageLabel,
	onCancelPendingEdit,
	onRemoveAppshot,
	onOpenImagePreview,
	onRemoveImage,
}: InputBarAttachmentPreviewProps): JSX.Element {
	const labelId = useId();
	return (
		<div
			aria-hidden={!open}
			inert={!open}
			className="grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none"
			style={{
				gridTemplateRows: open ? "1fr" : "0fr",
				opacity: open ? 1 : 0,
			}}
		>
			<div className="min-h-0 overflow-hidden rounded-t-[inherit]">
				{renderContent ? (
					<div className={["space-y-1.5 px-3 pt-3", className].filter(Boolean).join(" ")}>
						{pendingMessageEdit ? (
							<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted px-2.5 py-1 text-[12px] text-foreground">
								<span className="min-w-0 flex-1 leading-snug">{pendingEditHint}</span>
								<Button
									type="button"
									variant="ghost"
									disabled={!open}
									onClick={onCancelPendingEdit}
									className="h-8 rounded-md px-2 text-[12px] text-foreground transition-colors hover:bg-accent active:bg-background focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none"
								>
									{cancelPendingEditLabel}
								</Button>
							</div>
						) : null}

						{appshotAttachment ? <AppshotCard data={appshotAttachment} onRemove={onRemoveAppshot} /> : null}

						{images.length > 0 ? (
							<div className="theme-scroll-area flex max-h-36 flex-wrap items-center gap-2 overflow-y-auto p-1">
								{images.map((image, index) => (
									<div
										key={image.path}
										className="flex max-w-full items-center gap-1 rounded-lg border border-border bg-card p-1"
									>
										<Button
											type="button"
											variant="ghost"
											disabled={!open}
											onClick={() => onOpenImagePreview(index)}
											className="h-12 min-w-0 shrink gap-2 rounded-md pl-0 pr-1 text-foreground transition-colors hover:bg-accent active:bg-muted focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none"
											title={image.name}
											aria-label={image.name}
										>
											<img src={image.url} alt={image.name} className="size-12 shrink-0 rounded-md object-cover" />
											<span className="flex min-w-0 max-w-36 flex-col items-start gap-0.5 text-[12px]">
												<span className="max-w-full truncate text-muted-foreground">{image.label}</span>
												<span id={`${labelId}-${index}`} dir="auto" className="max-w-full truncate">
													{image.name}
												</span>
											</span>
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="icon"
											disabled={!open}
											onClick={() => onRemoveImage(image.path)}
											className="size-11 shrink-0 rounded-md text-foreground transition-colors hover:text-destructive active:bg-muted focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none"
											title={removeImageLabel}
											aria-label={removeImageLabel}
											aria-describedby={`${labelId}-${index}`}
										>
											<span aria-hidden="true" className="icon-[solar--close-circle-linear] size-5" />
										</Button>
									</div>
								))}
							</div>
						) : null}
					</div>
				) : null}
			</div>
		</div>
	);
}
