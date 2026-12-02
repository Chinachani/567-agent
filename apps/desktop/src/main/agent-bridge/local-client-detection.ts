import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LocalAgentClientId } from "@567agent/agent-bridge";
import { getExternalAgentProfile } from "@567agent/agent-bridge";
import { findAgentExecutable } from "@567agent/agent-bridge/node";

export interface LocalClientInstallation {
	readonly kind: "cli" | "desktop" | "config";
	readonly path: string;
}

export interface LocalClientDetection {
	readonly executable?: string;
	readonly installation?: LocalClientInstallation;
}

function firstExisting(paths: readonly string[]): string | undefined {
	return paths.find((path) => existsSync(path));
}

function configCandidates(client: LocalAgentClientId, home: string): readonly string[] {
	if (client === "opencode") {
		const configured = process.env.OPENCODE_CONFIG_DIR;
		return [
			...(configured ? [configured] : []),
			join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "opencode.json"),
			join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "opencode.jsonc"),
			join(home, ".config", "opencode"),
		];
	}
	if (client === "antigravity") {
		return [join(home, ".gemini", "antigravity-cli", "settings.json"), join(home, ".gemini", "antigravity-cli")];
	}
	return [];
}

function desktopCandidates(client: LocalAgentClientId): readonly string[] {
	if (process.platform === "linux") {
		if (client === "opencode")
			return ["/opt/OpenCode/ai.opencode.desktop", "/usr/share/applications/opencode-desktop.desktop"];
		if (client === "antigravity")
			return ["/opt/Antigravity/antigravity", "/usr/share/applications/antigravity.desktop"];
	}
	return [];
}

export function detectLocalClient(client: LocalAgentClientId, configuredExecutable?: string): LocalClientDetection {
	if (configuredExecutable?.trim()) {
		return {
			executable: configuredExecutable.trim(),
			installation: { kind: "cli", path: configuredExecutable.trim() },
		};
	}
	const executable = findAgentExecutable(getExternalAgentProfile(client).defaultCommand);
	if (executable) return { executable, installation: { kind: "cli", path: executable } };
	const home = homedir();
	const config = firstExisting(configCandidates(client, home));
	if (config) return { installation: { kind: "config", path: config } };
	const desktop = firstExisting(desktopCandidates(client));
	if (desktop) return { installation: { kind: "desktop", path: desktop } };
	return {};
}
