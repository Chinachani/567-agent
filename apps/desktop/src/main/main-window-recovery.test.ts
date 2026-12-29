import { expect, it, vi } from "vitest";
import { createMainWindowRecovery } from "./main-window-recovery.js";

function setup() {
	const state = { active: true, visible: false, time: 0 };
	const reload = vi.fn();
	const onLimit = vi.fn();
	const recovery = createMainWindowRecovery({
		isActive: () => state.active,
		isVisible: () => state.visible,
		now: () => state.time,
		reload,
		onLimit,
	});
	return { state, reload, onLimit, recovery };
}

it("recovers a startup crash but defers a tray crash until the next reveal", async () => {
	const { state, reload, recovery } = setup();
	recovery.gone("crashed");
	expect(reload).not.toHaveBeenCalled();
	await Promise.resolve();
	expect(reload).toHaveBeenCalledTimes(1);
	recovery.loaded();
	state.visible = true;
	recovery.shown();
	state.visible = false;
	recovery.gone("oom");
	await Promise.resolve();
	expect(reload).toHaveBeenCalledTimes(1);
	state.visible = true;
	recovery.shown();
	recovery.shown();
	expect(reload).toHaveBeenCalledTimes(2);
});

it("ignores clean exits and cancels pending recovery when quitting or replacing the window", async () => {
	const { state, reload, recovery } = setup();
	recovery.gone("clean-exit");
	await Promise.resolve();
	recovery.gone("crashed");
	state.active = false;
	await Promise.resolve();
	expect(reload).not.toHaveBeenCalled();
});

it("limits repeated crashes even after successful loads, and lets a later reveal retry", async () => {
	const { state, reload, recovery, onLimit } = setup();
	state.visible = true;
	recovery.shown();
	for (let i = 0; i < 3; i++) {
		recovery.loaded();
		recovery.gone("crashed");
		await Promise.resolve();
	}
	expect(reload).toHaveBeenCalledTimes(2);
	expect(onLimit).toHaveBeenCalledOnce();
	state.time = 60_000;
	recovery.shown();
	expect(reload).toHaveBeenCalledTimes(3);
});
