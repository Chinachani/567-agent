// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { PluginAgentToolRegistration } from "@vetta-org/plugin-sdk";
import type { ComponentType } from "react";
import { afterEach, expect, it, vi } from "vitest";
const boundary = vi.hoisted(() => ({ launcherLoaded: vi.fn(), panelLoaded: vi.fn() }));
vi.mock("@vetta-org/plugin-sdk", () => ({ definePlugin: (definition: unknown) => definition }));
vi.mock("../src/CanvasWorkspaceLauncher", () => {
	boundary.launcherLoaded();
	return { CanvasWorkspaceLauncher: () => <div>Canvas chooser ready</div> };
});

it("opens the canvas from a tool in the conversation that invoked it", async () => {
	const openActivityTab = vi.fn();
	const registerTool = vi.fn((_tool: PluginAgentToolRegistration<{ projectDir?: string }>) => {});
	await Reflect.apply(plugin.activate!, undefined, [
		{
			ui: { registerWorkspaceView: vi.fn(), registerActivityTab: vi.fn(), openActivityTab },
			agent: { registerTool },
			conversation: { on: vi.fn(() => ({ dispose: vi.fn() })) },
		},
	]);
	const tool = registerTool.mock.calls[0][0];
	await expect(Reflect.apply(tool.handler, undefined, [
		{
			session: { id: "cowart-runtime", cwd: "/workspace" },
			trigger: { input: { projectDir: "/workspace" } },
		},
	])).resolves.toMatchObject({ ok: true, projectDir: "/workspace" });
	expect(openActivityTab).toHaveBeenCalledWith("canvas", { cwd: "/workspace", width: "max", sessionId: "cowart-runtime" });
});
vi.mock("../src/CanvasPanel", () => {
	boundary.panelLoaded();
	return { CanvasPanel: () => <div>Canvas editor ready</div> };
});
import plugin from "../src/index";
afterEach(cleanup);
it("registers the sidebar before loading UI and loads only the surface the user opens", async () => {
	const registerWorkspaceView = vi.fn((_view: { component: ComponentType }) => {});
	const registerActivityTab = vi.fn((_tab: { component: ComponentType }) => {});
	await Reflect.apply(plugin.activate!, undefined, [
		{
			ui: { registerWorkspaceView, registerActivityTab },
			agent: { registerTool: vi.fn() },
			conversation: { on: vi.fn(() => ({ dispose: vi.fn() })) },
		},
	]);
	expect(boundary.launcherLoaded).not.toHaveBeenCalled();
	expect(boundary.panelLoaded).not.toHaveBeenCalled();
	const Launcher = registerWorkspaceView.mock.calls[0][0].component;
	render(<Launcher />);
	expect(await screen.findByText("Canvas chooser ready")).toBeTruthy();
	expect(boundary.launcherLoaded).toHaveBeenCalledOnce();
	expect(boundary.panelLoaded).not.toHaveBeenCalled();
});
