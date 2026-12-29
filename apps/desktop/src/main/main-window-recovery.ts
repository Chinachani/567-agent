/** Own one recovery budget per main window. Never replay a user operation or open a second window. */
export function createMainWindowRecovery(options: {
	isActive: () => boolean;
	isVisible: () => boolean;
	reload: () => void;
	onLimit: () => void;
	now?: () => number;
}) {
	const now = options.now ?? (() => performance.now());
	let attempts: number[] = [];
	let pending = false;
	let shown = false;

	function recover() {
		// Before the first show, loading the renderer is what makes the window ready to show.
		if (!pending || !options.isActive() || (shown && !options.isVisible())) return;
		const time = now();
		attempts = attempts.filter((at) => time - at < 60_000);
		if (attempts.length >= 2) {
			options.onLimit();
			return;
		}
		pending = false;
		attempts.push(time);
		options.reload();
	}

	return {
		gone(reason: string) {
			if (reason === "clean-exit" || !options.isActive()) return;
			pending = true;
			// Let IPC/terminal owners tear down their old subscriptions before starting a new renderer.
			queueMicrotask(recover);
		},
		shown() {
			shown = true;
			recover();
		},
		loaded() {
			pending = false;
		},
	};
}
