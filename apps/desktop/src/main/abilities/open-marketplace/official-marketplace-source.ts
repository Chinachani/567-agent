/**
 * 567 Agent 官方能力市场坐标。
 *
 * 发行方可以用 `AGENT567_OPEN_MARKETPLACE_REPOSITORY` 把内置来源替换成自己的 fork；
 * 未配置时客户端始终注册官方源。内置来源属于发行方，用户不可删除、不可停用。
 */

/** 内置来源的固定 id：缓存目录、升级对账和默认 IPC 参数都以它为准。 */
export const DEFAULT_MARKETPLACE_SOURCE_ID = "567-official";
export const LEGACY_MARKETPLACE_SOURCE_ID = "vetta-official";
export const OFFICIAL_MARKETPLACE_REPOSITORY = "https://github.com/Chinachani/567-agent-marketplace";
export const OFFICIAL_MARKETPLACE_NAME = "567 Agent 官方能力市场";
export const OFFICIAL_MARKETPLACE_REF = "main";

/** Prompt-only source; never installed or enabled as executable plugin code. */
export const EXPERT_PRESET_MARKETPLACE_SOURCE_ID = "567-agent-presets";
export const EXPERT_PRESET_MARKETPLACE_REPOSITORY = "https://github.com/Chinachani/567-agent-presets";
export const EXPERT_PRESET_MARKETPLACE_NAME = "567 Agent 专家预设";
export const EXPERT_PRESET_MARKETPLACE_REF = "main";

export function isExpertPresetRepository(repository: string): boolean {
	return (
		repository
			.replace(/\/$/, "")
			.replace(/\.git$/i, "")
			.toLowerCase() === EXPERT_PRESET_MARKETPLACE_REPOSITORY.toLowerCase()
	);
}
