import { isAbsolute } from "node:path";
import type { PromptRequest } from "@567agent/runtime-core";
import { isSshProjectUri, parseProjectLocation } from "@567agent/ssh-transport";
import { z } from "zod";

export const promptResourceRefSchema = z
	.object({
		kind: z.enum(["skill"]),
		name: z.string().trim().min(1),
	})
	.passthrough();

const attachmentPath = z
	.string()
	.trim()
	.min(1)
	.refine((path) => isAbsolute(path) || isSshProjectUri(path), "Attachment path must be absolute");

const selectedAttachmentSchema = z
	.object({
		kind: z.enum(["file", "directory", "image"]),
		path: attachmentPath,
	})
	.passthrough();

export const promptAttachmentRefSchema = selectedAttachmentSchema.extend({
	path: attachmentPath.transform(toToolFacingAttachmentPath),
});

/**
 * 文件面板与 @ 选择器给出的远端文件是 `ssh://<hostId>/<路径>`——那是宿主用来决定「去哪台
 * 机器读」的标识。附件路径最终写进给模型的提示里，模型再拿它去喂跑在远端的 read，所以
 * 这里换成远端上的绝对路径；原样放行 URI 的话模型读的是一个叫 `ssh:` 的目录。
 */
function toToolFacingAttachmentPath(path: string): string {
	if (!isSshProjectUri(path)) return path;
	const location = parseProjectLocation(path);
	return location.kind === "ssh" ? location.remotePath : path;
}

const promptImageSchema = z
	.object({
		type: z.literal("image"),
		data: z.string(),
		mimeType: z.string(),
	})
	.passthrough();

const selectedPromptSchema = z
	.object({
		text: z.string().min(1),
		messageId: z.string().trim().min(1).optional(),
		promptRef: promptResourceRefSchema.optional(),
		attachments: z.array(selectedAttachmentSchema).optional(),
		images: z.array(promptImageSchema).optional(),
		streamingBehavior: z.enum(["steer", "followUp"]).optional(),
		modelKey: z.string().min(1).optional(),
		reasoning: z.string().min(1).optional(),
		metadata: z.record(z.string(), z.unknown()).optional(),
	})
	.passthrough();

export const promptRequestSchema: z.ZodType<PromptRequest> = selectedPromptSchema.extend({
	attachments: z.array(promptAttachmentRefSchema).optional(),
});

export interface InteractivePrompt {
	request: PromptRequest;
	localFiles: string[];
}

export function parseInteractivePrompt(value: unknown): InteractivePrompt {
	const result = selectedPromptSchema.safeParse(value);
	if (result.success) {
		const request = result.data;
		const localFiles: string[] = [];
		for (const file of request.attachments ?? []) {
			if (isSshProjectUri(file.path)) file.path = toToolFacingAttachmentPath(file.path);
			else if (file.kind === "file") localFiles.push(file.path);
		}
		return { request, localFiles };
	}
	const issue = result.error.issues[0];
	const path = issue?.path.map(String).join(".");
	throw new Error(`Invalid prompt request${path ? ` ${path}` : ""}${issue ? `: ${issue.message}` : ""}`);
}

export function parsePromptRequest(value: unknown): PromptRequest {
	return parseInteractivePrompt(value).request;
}
