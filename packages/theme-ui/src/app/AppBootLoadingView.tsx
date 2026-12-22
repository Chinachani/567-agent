import type { JSX } from "react";
import { isMac } from "../utils/platform";

export interface AppBootLoadingProgress {
	phase: "idle" | "running" | "completed" | "failed";
	current: number;
	total: number;
	label?: string;
	error?: string;
}

interface AppBootLoadingViewProps {
	progress?: AppBootLoadingProgress;
	onRetry?: () => void;
}

export function AppBootLoadingView({ progress, onRetry }: AppBootLoadingViewProps = {}): JSX.Element {
	const isRunning = progress?.phase === "running";
	const isFailed = progress?.phase === "failed";
	const percent = progress && progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;
	return (
		<div className="flex h-screen w-screen overflow-hidden bg-background p-2" aria-busy="true">
			<div className="flex w-[220px] shrink-0 flex-col rounded-xl border border-border/50 bg-muted/60 p-3">
				{/* macOS 用 hiddenInset 标题栏，交通灯就落在窗口左上角（trafficLightPosition x:16 y:20），
				    这里不画骨架块，只留等高占位——否则脉冲方块正压在红黄绿三个按钮下面。
				    留占位而非直接删，是为了下方条目不会上移到交通灯区域。 */}
				{isMac ? (
					<div className="h-8" />
				) : (
					<div className="h-8 w-24 animate-pulse rounded-lg bg-foreground/10" />
				)}
				<div className="mt-6 space-y-2">
					{Array.from({ length: 4 }, (_, index) => (
						<div key={index} className="h-8 animate-pulse rounded-lg bg-foreground/5" />
					))}
				</div>
				<div className="mt-6 h-3 w-20 animate-pulse rounded bg-foreground/10" />
				<div className="mt-3 space-y-2">
					{Array.from({ length: 5 }, (_, index) => (
						<div key={index} className="flex items-center gap-2 px-2 py-1.5">
							<div className="h-4 w-4 animate-pulse rounded-md bg-foreground/10" />
							<div className="h-3 flex-1 animate-pulse rounded bg-foreground/5" />
						</div>
					))}
				</div>
			</div>
			<div className="flex min-w-0 flex-1 flex-col px-6 py-4">
				<div className="flex items-center justify-between">
					<div className="h-5 w-36 animate-pulse rounded bg-foreground/10" />
					<div className="h-8 w-20 animate-pulse rounded-lg bg-foreground/5" />
				</div>
				<div className="mx-auto mt-12 flex w-full max-w-4xl flex-1 flex-col gap-4">
					<div className="h-8 w-52 animate-pulse rounded-lg bg-foreground/10" />
					<div className="h-3 w-80 max-w-full animate-pulse rounded bg-foreground/5" />
					<div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
						{Array.from({ length: 6 }, (_, index) => (
							<div
								key={index}
								className="h-28 animate-pulse rounded-xl border border-border/40 bg-card/30"
							/>
						))}
					</div>
				</div>
			</div>
			{(isRunning || isFailed) && (
				<div className="fixed bottom-6 left-1/2 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 rounded-2xl border border-border/70 bg-card/95 p-4 shadow-xl backdrop-blur">
					<div className="flex items-center justify-between gap-4">
						<div>
							<div className="text-sm font-medium text-foreground">
								{isFailed ? "数据整理失败" : "正在准备 567 Agent"}
							</div>
							<div className="mt-1 text-xs text-muted-foreground">
								{isFailed ? progress?.error : progress?.label || "正在检查本地数据"}
							</div>
						</div>
						{isFailed && onRetry && (
							<button
								type="button"
								className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
								onClick={onRetry}
							>
								重试
							</button>
						)}
					</div>
					{isRunning && (
						<div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
							<div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
						</div>
					)}
				</div>
			)}
		</div>
	);
}
