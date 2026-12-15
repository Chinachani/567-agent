import { tmpdir } from "node:os";
import { join } from "node:path";
import { LINUX_PACKAGE_METADATA, LINUX_RELEASE_TARGETS } from "./linux-packaging-contract.mjs";

export const buildStageDir = join(tmpdir(), "567-agent-desktop-build");

/**
 * Desktop production staging layout.
 *
 * The pack step copies build output to these top-level directories inside the
 * Electron app archive. Runtime code in packaged mode must resolve resources
 * relative to this layout, not the development dist/ directory.
 */
export const DESKTOP_BUILD_OUTPUTS = Object.freeze([
	{ source: "dist/main", target: "main" },
	{ source: "dist/preload", target: "preload" },
	{ source: "dist/renderer", target: "renderer" },
	{ source: "dist/ocr-preload", target: "ocr-preload" },
	{ source: "dist/ocr-runner", target: "ocr-runner" },
]);

export const PLUGIN_FILE_ASSOCIATION = Object.freeze({
	ext: "567plugin",
	name: "567 Agent Plugin Package",
	description: "Installable 567 Agent plugin package",
	mimeType: "application/vnd.567agent.plugin+zip",
	role: "Editor",
});

export const LEGACY_PLUGIN_FILE_ASSOCIATION = Object.freeze({
	...PLUGIN_FILE_ASSOCIATION,
	ext: "vettapkg",
	mimeType: "application/vnd.vetta.plugin+zip",
});

export const DESIGN_SHARE_FILE_ASSOCIATION = Object.freeze({
	ext: "567design",
	name: "567 Agent Design Share Package",
	description: "567 Agent 设计分享包",
	mimeType: "application/vnd.567agent.design+zip",
	role: "Editor",
});

export const DESKTOP_REQUIRED_SOURCE_FILES = Object.freeze([
	"src/main/bootstrap.ts",
	"src/main/main.ts",
	"src/preload/index.ts",
	"src/preload/remote-desktop.ts",
	"src/renderer/index.html",
	"src/renderer/remote-desktop-host.html",
]);

export function desktopInstallerOptions(families) {
	return {
		// Linux uses productName for the /opt directory and desktop.entry.Name for display.
		productName: families.size === 1 && families.has("linux") ? "567-agent" : "567 Agent",
		executableName: "567-Agent",
		protocols: {
			name: "567 Agent",
			schemes: ["agent567", "api567", "vetta"],
		},
		fileAssociations: [
			PLUGIN_FILE_ASSOCIATION,
			LEGACY_PLUGIN_FILE_ASSOCIATION,
			DESIGN_SHARE_FILE_ASSOCIATION,
		],
		win: {
			target: ["dir"],
			artifactName: "567-Agent-${version}-win-${arch}.${ext}",
			icon: "build/icon.ico",
		},
		msi: {
			perMachine: true,
			shortcutName: "567 Agent",
		},
		linux: {
			target: LINUX_RELEASE_TARGETS,
			executableName: "567-agent",
			syncDesktopName: true,
			artifactName: "567-agent-${version}.${ext}",
			desktop: {
				entry: {
					Name: "567 Agent",
					Icon: "567-agent",
					StartupWMClass: "567-agent",
				},
			},
			category: "Utility;Development",
			description: "567 Agent is an all-in-one AI coding and desktop assistant deeply integrated with 567 API.",
			icon: "build/icons",
			maintainer: LINUX_PACKAGE_METADATA.maintainer,
			synopsis: "567 Agent - AI Desktop & Coding Assistant",
			vendor: LINUX_PACKAGE_METADATA.vendor,
			executableArgs: ["--ozone-platform=x11"],
		},
	};
}
