import { getModelContextReference } from "./model-context-reference.js";

interface ModelOutputMetadata {
	readonly modelId?: string;
	readonly name?: string;
	readonly displayName?: string;
	readonly output?: readonly string[];
	readonly tags?: readonly string[];
}

export type ModelOutputKind = "image-only" | "text-and-image" | "other" | "unknown";

const IMAGE_FAMILY =
	/(?:^|-)(?:chatgpt-?image|gpt-?image|dall-?e|flux|sdxl|stable-?diffusion|imagen|ideogram|recraft|midjourney|seedream|nano-?banana(?:-?pro)?|banana-?pro|qwen-?image|agnes|image-?gen(?:eration)?|text-?to-?image|image-?to-?image)(?:-|\d|$)/;
const GEMINI_IMAGE = /(?:^|-)gemini(?=-|\d).*?-image(?:-|\d|$)/;
const NON_IMAGE_OUTPUT =
	/(?:^|-)(?:ocr|vision|embedding|video|caption(?:ing)?|image-to-text|image-understanding|image-input)(?:-|$)/;
const DRAWING_NAME =
	/画图|绘图|绘画|(?<!原)生图|作图|图像生成|图片生成|生成图片|生成图像|图像编辑|图片编辑|纳米香蕉|香蕉\s*pro/;

function isDrawingName(value: string): boolean {
	const normalized = value.normalize("NFKC").toLowerCase();
	// Preserve model names inside proxy paths (including /model/quality) and vendor decorations.
	for (const segment of normalized.split("/")) {
		const key = segment.replace(/[^a-z0-9]+/g, "-");
		if (NON_IMAGE_OUTPUT.test(key) || /图片理解|图像理解|图像识别|图片识别|图生文/.test(segment)) continue;
		if (IMAGE_FAMILY.test(key) || GEMINI_IMAGE.test(key) || DRAWING_NAME.test(segment)) return true;
	}
	return false;
}

/** Only dedicated group names qualify. A mixed group's description can mention image support. */
export function isImageOnlyGroup(name: string): boolean {
	const group = name
		.normalize("NFKC")
		.toLowerCase()
		.trim()
		.replace(/^567(?:api[_-]| *· *)/, "")
		.replace(/\s*\(\d+(?:\.\d+)?x\)$/, "")
		.replace(/[\s_.-]+/g, "");
	return (
		/^(?:ai|gemini|专用|专属|纯|仅限|仅)?(?:画图|绘图|绘画|生图|文生图|图生图|作图|图像生成|图片生成|图像|图片)(?:专用|专属|模型|通道|分组|组|专区|专线)*\d*$/.test(
			group,
		) ||
		/^(?:images?|imagegen(?:eration)?|draw(?:ing)?|paint(?:ing)?|texttoimage|dalle|flux|nanobanana(?:pro)?|bananapro|gptimage|geminiimage)(?:only|models?|group|专用|专属|分组|组)*\d*$/.test(
			group,
		)
	);
}

function outputKind(output: readonly string[]): ModelOutputKind {
	if (!output.includes("image")) return "other";
	return output.includes("text") ? "text-and-image" : "image-only";
}

export function modelOutputKind(id: string, metadata?: ModelOutputMetadata): ModelOutputKind {
	// A generation API can advertise text for captions. Check both the gateway and upstream
	// identities before consulting modalities, even when the proxy claims text-only output.
	for (const value of [id, metadata?.modelId, metadata?.name, metadata?.displayName]) {
		if (typeof value === "string" && isDrawingName(value)) return "image-only";
	}
	if (
		Array.isArray(metadata?.tags) &&
		metadata.tags.some((tag) => /^image[-_ ](?:generation(?:[-_ ]only)?|gen)$/i.test(tag))
	) {
		return "image-only";
	}
	const explicit = metadata?.output;
	if (Array.isArray(explicit) && explicit.length)
		return outputKind(explicit.map((value) => String(value).toLowerCase()));
	const upstream = typeof metadata?.modelId === "string" && metadata.modelId ? metadata.modelId : id;
	const key = (upstream.split("/").at(-1) ?? upstream).toLowerCase();
	if (NON_IMAGE_OUTPUT.test(key.replace(/[^a-z0-9]+/g, "-"))) return "other";
	const catalog = (getModelContextReference(upstream) ?? getModelContextReference(key))?.capabilities?.output;
	return catalog?.length ? outputKind(catalog) : "unknown";
}
