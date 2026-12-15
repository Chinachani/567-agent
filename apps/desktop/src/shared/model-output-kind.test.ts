import { describe, expect, it } from "vitest";
import { isImageOnlyGroup, modelOutputKind } from "./model-output-kind.js";

describe("model output classification", () => {
	it.each([
		"proxy/openai/gpt-image-1/fast",
		"vision/google/gemini-3-pro-image/hd",
		"vip:ChatGPT_Image_2@low",
		"relay/Nano Banana Pro [4K]",
		"proxy-nanobanana2-hd",
		"edge/banana_pro/v2",
		"google/gemini-3.1-flash-image-preview/2K",
		"转发【Gemini 3 Pro Image】高清",
		"proxy/flux.1-dev:turbo",
		"vendor/x/text-to-image/v1",
		"国内-文生图-快速",
		"图生图专用",
		"即梦绘图模型",
		"图像生成（高清）",
	])("keeps %s out of chat even with a text output", (id) => {
		expect(modelOutputKind(id, { output: ["image", "text"] })).toBe("image-only");
		expect(modelOutputKind(id, { output: ["text"] })).toBe("image-only");
	});

	it("uses both sides of an alias and the display name", () => {
		expect(modelOutputKind("gateway", { modelId: "v1/nano-banana-pro", output: ["text"] })).toBe("image-only");
		expect(modelOutputKind("gpt-image-2", { modelId: "gateway" })).toBe("image-only");
		expect(modelOutputKind("gateway", { name: "绘图专用", output: ["text"] })).toBe("image-only");
		expect(modelOutputKind("gateway", { tags: ["IMAGE-GENERATION-ONLY"], output: ["text"] })).toBe("image-only");
	});

	it.each([
		"gemini-3.8-flash-high",
		"gemini-vision-pro",
		"gemini-image-to-text",
		"gemini-image-input",
		"原生图像理解",
		"relay/gemini-2.5-image-ocr",
		"image-caption",
		"qwen-image-vision",
		"图片理解",
		"gpt-4o",
		"influx-chat",
	])("keeps %s available for text", (id) => {
		expect(modelOutputKind(id, { output: ["text"] })).toBe("other");
		expect(modelOutputKind(id)).not.toBe("image-only");
	});

	it("preserves genuine dual output and image-only metadata", () => {
		expect(modelOutputKind("mixed", { output: ["TEXT", "Image"] })).toBe("text-and-image");
		expect(modelOutputKind("opaque", { output: ["image"] })).toBe("image-only");
	});

	it.each([
		"画图",
		"绘图专用",
		"生图模型",
		"567api_image",
		"567api_image_model",
		"567api_image_only",
		"567 · 画图 (1.5x)",
		"Image Generation",
		"567api_gemini_image",
		"Nano Banana Pro",
	])("recognizes dedicated group %s", (name) => expect(isImageOnlyGroup(name)).toBe(true));

	it.each([
		"默认分组",
		"通用（支持绘图）",
		"聊天+生图",
		"画图和对话",
		"567api_image_chat",
		"image understanding",
		"influx",
		"Gemini",
	])("keeps ordinary group %s mixed", (name) => expect(isImageOnlyGroup(name)).toBe(false));
});
