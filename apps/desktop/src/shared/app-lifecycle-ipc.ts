export const APP_LIFECYCLE_RENDERER_BOOT_PAINTED_CHANNEL = "vetta:app-lifecycle:renderer-boot-painted";
export const APP_LIFECYCLE_RENDERER_CONTENT_PAINTED_CHANNEL = "vetta:app-lifecycle:renderer-content-painted";
export const APP_LIFECYCLE_WHEN_READY_CHANNEL = "vetta:app-lifecycle:when-ready";
export const APP_LIFECYCLE_BOOT_PROGRESS_CHANNEL = "agent567:app-lifecycle:boot-progress";
export const APP_LIFECYCLE_GET_BOOT_PROGRESS_CHANNEL = "agent567:app-lifecycle:get-boot-progress";
export const APP_LIFECYCLE_RETRY_BOOT_MIGRATIONS_CHANNEL = "agent567:app-lifecycle:retry-boot-migrations";
export const APP_LIFECYCLE_DESIGN_SHARE_OPEN_CHANNEL = "vetta:app-lifecycle:design-share-open";

export interface AppBootProgress {
	phase: "idle" | "running" | "completed" | "failed";
	current: number;
	total: number;
	label?: string;
	error?: string;
}

export interface DesignShareOpenEvent {
	filePath: string;
}

export function isDesignSharePath(filePath: string): boolean {
	return /\.567design$/i.test(filePath);
}

export function findDesignSharePath(argv: readonly string[]): string | undefined {
	return argv.find(isDesignSharePath);
}
