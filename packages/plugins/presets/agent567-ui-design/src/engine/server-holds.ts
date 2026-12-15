/**
 * 设计引擎服务器的使用者登记：画布（一份设计一块画布）与无画布执行的工具（后台会话
 * 截图、导出时不挂画布也要渲染）。任何一方还在用，另一方的释放都不能把服务器停掉。
 *
 * 只管「谁在用、什么时候该停」，启动与停止本身由调用方注入（engine-manager）。
 */
export interface ServerLease<TServer> {
	readonly server: TServer;
	/** 重复调用无副作用。最后一个使用者释放后，服务器闲置 idleMs 再停。 */
	release(): void;
}

/** boot 在启动的第一时间把自己的取消闭包登记进来；此后只有 holds 会调用它。 */
export type RegisterBootCancel = (cancel: () => void) => void;

export interface ServerHolds<TServer> {
	/** 画布开始用这份设计。 */
	holdForCanvas(dir: string, boot: (registerCancel: RegisterBootCancel) => Promise<TServer>): Promise<TServer>;
	/** 画布不再用这份设计；还有租用时服务器留着，由最后一次 release 收尾。 */
	releaseCanvas(dir: string): Promise<void>;
	/** 工具不挂画布地用一次。用完必须 release。 */
	lease(dir: string, boot: (registerCancel: RegisterBootCancel) => Promise<TServer>): Promise<ServerLease<TServer>>;
	/** 全部停掉时清空登记（插件卸载）：取消所有在途启动，旧租用的 release 失效。 */
	clear(): void;
}

export interface ServerHoldsDeps {
	shutDown(dir: string): Promise<void>;
	/** 租用结束后多留多久：agent 常连着截几张，每次冷启动 vite 要好几秒。 */
	idleMs: number;
	setTimer?(callback: () => void, ms: number): unknown;
	clearTimer?(handle: unknown): void;
}

interface StartingEntry<TServer> {
	readonly promise: Promise<TServer>;
	readonly epoch: number;
	cancel(): void;
	cancelled: boolean;
}

export function createServerHolds<TServer>(deps: ServerHoldsDeps): ServerHolds<TServer> {
	const setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
	const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
	const canvasHolds = new Set<string>();
	const leaseCounts = new Map<string, number>();
	const idleStops = new Map<string, unknown>();
	/** 启动中的服务器：同一代、同一份设计的并发请求共用一次启动，否则会起两个 vite。 */
	const starting = new Map<string, StartingEntry<TServer>>();
	/** 代际：clear 递增。旧代启动的收尾与旧租用的 release 一律不再碰新一代状态。 */
	let epoch = 0;

	const held = (dir: string): boolean => canvasHolds.has(dir) || (leaseCounts.get(dir) ?? 0) > 0;

	const cancelIdleStop = (dir: string): void => {
		const timer = idleStops.get(dir);
		if (timer === undefined) return;
		clearTimer(timer);
		idleStops.delete(dir);
	};

	const scheduleIdleStop = (dir: string, bootEpoch: number): void => {
		if (bootEpoch !== epoch || held(dir)) return;
		cancelIdleStop(dir);
		idleStops.set(
			dir,
			setTimer(() => {
				idleStops.delete(dir);
				if (bootEpoch === epoch && !held(dir)) void deps.shutDown(dir).catch(() => undefined);
			}, deps.idleMs),
		);
	};

	const ensure = (dir: string, boot: (registerCancel: RegisterBootCancel) => Promise<TServer>): Promise<TServer> => {
		const inflight = starting.get(dir);
		if (inflight && !inflight.cancelled && inflight.epoch === epoch) return inflight.promise;
		const bootEpoch = epoch;
		let cancelImpl: (() => void) | undefined;
		const promise = boot((cancel) => {
			cancelImpl = cancel;
		}).finally(() => {
			if (starting.get(dir)?.promise === promise) starting.delete(dir);
		});
		const entry: StartingEntry<TServer> = {
			promise,
			epoch: bootEpoch,
			cancelled: false,
			cancel: () => {
				entry.cancelled = true;
				cancelImpl?.();
			},
		};
		// 启动成功但持有者已经全部离开（释放与完成的竞态）：不再有人会调用 release，
		// 这里补上与 lease release 相同的闲置收尾，避免服务器泄漏。
		void promise.then(
			() => scheduleIdleStop(dir, bootEpoch),
			() => undefined,
		);
		starting.set(dir, entry);
		return promise;
	};

	/** 持有者清零后的收尾：在途启动直接取消；否则排闲置关闭。 */
	const releaseWhenEmpty = (dir: string, bootEpoch: number): void => {
		cancelIdleStop(dir);
		const inflight = starting.get(dir);
		if (inflight && !inflight.cancelled && inflight.epoch === bootEpoch) {
			inflight.cancel();
			return;
		}
		scheduleIdleStop(dir, bootEpoch);
	};

	return {
		holdForCanvas(dir, boot) {
			canvasHolds.add(dir);
			cancelIdleStop(dir);
			return ensure(dir, boot);
		},
		async releaseCanvas(dir) {
			canvasHolds.delete(dir);
			if (held(dir)) return;
			releaseWhenEmpty(dir, epoch);
			await deps.shutDown(dir);
		},
		async lease(dir, boot) {
			const leaseEpoch = epoch;
			leaseCounts.set(dir, (leaseCounts.get(dir) ?? 0) + 1);
			cancelIdleStop(dir);
			let released = false;
			const release = (): void => {
				// 旧代的租用（clear 之后才释放）不得再碰任何状态：新一代可能已有同名服务器。
				if (released || leaseEpoch !== epoch) return;
				released = true;
				const remaining = (leaseCounts.get(dir) ?? 1) - 1;
				if (remaining > 0) leaseCounts.set(dir, remaining);
				else leaseCounts.delete(dir);
				if (held(dir)) return;
				releaseWhenEmpty(dir, leaseEpoch);
			};
			try {
				return { server: await ensure(dir, boot), release };
			} catch (error) {
				release();
				throw error;
			}
		},
		clear() {
			epoch += 1;
			canvasHolds.clear();
			leaseCounts.clear();
			for (const entry of starting.values()) entry.cancel();
			starting.clear();
			for (const timer of idleStops.values()) clearTimer(timer);
			idleStops.clear();
		},
	};
}
