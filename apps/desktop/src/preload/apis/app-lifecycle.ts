import type { IpcRenderer } from "electron";
import {
	APP_LIFECYCLE_BOOT_PROGRESS_CHANNEL,
	APP_LIFECYCLE_DESIGN_SHARE_OPEN_CHANNEL,
	APP_LIFECYCLE_GET_BOOT_PROGRESS_CHANNEL,
	APP_LIFECYCLE_RENDERER_BOOT_PAINTED_CHANNEL,
	APP_LIFECYCLE_RENDERER_CONTENT_PAINTED_CHANNEL,
	APP_LIFECYCLE_RETRY_BOOT_MIGRATIONS_CHANNEL,
	APP_LIFECYCLE_WHEN_READY_CHANNEL,
} from "../../shared/app-lifecycle-ipc.js";
import type { DesktopApi } from "../api.js";
import { onIpcEvent } from "./helper.js";

export function createAppLifecycleApi(ipcRenderer: IpcRenderer): Pick<DesktopApi, "appLifecycle"> {
	return {
		appLifecycle: {
			reportRendererBootPainted: () => {
				ipcRenderer.send(APP_LIFECYCLE_RENDERER_BOOT_PAINTED_CHANNEL);
			},
			reportRendererContentPainted: () => {
				ipcRenderer.send(APP_LIFECYCLE_RENDERER_CONTENT_PAINTED_CHANNEL);
			},
			whenReady: () => ipcRenderer.invoke(APP_LIFECYCLE_WHEN_READY_CHANNEL),
			getBootProgress: () => ipcRenderer.invoke(APP_LIFECYCLE_GET_BOOT_PROGRESS_CHANNEL),
			onBootProgress: (handler) => onIpcEvent(ipcRenderer, APP_LIFECYCLE_BOOT_PROGRESS_CHANNEL, handler),
			retryBootMigrations: () => ipcRenderer.invoke(APP_LIFECYCLE_RETRY_BOOT_MIGRATIONS_CHANNEL),
			onDesignShareOpen: (handler) => onIpcEvent(ipcRenderer, APP_LIFECYCLE_DESIGN_SHARE_OPEN_CHANNEL, handler),
		},
	};
}
