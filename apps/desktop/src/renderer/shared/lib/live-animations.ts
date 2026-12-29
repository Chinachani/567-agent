const STEP_MS = 100;

// 只处理常驻提示。spin / ping / pulse 也用于短暂加载，需限定到实际的运行状态。
const LIVE_ANIMATIONS = new Map<string, string>([
	[
		"spin",
		'.project-running-icon, .background-task-running, :is([data-message-viewport], .main-content-header button, output[aria-live]) [class~="icon-[solar--refresh-linear]"]',
	],
	["ping", ".project-running-ping, [data-message-viewport] span"],
	["pulse", "[data-message-viewport] span"],
	["processing-shimmer", ".processing-shimmer"],
	["tool-call-text-shimmer", ".tool-call-shimmer-text"],
	["send-button-ripple", ".send-button-ripple"],
	["workflow-cube-spin", ".workflow-cube"],
	["workflow-title-shimmer", "[data-message-viewport] span"],
	["team-pill-sweep", ".team-pill-sweep"],
	["team-pill-live-halo", ".team-pill-live-dot"],
	["context-ring-spin", "svg"],
	["todo-marker-spin", "span"],
	["todo-dot-halo", "span"],
	["todo-dot-core", "span"],
	["todo-label-sheen", "span"],
]);

/** 复用 CSS 动画的关键帧与挂载周期，避免观察流式消息的每次 DOM 变化。 */
export function installLiveAnimations(): () => void {
	if (typeof document.getAnimations !== "function") return () => {};
	const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
	const originalEasing = new WeakMap<Animation, string>();

	function sync(animation: Animation): void {
		if (!(animation instanceof CSSAnimation) || !(animation.effect instanceof KeyframeEffect)) return;
		const selector = LIVE_ANIMATIONS.get(animation.animationName);
		if (!selector || !animation.effect.target?.matches(selector)) return;
		if (animation.playState === "paused" && !originalEasing.has(animation)) return;
		const { duration, iterations, easing } = animation.effect.getTiming();
		if (iterations !== Infinity || typeof duration !== "number" || duration < STEP_MS) return;
		if (!originalEasing.has(animation)) originalEasing.set(animation, easing ?? "linear");
		if (reduced.matches) {
			animation.pause();
			animation.currentTime = 0;
			return;
		}
		// 整段效果按 100ms 分步，保留原关键帧与波纹延迟。对齐文档时间线，避免多个图标交错出帧。
		const steps = Math.round(duration / STEP_MS);
		animation.effect.updateTiming({ easing: `steps(${steps}, end)` });
		animation.startTime = 0;
	}

	function onStart(event: AnimationEvent): void {
		if (!LIVE_ANIMATIONS.has(event.animationName) || !(event.target instanceof Element)) return;
		for (const animation of event.target.getAnimations()) sync(animation);
	}

	const refresh = () => document.getAnimations().forEach(sync);
	document.addEventListener("animationstart", onStart);
	reduced.addEventListener("change", refresh);
	refresh();
	return () => {
		document.removeEventListener("animationstart", onStart);
		reduced.removeEventListener("change", refresh);
		for (const animation of document.getAnimations()) {
			const easing = originalEasing.get(animation);
			if (!easing) continue;
			animation.effect?.updateTiming({ easing });
			if (reduced.matches) animation.play();
		}
	};
}
