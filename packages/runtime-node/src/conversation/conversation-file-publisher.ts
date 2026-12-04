import { publishFileExclusiveDurably } from "./durable-file.js";

/** 在目标同目录完整写入临时文件，再以独占硬链接原子发布。 */
export async function publishConversationFileExclusive(targetPath: string, content: string): Promise<void> {
	await publishFileExclusiveDurably(targetPath, content);
}
