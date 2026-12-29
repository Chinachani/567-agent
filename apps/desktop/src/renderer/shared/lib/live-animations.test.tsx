// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { SessionStatusIcon } from "@vetta-org/theme-ui/sidebar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installLiveAnimations } from "./live-animations";

class TestEffect {
	easing = "linear";
	constructor(readonly target: Element, readonly duration: number) {}
	getTiming() {
		return { easing: this.easing, duration: this.duration, iterations: Infinity };
	}
	updateTiming({ easing }: { easing: string }) {
		this.easing = easing;
	}
}

class TestAnimation {
	startTime = 73;
	currentTime = 81;
	pause = vi.fn();
	play = vi.fn();
	constructor(readonly animationName: string, readonly effect: TestEffect) {}
}

describe("常驻运行指示器", () => {
	let animations: TestAnimation[];
	let media: EventTarget & { matches: boolean };
	let uninstall: (() => void) | undefined;

	beforeEach(() => {
		animations = [];
		media = Object.assign(new EventTarget(), { matches: false });
		vi.stubGlobal("matchMedia", () => media);
		vi.stubGlobal("CSSAnimation", TestAnimation);
		vi.stubGlobal("KeyframeEffect", TestEffect);
		Object.defineProperty(document, "getAnimations", { configurable: true, value: () => animations });
	});

	afterEach(() => {
		uninstall?.();
		uninstall = undefined;
		Reflect.deleteProperty(document, "getAnimations");
		vi.unstubAllGlobals();
	});

	function start(target: Element, name: string, duration = 1000) {
		const animation = new TestAnimation(name, new TestEffect(target, duration));
		animations.push(animation);
		Object.defineProperty(target, "getAnimations", { configurable: true, value: () => [animation] });
		target.dispatchEvent(Object.assign(new Event("animationstart", { bubbles: true }), { animationName: name }));
		return animation;
	}

	it("已挂载会话与后加入的工具、后台任务同拍换帧，普通加载和流式文字独立播放", () => {
		const { container, getByText } = render(
			<>
				<SessionStatusIcon running active={false} scheduled={false} />
				<div data-message-viewport="expanded">
					<span className="icon-[solar--refresh-linear] animate-spin">tool</span>
					<span className="tool-call-shimmer-text">label</span>
					<span className="workflow-cube">workflow</span>
					<span>stream</span>
				</div>
				<span className="background-task-running">task</span>
				<span className="animate-spin">loading</span>
			</>,
		);
		const session = start(container.querySelector('[data-session-leading-icon="true"]')!, "spin");
		uninstall = installLiveAnimations();
		const tool = start(getByText("tool"), "spin");
		const label = start(getByText("label"), "tool-call-text-shimmer", 2400);
		const workflow = start(getByText("workflow"), "workflow-cube-spin", 2000);
		const task = start(getByText("task"), "spin");
		for (const animation of [session, tool, label, workflow, task]) {
			expect(animation.startTime).toBe(0);
			expect(animation.effect.easing).toBe(`steps(${animation.effect.duration / 100}, end)`);
		}
		expect(start(getByText("loading"), "spin").effect.easing).toBe("linear");
		expect(start(getByText("stream"), "streaming-chunk-fade").effect.easing).toBe("linear");
	});

	it("响应减少动态效果的即时变化，卸载后释放监听和步进设置", () => {
		const { getByText } = render(<span className="project-running-icon">session</span>);
		media.matches = true;
		uninstall = installLiveAnimations();
		const session = start(getByText("session"), "spin");
		expect(session.pause).toHaveBeenCalledOnce();
		expect(session.currentTime).toBe(0);
		media.matches = false;
		media.dispatchEvent(new Event("change"));
		expect(session.startTime).toBe(0);
		expect(session.effect.easing).toBe("steps(10, end)");
		uninstall();
		uninstall = undefined;
		expect(session.effect.easing).toBe("linear");
		media.matches = true;
		media.dispatchEvent(new Event("change"));
		expect(session.pause).toHaveBeenCalledOnce();
		expect(start(getByText("session"), "spin").pause).not.toHaveBeenCalled();
	});
});
