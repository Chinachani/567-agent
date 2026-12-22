import type { PluginOfficialApi } from "@vetta-org/plugin-sdk";

export function createOfficialAgentBridgeApi(assertOfficial: () => void): PluginOfficialApi["agentBridge"] {
	const bridge = window.agent567.agentBridge;
	return {
		sources: async () => {
			assertOfficial();
			return bridge.sources();
		},
		catalog: async (scope, cursor) => {
			assertOfficial();
			return bridge.catalog(scope, cursor);
		},
		create: async (scope) => {
			assertOfficial();
			return bridge.create(scope);
		},
		assertSendReady: async (scope, selectionId) => {
			assertOfficial();
			await bridge.assertSendReady(scope, selectionId);
		},
		send: async (input) => {
			assertOfficial();
			return bridge.send(input);
		},
		status: async (scope, selectionId, requestId) => {
			assertOfficial();
			return bridge.status(scope, selectionId, requestId);
		},
		history: async (scope, selectionId) => {
			assertOfficial();
			return bridge.history(scope, selectionId);
		},
	};
}
