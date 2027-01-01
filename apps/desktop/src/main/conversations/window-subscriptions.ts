import type { WebContents } from "electron";

/** Renderer reloads and closing one pop-out release only subscriptions owned by that document. */
export class WindowSubscriptions {
	private readonly entries = new Map<string, { owner: WebContents; dispose: () => void }>();

	add(id: string, owner: WebContents, release: () => void): () => void {
		const onNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
			if (details.isMainFrame && !details.isSameDocument) dispose();
		};
		const dispose = () => {
			if (!this.entries.delete(id)) return;
			owner.removeListener("destroyed", dispose);
			owner.removeListener("render-process-gone", dispose);
			owner.removeListener("did-start-navigation", onNavigation);
			release();
		};
		this.entries.set(id, { owner, dispose });
		owner.once("destroyed", dispose);
		owner.once("render-process-gone", dispose);
		owner.on("did-start-navigation", onNavigation);
		return dispose;
	}

	remove(id: string, owner: WebContents): void {
		const entry = this.entries.get(id);
		if (entry?.owner === owner) entry.dispose();
	}

	clear(): void {
		for (const entry of this.entries.values()) entry.dispose();
	}
}
