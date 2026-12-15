import { lstatSync, renameSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ActionRpcEndpoint } from "./types.js";

export const ACTION_RPC_ENDPOINT_FILE_ENV = "AGENT567_ACTION_RPC_ENDPOINT_FILE";
export const AGENT567_HOME_ENV = "AGENT567_HOME";
export const AGENT567_CONFIG_DIR_ENV = "AGENT567_CONFIG_DIR";

/**
 * 默认配置目录名（即品牌名）。这是整个仓库配置目录的唯一来源——
 * 既用于用户主目录根（~/<name>），也用于项目内目录（projectDir/<name>）。
 * 改品牌只改这一处；按环境隔离（如 dev）则用 AGENT567_CONFIG_DIR 覆盖。
 */
export const DEFAULT_CONFIG_DIR_NAME = ".567agent";

// Keep every lookup in this process on the same profile if a lock delays the move.
let deferredHome: string | undefined;

function resolveDefaultHome(newHome: string): string {
	if (lstatSync(newHome, { throwIfNoEntry: false })) return newHome;
	const oldHome = join(homedir(), ".vetta");
	if (!lstatSync(oldHome, { throwIfNoEntry: false })) return newHome;
	if (deferredHome === oldHome) return oldHome;
	try {
		renameSync(oldHome, newHome);
		return newHome;
	} catch (error) {
		// Another launcher may have won the race. Never merge live databases or delete either profile.
		if (lstatSync(newHome, { throwIfNoEntry: false })) return newHome;
		if (!lstatSync(oldHome, { throwIfNoEntry: false })) throw error;
		deferredHome = oldHome;
		console.warn(
			"[migration] 567 Agent will retry the profile move on next launch",
			(error as NodeJS.ErrnoException).code,
		);
		return oldHome;
	}
}

function expandTilde(p: string): string {
	if (p === "~") return homedir();
	if (p.startsWith("~/")) return join(homedir(), p.slice(2));
	return p;
}

/**
 * 配置目录名。AGENT567_CONFIG_DIR 覆盖，否则用默认品牌名。
 * 用户主目录根与项目内目录都从它派生，保证两者始终一致。
 */
export function getAgent567ConfigDirName(): string {
	return process.env[AGENT567_CONFIG_DIR_ENV] || DEFAULT_CONFIG_DIR_NAME;
}

/**
 * 用户主目录下的数据根。AGENT567_HOME（绝对路径，支持 ~ 展开）作为逃生口优先，
 * 否则为 ~/<configDirName>。
 */
export function getAgent567HomePath(): string {
	const explicit = process.env[AGENT567_HOME_ENV];
	if (explicit) return expandTilde(explicit);
	const configDirName = getAgent567ConfigDirName();
	const newHome = join(homedir(), configDirName);
	return configDirName === DEFAULT_CONFIG_DIR_NAME ? resolveDefaultHome(newHome) : newHome;
}

export function getActionRpcEndpointFilePath(): string {
	const envPath = process.env[ACTION_RPC_ENDPOINT_FILE_ENV];
	if (envPath) return envPath;
	return join(getAgent567HomePath(), "action-server.json");
}

function parseActionRpcEndpoint(value: unknown, endpointFilePath: string): ActionRpcEndpoint {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`Invalid action server endpoint file: ${endpointFilePath}`);
	}
	const input = value as Record<string, unknown>;
	if (
		input.transport !== "http" ||
		typeof input.url !== "string" ||
		input.url.length === 0 ||
		typeof input.token !== "string" ||
		input.token.length === 0
	) {
		throw new Error(`Invalid action server endpoint file: ${endpointFilePath}`);
	}
	return { transport: "http", url: input.url, token: input.token };
}

/** Read and validate the endpoint advertised by the running Desktop host. */
export async function readActionRpcEndpoint(): Promise<ActionRpcEndpoint> {
	const endpointFilePath = getActionRpcEndpointFilePath();
	const raw = await readFile(endpointFilePath, "utf8");
	return parseActionRpcEndpoint(JSON.parse(raw) as unknown, endpointFilePath);
}
