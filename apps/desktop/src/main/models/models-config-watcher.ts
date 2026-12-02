import { type FSWatcher, watch } from "node:fs";
import { basename, dirname } from "node:path";
import type { ModelsConfig } from "./model-settings-service.js";

/** 外部程序常通过「写临时文件再改名」保存，一次保存可能触发多个事件，合并处理一次。 */
const DEBOUNCE_MS = 300;

/**
 * 两份配置里哪些服务商不同（含新增和删除）。按内容比较、不看键顺序，
 * 外部程序原地改写时键序可能不同，这不算改动。
 */
export function changedProviderIds(before: ModelsConfig | null, after: ModelsConfig): string[] {
	const previous = before?.providers ?? {};
	const ids = new Set([...Object.keys(previous), ...Object.keys(after.providers)]);
	return [...ids].filter((id) => stableStringify(previous[id]) !== stableStringify(after.providers[id]));
}

function stableStringify(value: unknown): string {
	return (
		JSON.stringify(value, (_key, item: unknown) =>
			item && typeof item === "object" && !Array.isArray(item)
				? Object.fromEntries(
						Object.entries(item as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)),
					)
				: item,
		) ?? "undefined"
	);
}

/**
 * 监听 models.json 被应用外程序改动（如 Magpie 在 Agents 页接入或断开 567 Agent）。
 *
 * 应用自己写盘后必须调用 `noteWritten`，否则自己的保存会被当成外部改动再通知一遍。
 * 监听所在目录而不是文件本身：改名式写入会换掉文件，只盯旧文件会收不到后续事件。
 */
export class ModelsConfigWatcher {
	private snapshot: ModelsConfig | null;
	private watcher: FSWatcher | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly path: string,
		private readonly read: () => ModelsConfig | null,
		private readonly onExternalChange: (providerIds: string[]) => void,
	) {
		this.snapshot = read();
	}

	noteWritten(config: ModelsConfig): void {
		this.snapshot = config;
	}

	start(): void {
		if (this.watcher) return;
		const fileName = basename(this.path);
		try {
			this.watcher = watch(dirname(this.path), (_event, name) => {
				if (name && name.toString() !== fileName) return;
				this.schedule();
			});
			this.watcher.on("error", () => this.stop());
			this.schedule();
		} catch {
			this.watcher = null;
		}
	}

	stop(): void {
		this.watcher?.close();
		this.watcher = null;
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}

	check(): void {
		const next = this.read();
		if (!next) return;
		const providerIds = changedProviderIds(this.snapshot, next);
		const defaultChanged = next.defaultModel !== this.snapshot?.defaultModel;
		this.snapshot = next;
		if (providerIds.length > 0 || defaultChanged) this.onExternalChange(providerIds);
	}

	private schedule(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = null;
			this.check();
		}, DEBOUNCE_MS);
	}
}
