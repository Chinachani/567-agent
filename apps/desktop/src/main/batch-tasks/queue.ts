import { resolve } from "node:path";
import { KeyedOperationQueue } from "../keyed-operation-queue.js";
import { getAppLogger } from "../logger.js";

const log = getAppLogger("batch-queue");
const projectOperations = new KeyedOperationQueue();

// Metadata, task state and reset share one filesystem transaction queue per project.
// Only wrap the outer operation: waiting for the same queue inside it would deadlock.
export function serializeProjectOperation<Args extends unknown[], Result>(
	operation: (projectDir: string, ...args: Args) => Promise<Result>,
) {
	return (projectDir: string, ...args: Args): Promise<Result> => {
		if (!projectDir) return Promise.reject(new Error("批量项目路径不能为空"));
		const directory = resolve(projectDir);
		return projectOperations.run(directory, () => operation(directory, ...args));
	};
}

export async function pLimit<T>(concurrency: number, tasks: Array<() => Promise<T>>): Promise<T[]> {
	if (concurrency <= 0) {
		throw new Error("concurrency must be greater than 0");
	}
	log.info(`pLimit started: concurrency=${concurrency}, tasks=${tasks.length}`);

	const results: T[] = new Array(tasks.length);
	// index++ 是同步操作，在单线程事件循环中安全；不要改为异步获取
	let index = 0;

	async function worker(): Promise<void> {
		while (index < tasks.length) {
			const currentIndex = index++;
			const start = Date.now();
			results[currentIndex] = await tasks[currentIndex]();
			log.debug(`Worker finished task ${currentIndex + 1}/${tasks.length} in ${Date.now() - start}ms`);
		}
	}

	const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
	await Promise.all(workers);
	log.info(`pLimit finished: all ${tasks.length} tasks completed`);
	return results;
}
