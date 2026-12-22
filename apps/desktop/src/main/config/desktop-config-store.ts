import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAgent567HomePath } from "@567agent/action-rpc";
import { type AgentApprovalMode, isAgentApprovalMode, type LocalAgentClientId } from "@567agent/agent-bridge";
import type { SshHost } from "@567agent/ssh-transport";
import { atomicWriteJSON } from "@567agent/toolkit/atomic-write";
import { type AppIconId, normalizeAppIconId } from "../../shared/app-icon.js";
import { type GitHubUpdateSource, normalizeGitHubUpdateProxyUrl } from "../../shared/github-download-source.js";
import { isLanguagePreference, type LanguagePreference } from "../../shared/i18n/config.js";
import { normalizeShortcutsConfig, type ShortcutsConfig } from "../../shared/shortcuts.js";
import { normalizeUiZoomFactor } from "../../shared/ui-zoom.js";
import { normalizeUpdaterPreferences, type UpdaterPreferences } from "../../shared/updater-preferences.js";
import { isAgentMode } from "../agent-modes/index.js";
import { sshHostStore } from "../ssh/ssh-host-store.js";
import { migrateLegacyWorkspace } from "./legacy-workspace-migration.js";
import { projectStatePath } from "./project-state-paths.js";

export interface ProjectEntry {
	path: string;
	name?: string;
}

/** 实验性功能开关分组（设置页「Agent配置 → 扩展功能」）。新增实验项只加一个键。 */
export interface ExperimentalConfig {
	/** 567 Agent CLI 提示词：开启后仅注入桌面端对话会话。缺省开。 */
	vettaCli?: boolean;
	/** 输入预测：每轮正常回答后预测用户下一个可能输入的 prompt。缺省关。 */
	promptPrediction?: boolean;
	/** 适配通用 Agent Skill。缺省开。 */
	agentSkills?: boolean;
}

/** Agent 图片生成 Provider 偏好；未设置时沿用内置 Provider 优先策略。 */
export interface ImageGenerationConfig {
	textToImageProviderId?: string;
	textToImageModelId?: string;
	imageToImageProviderId?: string;
	imageToImageModelId?: string;
}

export interface DesktopConfig {
	appIconId?: AppIconId;
	projects: ProjectEntry[];
	archivedProjects: ProjectEntry[];
	workspacePath: string;
	defaultExecutionMode: "sandbox" | "full-access";
	/** GitHub Releases update source. Mirror selection takes effect after restart. */
	updateSource?: GitHubUpdateSource;
	/** HTTPS URL prefix for custom GitHub Release acceleration. */
	updateProxyUrl?: string;
	updatePreferences?: UpdaterPreferences;
	lastRunVersion?: string;
	previousRunVersion?: string;
	debugMode?: boolean;
	agent567AppPath?: string;
	agent567CliAppPath?: string;
	/** @deprecated Read only for migrating existing desktop-config.json files. */
	vettaAppPath?: string;
	/** @deprecated Read only for migrating existing desktop-config.json files. */
	vettaCliAppPath?: string;
	notificationsEnabled?: boolean;
	language?: LanguagePreference;
	/** 主窗口界面缩放比例（设置 → 外观 → 界面大小）。缺省 1。 */
	uiZoomFactor?: number;
	/** 新建会话的默认工作模式（合法值来自 main/agent-modes 模式注册表，ADR-0071）。会话创建时固化进会话，改这里只影响之后新建的会话。 */
	defaultAgentMode?: string;
	experimental?: ExperimentalConfig;
	imageGeneration?: ImageGenerationConfig;
	/** User-selected local executable paths for external Agent clients. */
	externalAgentCliPaths?: Partial<Record<LocalAgentClientId, string>>;
	/** Allow 567 Agent to send prompts to external Agent sessions. Defaults off. */
	agentBridgeSendEnabled?: boolean;
	/** How ACP and other external clients may request operations. Defaults to project review. */
	agentBridgeApprovalMode?: AgentApprovalMode;
	/** @deprecated Use agentBridgeApprovalMode. Kept for migration of older config files. */
	agentBridgeApprovalEnabled?: boolean;
	knowledgeBase?: KnowledgeBaseConfig;
	shortcuts?: ShortcutsConfig;
	quickPanel?: QuickPanelConfig;
	appshot?: AppshotConfig;
	/** 本机 Agent 屏幕观察与输入控制。两个权限独立且默认关闭。 */
	screenControl?: ScreenControlConfig;
	/** Windows/Linux: hide the main window to the tray when the user closes it. Defaults on. */
	hideToTrayOnClose?: boolean;
	remoteControl?: {
		relayBaseUrl?: string;
		pairingId?: string;
		inputEnabled?: boolean;
		autoShareScreen?: boolean;
	};
	sshHosts?: SshHost[];
}

export type DesktopConfigUpdater = (
	mutate: (config: DesktopConfig) => DesktopConfig | Promise<DesktopConfig>,
) => Promise<DesktopConfig>;

export type AppshotGesture = "both-shift" | "both-mod" | "both-alt";

export interface AppshotConfig {
	enabled?: boolean;
	gesture?: AppshotGesture;
}

export interface ScreenControlConfig {
	observeEnabled?: boolean;
	inputEnabled?: boolean;
}

export type QuickPanelTrigger = "none" | "mod" | "alt" | "shift";

export interface QuickPanelConfig {
	trigger?: QuickPanelTrigger;
	postSendBehavior?: "foreground" | "background";
}

export interface KnowledgeBaseConfig {
	enabled?: boolean;
	pollIntervalMinutes?: number;
	processingModelKey?: string;
	processingModelReasoningLevel?: string;
	agentConcurrency?: number;
	ocrConcurrency?: number;
}

export const DEFAULT_CONVERSATION_CWD = join(getAgent567HomePath(), "conversation");
export const DEFAULT_CONVERSATION_SESSION_DIR = projectStatePath(DEFAULT_CONVERSATION_CWD, "sessions");
export const DEFAULT_IM_CONVERSATION_CWD = join(getAgent567HomePath(), "im-gateway", "conversation");
export const DEFAULT_IM_CONVERSATION_SESSION_DIR = projectStatePath(DEFAULT_IM_CONVERSATION_CWD, "sessions");
export const KB_PROCESSING_CWD = join(getAgent567HomePath(), "knowledges", "processing_records");
export const KB_PROCESSING_SESSION_DIR = projectStatePath(KB_PROCESSING_CWD, "sessions");

const CONFIG_PATH = join(getAgent567HomePath(), "desktop-config.json");
const CONFIG_BACKUP_PATH = `${CONFIG_PATH}.bak`;
const DEFAULT_CONFIG: DesktopConfig = {
	projects: [],
	archivedProjects: [],
	workspacePath: join(getAgent567HomePath(), "workspace"),
	defaultExecutionMode: "full-access",
	updateSource: "github",
	defaultAgentMode: "work",
	debugMode: false,
	notificationsEnabled: true,
	experimental: { vettaCli: true, agentSkills: true },
	agentBridgeSendEnabled: false,
	agentBridgeApprovalMode: "review",
	agentBridgeApprovalEnabled: false,
	imageGeneration: {},
	shortcuts: { bindings: {} },
	quickPanel: { trigger: "none", postSendBehavior: "foreground" },
	appshot: { enabled: false, gesture: "both-shift" },
	screenControl: { observeEnabled: false, inputEnabled: false },
	hideToTrayOnClose: true,
};

function migrateProjectEntries(entries: unknown): ProjectEntry[] {
	if (!Array.isArray(entries) || entries.length === 0) return [];
	if (typeof entries[0] === "string") {
		return (entries as string[]).map((path) => ({ path }));
	}
	return entries as ProjectEntry[];
}

export function normalizeExecutionMode(value: unknown): "sandbox" | "full-access" {
	return value === "sandbox" ? "sandbox" : "full-access";
}

export function normalizeAgentMode(value: unknown): string {
	// 合法模式由 main/agent-modes 的 modes/*.md 注册表定义（ADR-0071）；无效值回落 work。
	return isAgentMode(value) ? value : "work";
}

const KB_POLL_INTERVALS = [3, 5, 10, 30];

export function normalizeKnowledgeBase(value: unknown): KnowledgeBaseConfig {
	if (typeof value !== "object" || value === null) {
		return { enabled: false, pollIntervalMinutes: 5 };
	}
	const input = value as Record<string, unknown>;
	const interval = typeof input.pollIntervalMinutes === "number" ? input.pollIntervalMinutes : 5;
	const clampInt = (candidate: unknown, fallback: number, min: number): number =>
		typeof candidate === "number" && Number.isFinite(candidate) && candidate >= min
			? Math.floor(candidate)
			: fallback;
	return {
		enabled: input.enabled === true,
		pollIntervalMinutes: interval === 0 || KB_POLL_INTERVALS.includes(interval) ? interval : 5,
		processingModelKey: typeof input.processingModelKey === "string" ? input.processingModelKey : undefined,
		processingModelReasoningLevel:
			typeof input.processingModelReasoningLevel === "string" ? input.processingModelReasoningLevel : undefined,
		agentConcurrency: clampInt(input.agentConcurrency, 3, 1),
		ocrConcurrency: clampInt(input.ocrConcurrency, 1, 1),
	};
}

export function normalizeQuickPanel(value: unknown): QuickPanelConfig {
	if (typeof value !== "object" || value === null) {
		return { trigger: "none", postSendBehavior: "foreground" };
	}
	const input = value as Record<string, unknown>;
	const trigger: QuickPanelTrigger =
		input.trigger === "mod" || input.trigger === "alt" || input.trigger === "shift" ? input.trigger : "none";
	return {
		trigger,
		postSendBehavior: input.postSendBehavior === "background" ? "background" : "foreground",
	};
}

export function normalizeShortcuts(value: unknown): ShortcutsConfig {
	return normalizeShortcutsConfig(value);
}

export function normalizeAppshot(value: unknown): AppshotConfig {
	if (typeof value !== "object" || value === null) return { enabled: false, gesture: "both-shift" };
	const input = value as Record<string, unknown>;
	const gesture: AppshotGesture =
		input.gesture === "both-shift" || input.gesture === "both-mod" || input.gesture === "both-alt"
			? input.gesture
			: "both-shift";
	return {
		enabled: input.enabled === true,
		gesture,
	};
}

export function normalizeScreenControl(value: unknown): ScreenControlConfig {
	if (typeof value !== "object" || value === null) return { observeEnabled: false, inputEnabled: false };
	const input = value as Record<string, unknown>;
	const observeEnabled = input.observeEnabled === true;
	return {
		observeEnabled,
		inputEnabled: observeEnabled && input.inputEnabled === true,
	};
}

export function mergeAppshotConfig(current: AppshotConfig | undefined, patch: AppshotConfig): AppshotConfig {
	return normalizeAppshot({ ...current, ...patch });
}

export function normalizeExperimental(value: unknown): ExperimentalConfig {
	if (typeof value !== "object" || value === null) {
		return {
			vettaCli: true,
			promptPrediction: false,
			agentSkills: true,
		};
	}
	const input = value as Record<string, unknown>;
	return {
		vettaCli: typeof input.vettaCli === "boolean" ? input.vettaCli : true,
		promptPrediction: typeof input.promptPrediction === "boolean" ? input.promptPrediction : false,
		agentSkills: typeof input.agentSkills === "boolean" ? input.agentSkills : true,
	};
}

export function normalizeImageGeneration(value: unknown): ImageGenerationConfig {
	if (typeof value !== "object" || value === null) return {};
	const input = value as Record<string, unknown>;
	return {
		textToImageProviderId:
			typeof input.textToImageProviderId === "string" && input.textToImageProviderId.trim().length > 0
				? input.textToImageProviderId
				: undefined,
		textToImageModelId:
			typeof input.textToImageModelId === "string" && input.textToImageModelId.trim().length > 0
				? input.textToImageModelId
				: undefined,
		imageToImageProviderId:
			typeof input.imageToImageProviderId === "string" && input.imageToImageProviderId.trim().length > 0
				? input.imageToImageProviderId
				: undefined,
		imageToImageModelId:
			typeof input.imageToImageModelId === "string" && input.imageToImageModelId.trim().length > 0
				? input.imageToImageModelId
				: undefined,
	};
}

const EXTERNAL_AGENT_CLIENTS: readonly LocalAgentClientId[] = [
	"dsh",
	"pi",
	"codex",
	"claude",
	"opencode",
	"antigravity",
];

export function normalizeExternalAgentCliPaths(value: unknown): DesktopConfig["externalAgentCliPaths"] {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	const input = value as Record<string, unknown>;
	const paths: Partial<Record<LocalAgentClientId, string>> = {};
	for (const client of EXTERNAL_AGENT_CLIENTS) {
		const path = input[client];
		if (typeof path === "string" && path.trim()) paths[client] = path.trim();
	}
	return Object.keys(paths).length > 0 ? paths : undefined;
}

export async function readDesktopConfig(): Promise<DesktopConfig> {
	try {
		return parseStoredDesktopConfig(await readFile(CONFIG_PATH, "utf8"));
	} catch {
		try {
			return restoreDesktopConfig(await readFile(CONFIG_BACKUP_PATH, "utf8"));
		} catch {
			return { ...DEFAULT_CONFIG, sshHosts: sshHostStore.readSync() };
		}
	}
}

/**
 * Parse and rewrite the stored configuration through the current normalizer.
 * Invalid files are left untouched so startup maintenance cannot replace user data with defaults.
 */
export async function normalizeDesktopConfigStorage(): Promise<DesktopConfig> {
	try {
		const raw = await readFile(CONFIG_PATH, "utf8");
		const config = parseStoredDesktopConfig(raw);
		await writeDesktopConfig(config);
		return config;
	} catch {
		return readDesktopConfig();
	}
}

export function readConfigSync(): DesktopConfig {
	try {
		return parseStoredDesktopConfig(readFileSync(CONFIG_PATH, "utf8"));
	} catch {
		try {
			return restoreDesktopConfig(readFileSync(CONFIG_BACKUP_PATH, "utf8"));
		} catch {
			return { ...DEFAULT_CONFIG, sshHosts: sshHostStore.readSync() };
		}
	}
}

function restoreDesktopConfig(raw: string): DesktopConfig {
	// A backup can predate a revocation. Recover the workspace without reviving screen access.
	return { ...parseStoredDesktopConfig(raw), screenControl: normalizeScreenControl(undefined) };
}

/** Read the current grant without loading projects, SSH hosts or historical permissions. */
export function readScreenControlConfigSync(): ScreenControlConfig {
	try {
		const config = normalizeScreenControl(JSON.parse(readFileSync(CONFIG_PATH, "utf8"))?.screenControl);
		if (process.platform !== "linux" && process.platform !== "win32") config.inputEnabled = false;
		return config;
	} catch {
		return normalizeScreenControl(undefined);
	}
}

function parseStoredDesktopConfig(raw: string): DesktopConfig {
	const parsed: unknown = JSON.parse(raw);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("Stored desktop config must be an object");
	}
	return parseDesktopConfig(parsed as Record<string, unknown>);
}

function backupValidDesktopConfig(): void {
	try {
		const raw = readFileSync(CONFIG_PATH, "utf8");
		parseStoredDesktopConfig(raw);
		atomicWriteJSON(CONFIG_BACKUP_PATH, JSON.parse(raw) as Record<string, unknown>);
	} catch {
		// Keep the previous backup when the current file is missing or malformed.
	}
}

function parseDesktopConfig(parsed: Record<string, unknown>): DesktopConfig {
	const migratedWorkspace = migrateLegacyWorkspace(parsed);
	const agentBridgeApprovalMode = normalizeAgentBridgeApprovalMode(parsed);
	return {
		projects: migrateProjectEntries(migratedWorkspace.projects),
		archivedProjects: migrateProjectEntries(migratedWorkspace.archivedProjects),
		workspacePath:
			typeof migratedWorkspace.workspacePath === "string"
				? expandTildePath(migratedWorkspace.workspacePath)
				: DEFAULT_CONFIG.workspacePath,
		defaultExecutionMode: normalizeExecutionMode(parsed.defaultExecutionMode),
		updateSource:
			parsed.updateSource === "gh-proxy"
				? "gh-proxy"
				: parsed.updateSource === "auto"
					? "auto"
					: parsed.updateSource === "custom" && normalizeGitHubUpdateProxyUrl(parsed.updateProxyUrl)
						? "custom"
						: "github",
		updateProxyUrl: normalizeGitHubUpdateProxyUrl(parsed.updateProxyUrl) ?? undefined,
		updatePreferences: normalizeUpdaterPreferences(parsed.updatePreferences),
		lastRunVersion: typeof parsed.lastRunVersion === "string" ? parsed.lastRunVersion : undefined,
		previousRunVersion: typeof parsed.previousRunVersion === "string" ? parsed.previousRunVersion : undefined,
		// 兼容 0.x 的旧字段名 agentMode（当时语义是全局工作模式），老用户配置不丢。
		defaultAgentMode: normalizeAgentMode(parsed.defaultAgentMode ?? parsed.agentMode),
		debugMode: typeof parsed.debugMode === "boolean" ? parsed.debugMode : false,
		agent567AppPath:
			typeof parsed.agent567AppPath === "string"
				? parsed.agent567AppPath
				: typeof parsed.vettaAppPath === "string"
					? parsed.vettaAppPath
					: undefined,
		agent567CliAppPath:
			typeof parsed.agent567CliAppPath === "string"
				? parsed.agent567CliAppPath
				: typeof parsed.vettaCliAppPath === "string"
					? parsed.vettaCliAppPath
					: undefined,
		notificationsEnabled: typeof parsed.notificationsEnabled === "boolean" ? parsed.notificationsEnabled : true,
		language: isLanguagePreference(parsed.language) ? parsed.language : undefined,
		appIconId: normalizeAppIconId(parsed.appIconId),
		uiZoomFactor: typeof parsed.uiZoomFactor === "number" ? normalizeUiZoomFactor(parsed.uiZoomFactor) : undefined,
		experimental: normalizeExperimental(parsed.experimental),
		imageGeneration: normalizeImageGeneration(parsed.imageGeneration),
		externalAgentCliPaths: normalizeExternalAgentCliPaths(parsed.externalAgentCliPaths),
		agentBridgeSendEnabled: parsed.agentBridgeSendEnabled === true,
		agentBridgeApprovalMode,
		// Keep the old boolean coherent for callers that still read it. New code should use the mode.
		agentBridgeApprovalEnabled: agentBridgeApprovalMode === "ask",
		knowledgeBase: normalizeKnowledgeBase(parsed.knowledgeBase),
		shortcuts: normalizeShortcuts(parsed.shortcuts),
		quickPanel: normalizeQuickPanel(parsed.quickPanel),
		appshot: normalizeAppshot(parsed.appshot),
		screenControl: normalizeScreenControl(parsed.screenControl),
		hideToTrayOnClose:
			typeof parsed.hideToTrayOnClose === "boolean" ? parsed.hideToTrayOnClose : DEFAULT_CONFIG.hideToTrayOnClose,
		remoteControl: normalizeRemoteControl(parsed.remoteControl),
		sshHosts: sshHostStore.readSync(parsed.sshHosts),
	};
}

export function normalizeAgentBridgeApprovalMode(value: unknown): AgentApprovalMode {
	if (isAgentApprovalMode(value)) return value;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return "review";
	const input = value as Record<string, unknown>;
	if (isAgentApprovalMode(input.agentBridgeApprovalMode)) return input.agentBridgeApprovalMode;
	if (Object.hasOwn(input, "agentBridgeApprovalEnabled")) {
		return input.agentBridgeApprovalEnabled === true ? "ask" : "deny";
	}
	return "review";
}

function normalizeAgentBridgeApprovalConfig(next: DesktopConfig, previous?: DesktopConfig): DesktopConfig {
	const legacyChanged =
		previous !== undefined &&
		next.agentBridgeApprovalMode === previous.agentBridgeApprovalMode &&
		next.agentBridgeApprovalEnabled !== previous.agentBridgeApprovalEnabled;
	const mode = legacyChanged
		? next.agentBridgeApprovalEnabled === true
			? "ask"
			: "deny"
		: normalizeAgentBridgeApprovalMode(next);
	return {
		...next,
		agentBridgeApprovalMode: mode,
		agentBridgeApprovalEnabled: mode === "ask",
	};
}

function normalizeRemoteControl(value: unknown): DesktopConfig["remoteControl"] {
	if (typeof value !== "object" || value === null) return undefined;
	const input = value as Record<string, unknown>;
	return {
		relayBaseUrl: typeof input.relayBaseUrl === "string" ? input.relayBaseUrl : undefined,
		pairingId: typeof input.pairingId === "string" ? input.pairingId : undefined,
		inputEnabled: input.inputEnabled === true,
		autoShareScreen: input.autoShareScreen === true,
	};
}

type ConfigChangedHandler = (previous: DesktopConfig, next: DesktopConfig) => void;
const configChangedHandlers = new Set<ConfigChangedHandler>();
export function onDesktopConfigChanged(handler: ConfigChangedHandler): () => void {
	configChangedHandlers.add(handler);
	return () => {
		configChangedHandlers.delete(handler);
	};
}
function emitConfigChanged(previous: DesktopConfig, next: DesktopConfig): void {
	for (const handler of configChangedHandlers) {
		try {
			handler(previous, next);
		} catch (error) {
			// Keep the config store usable by the Node-only agent-rpc entry. Loading the
			// desktop logger here would pull Electron into that packaged subprocess.
			console.warn("config change observer failed", error);
		}
	}
}

export async function writeDesktopConfig(config: DesktopConfig): Promise<void> {
	await withDesktopConfigMutation(async () => {
		const previous = await readDesktopConfig();
		backupValidDesktopConfig();
		atomicWriteJSON(CONFIG_PATH, { ...config, sshHosts: undefined });
		emitConfigChanged(previous, config);
	});
}

/** Serialize in-process config read-modify-write operations so concurrent callers retain each other's fields. */
export async function updateDesktopConfig(mutate: Parameters<DesktopConfigUpdater>[0]): Promise<DesktopConfig> {
	return withDesktopConfigMutation(async () => {
		const previous = await readDesktopConfig();
		const next = normalizeAgentBridgeApprovalConfig(await mutate(previous), previous);
		backupValidDesktopConfig();
		atomicWriteJSON(CONFIG_PATH, { ...next, sshHosts: undefined });
		emitConfigChanged(previous, next);
		return next;
	});
}

export async function writeSshHosts(hosts: readonly SshHost[]): Promise<void> {
	await sshHostStore.write(hosts);
}

let desktopConfigMutationTail: Promise<void> = Promise.resolve();

async function withDesktopConfigMutation<T>(operation: () => Promise<T>): Promise<T> {
	const previous = desktopConfigMutationTail;
	let release!: () => void;
	desktopConfigMutationTail = new Promise<void>((resolve) => {
		release = resolve;
	});
	await previous;
	try {
		return await operation();
	} finally {
		release();
	}
}

export async function persistAgent567CliPaths(paths: {
	agent567AppPath: string;
	agent567CliAppPath: string;
}): Promise<void> {
	await updateDesktopConfig((config) => {
		if (config.agent567AppPath === paths.agent567AppPath && config.agent567CliAppPath === paths.agent567CliAppPath)
			return config;
		return { ...config, ...paths };
	});
}

export async function persistExternalAgentCliPath(client: LocalAgentClientId, path: string | undefined): Promise<void> {
	await updateDesktopConfig((config) => {
		const current = { ...(config.externalAgentCliPaths ?? {}) };
		if (path?.trim()) current[client] = path.trim();
		else delete current[client];
		return { ...config, externalAgentCliPaths: Object.keys(current).length > 0 ? current : undefined };
	});
}

/** @deprecated Use persistAgent567CliPaths. */
export const persistVettaCliPaths = persistAgent567CliPaths;

export function expandTildePath(path: string): string {
	if (path.startsWith("~/") || path === "~") {
		return join(homedir(), path.slice(1));
	}
	return path;
}
