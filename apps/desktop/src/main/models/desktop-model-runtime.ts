import {
	type CodingAgentAuthRuntime,
	type CodingAgentModelRuntime,
	createCodingAgentModelRuntime,
} from "@567agent/coding-agent/host-services";
import { nodeConfigurationValueResolver, nodeSyncTextFileSource } from "@567agent/runtime-node/host";
import { api567RouteOrigin } from "../../shared/service-routes.js";
import { getApi567RouteStore } from "../567api/service-route-store.js";
import { normalizeModelsConfig, parseModelsConfigDocument } from "./model-settings-service.js";

/** Desktop and its Electron RPC children share routing, never a live turn binding. */
export function createDesktopModelRuntime(
	auth: CodingAgentAuthRuntime,
	modelsJsonPath: string,
): CodingAgentModelRuntime {
	const routes = getApi567RouteStore();
	let loadedRoute = routes.selectedRoute;
	let lastValidConfig: string | undefined;
	const runtime = createCodingAgentModelRuntime(auth, {
		modelsJsonPath,
		configFileSource: {
			exists: (path) => {
				const exists = nodeSyncTextFileSource.exists(path);
				if (!exists) {
					lastValidConfig = undefined;
					loadedRoute = routes.selectedRoute;
				}
				return exists;
			},
			read: (path) => {
				const route = routes.route;
				let config: string;
				try {
					config = JSON.stringify(
						normalizeModelsConfig(
							parseModelsConfigDocument(nodeSyncTextFileSource.read(path)),
							api567RouteOrigin(route),
							routes.trustedOrigins,
							"runtime",
						),
					);
				} catch (error) {
					if (route === loadedRoute && lastValidConfig !== undefined) return lastValidConfig;
					throw error;
				}
				loadedRoute = route;
				lastValidConfig = config;
				return config;
			},
		},
		configurationValueResolver: nodeConfigurationValueResolver,
	});
	const refresh = () => runtime.refresh();
	const ensureRoute = () => {
		if (routes.selectedRoute !== loadedRoute) refresh();
	};
	return {
		refresh,
		find: (provider, id) => {
			ensureRoute();
			return runtime.find(provider, id);
		},
		getAll: () => {
			ensureRoute();
			return runtime.getAll();
		},
		getAvailable: () => {
			ensureRoute();
			return runtime.getAvailable();
		},
		getError: () => runtime.getError(),
		isRemote: (model) => runtime.isRemote(model),
		getRemoteProviders: () => runtime.getRemoteProviders(),
		getApiKey: (model) => runtime.getApiKey(model),
		getApiKeyForProvider: (provider) => runtime.getApiKeyForProvider(provider),
		isUsingOAuth: (model) => runtime.isUsingOAuth(model),
		registerProvider: (provider, config) => runtime.registerProvider(provider, config),
		setServerUrl: (url) => runtime.setServerUrl(url),
		setServerToken: (token) => runtime.setServerToken(token),
		setServerTokenGetter: (getter) => runtime.setServerTokenGetter(getter),
		loadRemoteModels: () => runtime.loadRemoteModels(),
	};
}
