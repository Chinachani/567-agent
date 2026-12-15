// @vitest-environment jsdom
import { initI18n } from "@shared/i18n";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { DiagnosticsDialog } from "./DiagnosticsDialog";

beforeAll(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
});
afterEach(() => vi.unstubAllGlobals());

async function setup() {
	const diagnostics = {
		readReport: vi.fn().mockResolvedValue({ checks: [], text: "{}" }),
		exportDiagnosticsPackage: vi.fn(),
		getLogDir: vi.fn().mockResolvedValue("test/logs"),
	};
	const shell = { showItemInFolder: vi.fn() };
	vi.stubGlobal("agent567", { diagnostics, shell });
	const user = userEvent.setup();
	render(<DiagnosticsDialog open onOpenChange={vi.fn()} />);
	await screen.findByText("预览诊断摘要");
	return { user, diagnostics, shell };
}

it("distinguishes a summary from an export with logs and can locate the original logs", async () => {
	const { diagnostics, user, shell } = await setup();
	diagnostics.exportDiagnosticsPackage.mockResolvedValueOnce({ zipPath: "summary.zip" }).mockResolvedValueOnce({
		zipPath: "logs.zip", logs: { files: 2, entries: 12, unavailable: 0 },
	});
	await user.click(await screen.findByRole("button", { name: "仅导出摘要" }));
	expect(await screen.findByText(/已导出环境摘要/)).toBeTruthy();
	expect(diagnostics.exportDiagnosticsPackage).toHaveBeenCalledWith(false);
	await user.click(screen.getByRole("button", { name: "导出摘要和脱敏日志" }));
	expect(await screen.findByText(/2 个日志文件.*12 条/)).toBeTruthy();
	expect(diagnostics.exportDiagnosticsPackage).toHaveBeenCalledWith(true);
	await user.click(screen.getByRole("button", { name: "定位日志目录" }));
	await waitFor(() => expect(shell.showItemInFolder).toHaveBeenCalledWith("test/logs"));
});

it("gives actionable feedback on an empty or partial export and can retry a failed export", async () => {
	const { diagnostics, user } = await setup();
	diagnostics.exportDiagnosticsPackage.mockRejectedValueOnce(new Error("disk"))
		.mockResolvedValueOnce({ zipPath: "empty.zip", logs: { files: 0, entries: 0, unavailable: 0 } })
		.mockResolvedValueOnce({ zipPath: "partial.zip", logs: { files: 0, entries: 5, unavailable: 1 } });
	const exportLogs = await screen.findByRole("button", { name: "导出摘要和脱敏日志" });
	await user.click(exportLogs);
	expect(await screen.findByText(/导出失败/)).toBeTruthy();
	await user.click(exportLogs);
	expect(await screen.findByText(/没有可用日志/)).toBeTruthy();
	await user.click(exportLogs);
	expect(await screen.findByText(/部分日志无法读取/)).toBeTruthy();
	expect(screen.getByText(/5 条/)).toBeTruthy();
});

it("shows export progress before completion and blocks duplicate exports", async () => {
	const { diagnostics, user } = await setup();
	let finish!: (result: { zipPath: string }) => void;
	diagnostics.exportDiagnosticsPackage.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
	const button = screen.getByRole("button", { name: "仅导出摘要" });
	await user.click(button);
	expect(screen.getByRole("status").textContent).toContain("正在打包");
	expect(button.hasAttribute("disabled")).toBe(true);
	await user.click(button);
	await waitFor(() => expect(diagnostics.exportDiagnosticsPackage).toHaveBeenCalledTimes(1));
	finish({ zipPath: "summary.zip" });
	expect(await screen.findByText("summary.zip")).toBeTruthy();
});
