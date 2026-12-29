// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InputBarAttachmentPreview } from "./InputBarAttachmentPreview";

afterEach(cleanup);

describe("InputBarAttachmentPreview", () => {
	it("keeps edit and image actions attached to the preview ability", () => {
		const onCancelPendingEdit = vi.fn();
		const onOpenImagePreview = vi.fn();
		const onRemoveImage = vi.fn();
		render(
			<InputBarAttachmentPreview
				open
				renderContent
				pendingMessageEdit
				pendingEditHint="Editing the previous message"
				cancelPendingEditLabel="Cancel edit"
				appshotAttachment={null}
				images={[{ path: "C:/diagram.png", name: "diagram.png", url: "image-url", label: "Image 1" }]}
				removeImageLabel="Remove image"
				onCancelPendingEdit={onCancelPendingEdit}
				onRemoveAppshot={vi.fn()}
				onOpenImagePreview={onOpenImagePreview}
				onRemoveImage={onRemoveImage}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Cancel edit" }));
		fireEvent.click(screen.getByRole("button", { name: "diagram.png" }));
		fireEvent.click(screen.getByRole("button", { name: "Remove image" }));

		expect(onCancelPendingEdit).toHaveBeenCalledOnce();
		expect(onOpenImagePreview).toHaveBeenCalledWith(0);
		expect(onRemoveImage).toHaveBeenCalledWith("C:/diagram.png");
	});

	it("keeps the filename and reference visible and releases focus while the preview collapses", () => {
		const preview = (open: boolean) => (
			<InputBarAttachmentPreview
				open={open}
				renderContent
				pendingMessageEdit={false}
				pendingEditHint=""
				cancelPendingEditLabel="Cancel edit"
				appshotAttachment={null}
				images={[{ path: "diagram", name: "diagram.png", url: "image-url", label: "Image 1" }]}
				removeImageLabel="Remove image"
				onCancelPendingEdit={vi.fn()}
				onRemoveAppshot={vi.fn()}
				onOpenImagePreview={vi.fn()}
				onRemoveImage={vi.fn()}
			/>
		);
		const view = render(preview(true));
		expect(screen.getByText("Image 1")).toBeTruthy();
		expect(screen.getByText("diagram.png")).toBeTruthy();
		const remove = screen.getByRole("button", { name: "Remove image", description: "diagram.png" });
		expect(remove.closest("[inert]")).toBeNull();
		view.rerender(preview(false));
		expect(remove.closest("[inert]")).toBe(view.container.firstElementChild);
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("retains the collapsing shell while its content is unmounted", () => {
		const view = render(
			<InputBarAttachmentPreview
				open={false}
				renderContent={false}
				pendingMessageEdit={false}
				pendingEditHint=""
				cancelPendingEditLabel="Cancel edit"
				appshotAttachment={null}
				images={[]}
				removeImageLabel="Remove image"
				onCancelPendingEdit={vi.fn()}
				onRemoveAppshot={vi.fn()}
				onOpenImagePreview={vi.fn()}
				onRemoveImage={vi.fn()}
			/>,
		);

		expect(view.container.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
		expect(screen.queryByRole("button")).toBeNull();
	});
});
