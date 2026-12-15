import { type CustomScheme, protocol } from "electron";
import { FILE_SCHEMES, MEDIA_SCHEMES, PLUGIN_SCHEMES, THEME_SCHEMES } from "../shared/resource-protocols.js";
import { handleFileRequest } from "./file-protocol.js";
import { handleMediaRequest } from "./media-protocol.js";
import { handleHostModuleRequest, handlePluginRequest } from "./plugins/plugin-protocol.js";
import { handleThemeRequest } from "./themes/theme-protocol.js";

// Emit privileges and bind handlers from the same list so aliases share the same security boundary.
const resourceProtocols = [
	{ schemes: PLUGIN_SCHEMES, handler: handlePluginRequest },
	{ schemes: ["agent567-host", "vetta-host"], handler: handleHostModuleRequest },
	{ schemes: THEME_SCHEMES, handler: handleThemeRequest },
	{ schemes: MEDIA_SCHEMES, handler: handleMediaRequest, stream: true },
	{ schemes: FILE_SCHEMES, handler: handleFileRequest, stream: true },
];

// Electron requires one pre-ready declaration. Streaming is required for media playback,
// and CORS lets Web Audio read samples from the response.
export const RESOURCE_PROTOCOL_PRIVILEGES: CustomScheme[] = resourceProtocols.flatMap(({ schemes, stream }) =>
	schemes.map((scheme) => ({
		scheme,
		privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, ...(stream && { stream }) },
	})),
);

export function registerResourceProtocols(): void {
	for (const { schemes, handler } of resourceProtocols) {
		for (const scheme of schemes) {
			if (!protocol.isProtocolHandled(scheme)) protocol.handle(scheme, handler);
		}
	}
}
