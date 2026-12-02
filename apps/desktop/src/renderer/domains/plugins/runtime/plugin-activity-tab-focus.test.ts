// @vitest-environment jsdom
import type { InstalledPlugin } from "@preload/api";
import {
	activeSessionAtom,
	activityPanelOpenAtom,
	activityPanelTabByProjectAtom,
	activityPanelWidthAtom,
	activityPanelWidthModeAtom,
	attachedPluginTabsAtom,
	mountedActivityWorkspacesAtom,
} from "@shared/store/atoms";
import type { PluginPermission } from "@vetta-org/plugin-sdk";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPendingActivityTabRevealsForTest } from "./plugin-activity-tab-focus";
import { PluginLocalContributions } from "./plugin-local-contributions";
import { createPluginUiApi } from "./plugin-ui-context";

// 用户正在看 FOREGROUND 会话（项目 PROJECT_A），面板关着，标签卡停在「待办」。
const PROJECT_A = "/work/project-a";
const PROJECT_B = "/work/project-b";
const FOREGROUND = "runtime-foreground";
const SAME_PROJECT_BACKGROUND = "runtime-same-project";
const OTHER_PROJECT_BACKGROUND = "runtime-other-project";
const USER_WIDTH = 400;
const CANVAS = "plugin:demo-plugin:canvas";

function createUi(disposers: Array<() => void> = []) {
	return createPluginUiApi({
		plugin: {
			id: "demo-plugin",
			name: "Demo",
			permissions: ["ui.slot.activity-tab"] as PluginPermission[],
			grantedPermissions: ["ui.slot.activity-tab"] as PluginPermission[],
		} as unknown as InstalledPlugin,
		contributions: new PluginLocalContributions(),
		onChanged: () => {},
		disposers,
		agentContributions: { handlers: [] } as never,
		capabilitySessionId: "capability-1",
	});
}

/** 设计画布在工具里的真实调用顺序：先要宽度，再打开。 */
function openCanvasLikeDesignTool(ui: ReturnType<typeof createUi>, cwd: string, sessionId: string): void {
	ui.setActivityPanelWidth("max", { sessionId });
	ui.openActivityTab("canvas", { width: "max", cwd, sessionId });
}

function showSession(cwd: string, runtimeId: string): void {
	const store = getDefaultStore();
	store.set(activeSessionAtom, { cwd, runtimeId, sessionPath: `/sessions/${runtimeId}.jsonl` });
	store.set(mountedActivityWorkspacesAtom, [{ id: cwd, cwd, runtimeIds: [runtimeId] }]);
}

function panelState() {
	const store = getDefaultStore();
	return {
		open: store.get(activityPanelOpenAtom),
		tabA: store.get(activityPanelTabByProjectAtom).get(PROJECT_A) ?? null,
		tabB: store.get(activityPanelTabByProjectAtom).get(PROJECT_B) ?? null,
		width: store.get(activityPanelWidthModeAtom),
	};
}

const UNTOUCHED = { open: false, tabA: "todo", tabB: null, width: { kind: "fixed", px: USER_WIDTH } };

describe("活动面板打开请求的会话归属", () => {
	beforeEach(() => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		window.location.hash = "#/";
		resetPendingActivityTabRevealsForTest();
		const store = getDefaultStore();
		store.set(attachedPluginTabsAtom, new Map());
		store.set(activityPanelTabByProjectAtom, new Map([[PROJECT_A, "todo"]]));
		store.set(activityPanelOpenAtom, false);
		store.set(activityPanelWidthAtom, USER_WIDTH);
		showSession(PROJECT_A, FOREGROUND);
	});

	afterEach(() => {
		resetPendingActivityTabRevealsForTest();
		window.location.hash = "";
		vi.restoreAllMocks();
	});

	it("前台会话的工具照常打开面板、切到标签卡并拉宽", () => {
		openCanvasLikeDesignTool(createUi(), PROJECT_A, FOREGROUND);

		expect(panelState()).toEqual({ ...UNTOUCHED, open: true, tabA: CANVAS, width: { kind: "max" } });
	});

	it("另一个项目的后台会话不打开前台面板，也不改宽度、不提前上标签卡", () => {
		openCanvasLikeDesignTool(createUi(), PROJECT_B, OTHER_PROJECT_BACKGROUND);

		expect(panelState()).toEqual(UNTOUCHED);
		expect(getDefaultStore().get(attachedPluginTabsAtom).has(PROJECT_B)).toBe(false);
		expect(getDefaultStore().get(attachedPluginTabsAtom).has(PROJECT_A)).toBe(false);
	});

	it("同一项目的后台会话不切走前台的标签卡，也不提前上自己的标签卡", () => {
		openCanvasLikeDesignTool(createUi(), PROJECT_A, SAME_PROJECT_BACKGROUND);

		expect(panelState()).toEqual(UNTOUCHED);
		expect(getDefaultStore().get(attachedPluginTabsAtom).has(PROJECT_A)).toBe(false);
	});

	it("用户切到那个后台会话时，补上当初被推迟的打开与宽度", () => {
		openCanvasLikeDesignTool(createUi(), PROJECT_B, OTHER_PROJECT_BACKGROUND);
		expect(panelState()).toEqual(UNTOUCHED);

		showSession(PROJECT_B, OTHER_PROJECT_BACKGROUND);

		expect(panelState()).toEqual({ ...UNTOUCHED, open: true, tabB: CANVAS, width: { kind: "max" } });
	});

	it("同一项目里切到后台会话时也补上打开", () => {
		openCanvasLikeDesignTool(createUi(), PROJECT_A, SAME_PROJECT_BACKGROUND);

		showSession(PROJECT_A, SAME_PROJECT_BACKGROUND);

		expect(panelState()).toEqual({ ...UNTOUCHED, open: true, tabA: CANVAS, width: { kind: "max" } });
	});

	it("推迟的打开只补一次：之后用户关掉面板再切回来不会再弹开", () => {
		openCanvasLikeDesignTool(createUi(), PROJECT_B, OTHER_PROJECT_BACKGROUND);
		showSession(PROJECT_B, OTHER_PROJECT_BACKGROUND);
		getDefaultStore().set(activityPanelOpenAtom, false);

		showSession(PROJECT_A, FOREGROUND);
		showSession(PROJECT_B, OTHER_PROJECT_BACKGROUND);

		expect(getDefaultStore().get(activityPanelOpenAtom)).toBe(false);
	});

	it("切到别的会话不会触发不属于它的推迟打开", () => {
		openCanvasLikeDesignTool(createUi(), PROJECT_B, OTHER_PROJECT_BACKGROUND);

		showSession(PROJECT_A, SAME_PROJECT_BACKGROUND);

		expect(panelState()).toEqual(UNTOUCHED);
	});

	it("同一 cwd 的两个后台会话互不干扰：只有目标会话被切到时才 replay 它自己的打开", () => {
		openCanvasLikeDesignTool(createUi(), PROJECT_A, SAME_PROJECT_BACKGROUND);
		showSession(PROJECT_A, FOREGROUND);
		expect(panelState()).toEqual({ ...UNTOUCHED, tabA: "todo" });
		expect(getDefaultStore().get(attachedPluginTabsAtom).has(PROJECT_A)).toBe(false);

		openCanvasLikeDesignTool(createUi(), PROJECT_A, SAME_PROJECT_BACKGROUND);
		// 用户在同一个项目里切到另一个会话；刚才的 A 会话请求仍不得抢先挂进前台。
		showSession(PROJECT_A, FOREGROUND);
		expect(getDefaultStore().get(attachedPluginTabsAtom).has(PROJECT_A)).toBe(false);

		// 只有真的切回 A 会话时，它的两张（宽度 + 打开）才按顺序 replay。
		showSession(PROJECT_A, SAME_PROJECT_BACKGROUND);
		expect(panelState()).toEqual({ ...UNTOUCHED, open: true, tabA: CANVAS, width: { kind: "max" } });
	});

	it("同一后台会话先后要求打开两张标签卡，切过去时看到最后那张", () => {
		const ui = createUi();
		ui.openActivityTab("canvas", { cwd: PROJECT_B, sessionId: OTHER_PROJECT_BACKGROUND });
		ui.openActivityTab("history", { cwd: PROJECT_B, sessionId: OTHER_PROJECT_BACKGROUND });

		showSession(PROJECT_B, OTHER_PROJECT_BACKGROUND);

		expect(panelState().tabB).toBe("plugin:demo-plugin:history");
		expect(getDefaultStore().get(attachedPluginTabsAtom).get(PROJECT_B)).toEqual([
			"demo-plugin:canvas",
			"demo-plugin:history",
		]);
	});

	it("没有跟着打开的后台宽度请求不会在切会话时改宽度", () => {
		createUi().setActivityPanelWidth("max", { sessionId: OTHER_PROJECT_BACKGROUND });

		showSession(PROJECT_B, OTHER_PROJECT_BACKGROUND);

		expect(panelState().width).toEqual({ kind: "fixed", px: USER_WIDTH });
	});

	it("后台留下的宽度不会被之后在前台的打开强行套用", () => {
		const ui = createUi();
		ui.setActivityTabVisible("canvas", true, { cwd: PROJECT_B });
		getDefaultStore().set(activityPanelOpenAtom, true);
		ui.setActivityPanelWidth("max", { sessionId: OTHER_PROJECT_BACKGROUND });
		showSession(PROJECT_B, OTHER_PROJECT_BACKGROUND);

		// 面板开着、只是切标签卡：按原规则保留用户宽度。
		ui.openActivityTab("canvas", { width: "max", cwd: PROJECT_B, sessionId: OTHER_PROJECT_BACKGROUND });

		expect(panelState().width).toEqual({ kind: "fixed", px: USER_WIDTH });
		expect(panelState().tabB).toBe(CANVAS);
	});

	it("插件卸载后撤掉它推迟的打开", () => {
		const disposers: Array<() => void> = [];
		openCanvasLikeDesignTool(createUi(disposers), PROJECT_B, OTHER_PROJECT_BACKGROUND);
		for (const dispose of disposers) dispose();

		showSession(PROJECT_B, OTHER_PROJECT_BACKGROUND);

		expect(panelState().open).toBe(false);
	});

	it("不传 sessionId 的调用（用户点击、旧插件）沿用原行为立即打开", () => {
		const ui = createUi();
		ui.setActivityPanelWidth("max");
		ui.openActivityTab("canvas", { width: "max" });

		expect(panelState()).toEqual({ ...UNTOUCHED, open: true, tabA: CANVAS, width: { kind: "max" } });
	});

	it("Team 工作空间里任一成员会话都算前台", () => {
		const store = getDefaultStore();
		store.set(activeSessionAtom, null);
		store.set(mountedActivityWorkspacesAtom, [
			{ id: "other:ws", cwd: PROJECT_B, runtimeIds: ["other"] },
			{ id: "agent-team:ws-1", cwd: PROJECT_B, runtimeIds: ["coordinator", "member-1"] },
		]);

		createUi().openActivityTab("canvas", { cwd: PROJECT_B, sessionId: "member-1" });

		expect(store.get(activityPanelOpenAtom)).toBe(true);
		expect(store.get(activityPanelTabByProjectAtom).get("agent-team:ws-1")).toBe(CANVAS);
	});

	// Team 不写全局活动会话：留在 activeSession 里的上一个普通会话此刻并不在用户眼前。
	it("看着 Team 时，残留在活动会话里的普通会话算后台", () => {
		const store = getDefaultStore();
		store.set(mountedActivityWorkspacesAtom, [
			{ id: "agent-team:ws-1", cwd: PROJECT_B, runtimeIds: ["coordinator", "member-1"] },
		]);

		createUi().openActivityTab("canvas", { cwd: PROJECT_A, sessionId: FOREGROUND });

		expect(store.get(activityPanelOpenAtom)).toBe(false);
	});

	it("挂载前的工具请求会等到目标会话的面板出现", () => {
		const store = getDefaultStore();
		store.set(mountedActivityWorkspacesAtom, []);

		createUi().openActivityTab("canvas", { cwd: PROJECT_B, sessionId: OTHER_PROJECT_BACKGROUND });
		createUi().openActivityTab("canvas", { cwd: PROJECT_A, sessionId: FOREGROUND });
		expect(store.get(activityPanelOpenAtom)).toBe(false);

		showSession(PROJECT_A, FOREGROUND);
		expect(store.get(activityPanelOpenAtom)).toBe(true);
		expect(panelState().tabB).toBeNull();
	});

	it("设置页残留的活动会话不算前台", () => {
		const store = getDefaultStore();
		store.set(mountedActivityWorkspacesAtom, []);

		createUi().openActivityTab("canvas", { cwd: PROJECT_A, sessionId: FOREGROUND });
		expect(store.get(activityPanelOpenAtom)).toBe(false);
		expect(getDefaultStore().get(attachedPluginTabsAtom).has(PROJECT_A)).toBe(false);
	});

	it("拒绝空的 sessionId", () => {
		const ui = createUi();
		expect(() => ui.openActivityTab("canvas", { sessionId: "" })).toThrow("sessionId");
		expect(() => ui.setActivityPanelWidth("max", { sessionId: " " })).toThrow("sessionId");
	});
});
