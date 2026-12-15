import { contextBridge, ipcRenderer } from "electron";

const remoteDesktopApi = {
	openScreen: () => ipcRenderer.invoke("agent567:screen:open"),
	nextFrame: (id: string) => ipcRenderer.invoke("agent567:screen:frame", id),
	closeScreen: (id: string) => ipcRenderer.send("agent567:screen:close", id),
	requestCapture(routeIndex: number): void {
		ipcRenderer.send("agent567:remote-desktop:request-capture", routeIndex);
	},
	onInput(message: unknown): void {
		ipcRenderer.send("agent567:remote-desktop:input", message);
	},
};

contextBridge.exposeInMainWorld("agent567RemoteDesktop", remoteDesktopApi);
