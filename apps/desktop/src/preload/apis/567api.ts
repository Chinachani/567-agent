import type { IpcRenderer } from "electron";
import type { Api567Api, Api567Status } from "../api-types/567api.js";
import { onIpcEvent } from "./helper.js";

export function create567Api(ipc: IpcRenderer): { api567: Api567Api } {
	return {
		api567: {
			deviceGrant: (input) => ipc.invoke("agent567:account:grant", input),
			accountCenter: (input) => ipc.invoke("agent567:account:center", input),
			getSiteUsage: (query) => ipc.invoke("agent567:usage:site", query),
			getBilledUsage: (year) => ipc.invoke("agent567:usage:billed", year),
			getLocalUsageLog: (refresh) => ipc.invoke("agent567:usage:local", refresh),
			getLocalUsageCallDetail: (id) => ipc.invoke("agent567:usage:local-detail", id),
			probeServiceRoute: (route, requestId) => ipc.invoke("agent567:service-route:probe", route, requestId),
			refreshServiceRoutes: (force) => ipc.invoke("agent567:service-route:refresh", force === true),
			selectServiceRoute: (route, requestId) => ipc.invoke("agent567:service-route:select", route, requestId),
			cancelServiceRouteRequest: (requestId) => ipc.invoke("agent567:service-route:cancel", requestId),
			getStatus: () => ipc.invoke("vetta:567api:get-status"),
			getAvailableGroups: (force?: boolean) => ipc.invoke("vetta:567api:get-groups", force),
			syncGroup: (groupName: string) => ipc.invoke("vetta:567api:sync-group", groupName),
			removeGroup: (groupName: string) => ipc.invoke("vetta:567api:remove-group", groupName),
			setActiveGroup: (groupName, modelName) => ipc.invoke("vetta:567api:set-active-group", groupName, modelName),
			setImageGroup: (groupName: string) => ipc.invoke("vetta:567api:set-image-group", groupName),
			setImageModel: (modelName: string) => ipc.invoke("vetta:567api:set-image-model", modelName),
			loginWithAccessToken: (token: string) => ipc.invoke("vetta:567api:login-access-token", token),
			loginWithPassword: (credentials) =>
				ipc.invoke("vetta:567api:login-password", credentials.username, credentials.password),
			login: (credentials) => ipc.invoke("vetta:567api:login-password", credentials.username, credentials.password),
			sendVerificationCode: (email: string) => ipc.invoke("vetta:567api:send-verification-code", email),
			register: (params) => ipc.invoke("vetta:567api:register", params),
			topupWithKey: (key: string) => ipc.invoke("vetta:567api:topup-key", key),
			createPayOrder: (amount: number, method: "alipay" | "wxpay") =>
				ipc.invoke("vetta:567api:create-pay-order", amount, method),
			bindToken: (token) => ipc.invoke("vetta:567api:login-access-token", token),
			refreshQuota: (force?: boolean) => ipc.invoke("vetta:567api:refresh-quota", force),
			refreshGroups: () => ipc.invoke("vetta:567api:refresh-groups"),
			syncLatestModels: () => ipc.invoke("vetta:567api:sync-latest-models"),
			refreshGroupsInBackground: (options?: boolean | { force?: boolean; startup?: boolean }) =>
				ipc.invoke("vetta:567api:refresh-background", options),
			logout: () => ipc.invoke("vetta:567api:logout"),
			onStatusChanged: (handler: (status: Api567Status) => void) =>
				onIpcEvent(ipc, "vetta:567api:status-changed", handler),
		},
	};
}
