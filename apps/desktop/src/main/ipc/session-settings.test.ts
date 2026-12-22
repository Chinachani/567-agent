import type { WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { registerSessionIpc } from "./session.js";

const { handle, updateSettings } = vi.hoisted(() => ({ handle: vi.fn(), updateSettings: vi.fn() }));
vi.mock("electron", () => ({
	ipcMain: { handle },
	app: {},
	BrowserWindow: {},
	dialog: {},
	safeStorage: undefined,
}));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));
vi.mock("./session-workbench.js", () => ({ registerSessionWorkbenchIpc: () => vi.fn() }));
vi.mock("../agent-teams/team-session-service.js", () => ({
	agentTeamSessionService: { onRunningChanged: () => vi.fn() },
}));
vi.mock("../project-collaboration/service.js", () => ({
	getProjectCollaborationService: () => ({ onChanged: () => vi.fn() }),
}));
vi.mock("../plugins/plugin-runtime-service.js", () => ({
	getDesktopCodingAgentPluginRuntimeSource: () => ({
		setToolInvoker: vi.fn(),
		setContinuationInvoker: vi.fn(),
		setSystemPromptInvoker: vi.fn(),
	}),
}));
vi.mock("../models/model-settings-service.js", () => ({ readModelsConfigSync: () => ({ providers: {} }) }));
vi.mock("../runtime.js", () => ({
	getSharedRuntime: () => ({
		onRunningChanged: () => vi.fn(),
		readSessionCurrentModel: () => ({ provider: "custom", id: "gpt-image-1" }),
		readSessionAvailableModels: () => [
			{ provider: "custom", id: "render", output: ["image"] },
			{ provider: "custom", id: "vendor/mixed", output: ["image", "text"] },
		],
		updateSettings,
	}),
}));

it("rejects image-only model patches before applying settings and lets an old session switch to chat", async () => {
	const dispose = registerSessionIpc({ on: vi.fn(), removeListener: vi.fn() } as unknown as WebContents);
	try {
		const update = handle.mock.calls.find(([channel]) => channel === "vetta:session:update-settings")?.[1];
		for (const modelKey of ["custom/render", "567api_image/chat", "custom/gpt-image-1"]) {
			await expect(update({}, "s", { modelKey, thinkingLevel: "low" })).rejects.toMatchObject({
				code: "MODEL_UNAVAILABLE",
			});
		}
		for (const modelKey of [null, 123, "  "]) await expect(update({}, "s", { modelKey })).rejects.toThrow("modelKey");
		expect(updateSettings).not.toHaveBeenCalled();
		await update({}, "s", { thinkingLevel: "low" });
		await update({}, "s", { modelKey: "custom/vendor/mixed" });
		expect(updateSettings.mock.calls).toEqual([
			["s", { thinkingLevel: "low" }],
			["s", { modelKey: "custom/vendor/mixed" }],
		]);
	} finally {
		dispose();
	}
});
