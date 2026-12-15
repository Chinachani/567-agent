import type {
	CustomImageProviderInput,
	CustomImageProviderResult,
	CustomImageProviderSummary,
} from "../../shared/custom-image-providers.js";

export type {
	CustomImageProviderInput,
	CustomImageProviderResult,
	CustomImageProviderSummary,
} from "../../shared/custom-image-providers.js";

import type { MediaProviderDescriptor } from "@vetta-org/capability-sdk";

export interface AudioMetadata {
	/** 内嵌标签标题，无则渲染端回退文件名 */
	title?: string;
	artist?: string;
	/** 内嵌封面（ID3 APIC / FLAC picture）的 DataURL，无封面为 undefined */
	coverDataUrl?: string;
}

export interface DesktopMediaApi {
	customImageProviders: {
		list(): Promise<CustomImageProviderResult<CustomImageProviderSummary[]>>;
		save(input: CustomImageProviderInput): Promise<CustomImageProviderResult<CustomImageProviderSummary>>;
		remove(id: string): Promise<CustomImageProviderResult<null>>;
	};
	/** 列出当前已注册的媒体 Provider，供 Agent 设置页展示能力与选择。 */
	listProviders(): Promise<MediaProviderDescriptor[]>;
	/** 由用户明确触发的直接绘图，绕过主对话模型并返回可写入会话的图片数据。 */
	generateDirect(input: {
		prompt: string;
		cwd: string;
		sessionId: string;
		size?: string;
		sourceImagePath?: string;
	}): Promise<{
		ok: boolean;
		image?: { data: string; mimeType: string; id?: string; url?: string };
		prompt?: string;
		providerId?: string;
		modelId?: string;
		error?: string;
	}>;
	/** 解析本地音频文件的内嵌元数据（主进程 music-metadata），解析失败返回空对象 */
	getAudioMetadata(filePath: string): Promise<AudioMetadata>;
}
