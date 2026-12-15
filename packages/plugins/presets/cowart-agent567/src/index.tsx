import { definePlugin } from "@vetta-org/plugin-sdk";
import { lazy, Suspense } from "react";
import { setPluginContext } from "./pluginContext";
import { restoreSessionCanvas } from "./restore-session-canvas";
import "./style.css";

const LazyCanvasPanel = lazy(async () => ({ default: (await import("./CanvasPanel")).CanvasPanel }));
const LazyLauncher = lazy(async () => ({
	default: (await import("./CanvasWorkspaceLauncher")).CanvasWorkspaceLauncher,
}));
function CanvasPanel() {
	return (
		<Suspense fallback={null}>
			<LazyCanvasPanel />
		</Suspense>
	);
}
function CanvasWorkspaceLauncher() {
	return (
		<Suspense fallback={null}>
			<LazyLauncher />
		</Suspense>
	);
}

const TAB_ID = "canvas";
const WORKSPACE_VIEW_ID = "canvas";
const OPEN_TOOL_ID = "open_cowart_canvas";

function CanvasIcon({ className }: { className?: string }) {
	return (
		<svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<title>Cowart</title>
			<path
				d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-11Z"
				stroke="currentColor"
				strokeWidth="1.5"
			/>
			<path
				d="M8 14.5 10.5 11l2 2.5L15.5 9 18 14.5"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			<circle cx="9" cy="9" r="1.2" fill="currentColor" />
		</svg>
	);
}

export default definePlugin({
	activate(ctx) {
		setPluginContext(ctx);

		ctx.ui.registerWorkspaceView({
			id: WORKSPACE_VIEW_ID,
			label: "%launcher.label%",
			icon: "icon-[solar--pallete-2-linear]",
			description: "%plugin.description%",
			component: CanvasWorkspaceLauncher,
		});

		ctx.ui.registerActivityTab({
			id: TAB_ID,
			label: "%tab.label%",
			icon: <CanvasIcon className="h-4 w-4" />,
			component: CanvasPanel,
			scope_use: ["project", "conversation"],
		});
		ctx.agent.registerTool<{ projectDir?: string }>({
			id: OPEN_TOOL_ID,
			name: OPEN_TOOL_ID,
			label: "Open Cowart canvas",
			description:
				"Open the Cowart infinite-canvas (tldraw) activity panel in 567 Agent. Use when the user asks to open, launch, or show the Cowart canvas / infinite canvas. Pass the user project directory as projectDir when known; never the plugin install path. New sidebar canvases are isolated under <projectDir>/canvas/sessions/<session-id>. When a canvas UI follow-up includes canvasDir, pass it explicitly to Cowart MCP tools so they access the active conversation's board.",
			scope_use: ["project", "conversation"],
			parameters: {
				type: "object",
				properties: {
					projectDir: {
						type: "string",
						description: "Optional absolute project directory. Defaults to the active conversation cwd.",
					},
				},
			},
			handler: async ({ session, trigger }) => {
				ctx.ui.openActivityTab(TAB_ID, { width: "max", cwd: session.cwd, sessionId: session.id });
				const projectDir = trigger.input?.projectDir?.trim() || null;
				return {
					ok: true,
					opened: "activity-tab:cowart-agent567:canvas",
					projectDir,
					hint: "Cowart tldraw canvas is open in the activity panel. New canvases are stored per conversation under project/canvas/sessions; pass the active canvasDir explicitly to Cowart MCP tools.",
				};
			},
		});
		return restoreSessionCanvas(ctx, TAB_ID);
	},
});
