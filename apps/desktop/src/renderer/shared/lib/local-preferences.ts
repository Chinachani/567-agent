export const EXECUTION_MODE_STORAGE_KEY = "agent567-session-execution-mode";
export const WORKSPACE_PATH_STORAGE_KEY = "agent567-workspace-path";
export const DEBUG_MODE_STORAGE_KEY = "agent567-debug-mode";

/** 仅由桌面偏好的读写点按键迁移，不枚举同源下插件等其他应用数据。 */
type PreferenceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function browserStorage(): PreferenceStorage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

function legacyKey(key: string): string | undefined {
	if (key === "agent567-auth-token" || key === "agent567-refresh-token") return undefined;
	if (key.startsWith("agent567-") || key.startsWith("agent567.")) return `vetta${key.slice("agent567".length)}`;
	return undefined;
}

function removeLegacyCopy(storage: PreferenceStorage, key: string): void {
	const legacy = legacyKey(key);
	if (legacy) storage.removeItem(legacy);
}

/** null 表示没有记录，undefined 表示无法读取，权限和引导需要区分这两种情况。 */
export function readPreference(key: string, storage = browserStorage()): string | null | undefined {
	if (!storage) return undefined;
	let current: string | null = null;
	try {
		current = storage.getItem(key);
		const legacy = legacyKey(key);
		if (!legacy) return current;
		if (current === null) {
			const previous = storage.getItem(legacy);
			// 另一窗口可能已迁完并删除旧键，判定无记录或写入前复查新键。
			current = storage.getItem(key);
			if (current === null) {
				if (previous !== null) writePreference(key, previous, storage);
				return previous;
			}
		}
		storage.removeItem(legacy);
		return current;
	} catch {
		// 清理旧副本失败也不能丢掉已经读到的新值。
		return current ?? undefined;
	}
}

export function writePreference(key: string, value: string, storage = browserStorage()): void {
	if (!storage) return;
	try {
		storage.setItem(key, value);
		if (storage.getItem(key) === value) removeLegacyCopy(storage, key);
	} catch {
		// 配额耗尽或存储被禁时保留旧值，下次读取可重试。
	}
}

export function removePreference(key: string, storage = browserStorage()): void {
	if (!storage) return;
	try {
		// 先清旧副本，以免删除新键后下次读取又恢复旧值。
		removeLegacyCopy(storage, key);
		storage.removeItem(key);
	} catch {
		// 偏好不可写时仍允许更新内存状态。
	}
}
