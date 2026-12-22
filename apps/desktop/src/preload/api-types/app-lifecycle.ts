import type { AppBootProgress, DesignShareOpenEvent } from "../../shared/app-lifecycle-ipc.js";

export interface DesktopAppLifecycleApi {
	reportRendererBootPainted(): void;
	reportRendererContentPainted(): void;
	whenReady(): Promise<void>;
	getBootProgress(): Promise<AppBootProgress>;
	onBootProgress(handler: (progress: AppBootProgress) => void): () => void;
	retryBootMigrations(): Promise<boolean>;
	onDesignShareOpen(handler: (event: DesignShareOpenEvent) => void): () => void;
}
