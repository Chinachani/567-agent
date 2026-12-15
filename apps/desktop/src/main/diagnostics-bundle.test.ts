import { appendFile, mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import AdmZip from "adm-zip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DiagnosticsExportResult } from "../preload/api-types/diagnostics.js";
import { DIAGNOSTICS_CHANNELS, registerDiagnosticsIpc } from "./ipc/diagnostics.js";
import { logRingBuffer } from "./logger/log-ring-buffer.js";

const fixture = vi.hoisted(() => ({
	root: "",
	handlers: new Map<string, (event: unknown, logs?: unknown) => Promise<DiagnosticsExportResult>>(),
	reveal: vi.fn(),
}));
vi.mock("electron", () => ({
	app: { getVersion: () => "test", getPath: () => fixture.root, getLocale: () => "zh-CN" },
	ipcMain: {
		handle: fixture.handlers.set.bind(fixture.handlers),
		removeHandler: fixture.handlers.delete.bind(fixture.handlers),
	},
	shell: { showItemInFolder: fixture.reveal },
}));
vi.mock("./logger.js", () => ({ APP_LOG_TYPE_LIST: ["main", "render", "im"], getAppLogBaseDir: () => fixture.root }));
vi.mock("./diagnostics/health-report.js", () => ({ readHealthReport: async () => ({ text: "{}" }) }));

let dispose: () => void;
beforeEach(async () => {
	fixture.root = await mkdtemp(join(tmpdir(), "567-diagnostics-"));
	await mkdir(join(fixture.root, "main"));
	dispose = registerDiagnosticsIpc();
});
afterEach(async () => {
	dispose();
	logRingBuffer.clear();
	await rm(fixture.root, { recursive: true, force: true });
});

async function exportPackage(includeLogs?: unknown) {
	const result = await fixture.handlers.get(DIAGNOSTICS_CHANNELS.EXPORT)!(null, includeLogs);
	expect(basename(result.zipPath)).toMatch(/^567-agent-diagnostics-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.zip$/);
	expect(fixture.reveal).toHaveBeenCalledWith(result.zipPath);
	return { result, zip: new AdmZip(result.zipPath) };
}

it.each([undefined, false, "true"])("exports only the two reports without explicit consent (%s)", async (value) => {
	await writeFile(join(fixture.root, "main", "recent.log"), "private");
	const { zip, result } = await exportPackage(value);
	expect(
		zip
			.getEntries()
			.map((entry) => entry.entryName)
			.sort(),
	).toEqual(["health-report.json", "system-info.json"]);
	expect(result.logs).toBeUndefined();
});

it("exports readable logs even if one source fails, with accurate counts and redaction", async () => {
	await writeFile(
		join(fixture.root, "main", "recent.log"),
		"Authorization: Bearer secret-value\nmodel stream response=sse",
	);
	await writeFile(join(fixture.root, "main", "empty.log"), "");
	await writeFile(join(fixture.root, "render"), "not a directory");
	logRingBuffer.push({ ts: "now", level: "info", scope: "test", msg: "ok", fields: { cookie: "private", count: 2n } });
	const { zip, result } = await exportPackage(true);
	expect(result.logs).toEqual({ files: 1, entries: 1, unavailable: 1 });
	const log = zip.readAsText("logs/main/recent.log");
	expect(log).toContain("response=sse");
	expect(log).not.toContain("secret-value");
	expect(zip.getEntry("logs/main/empty.log")).toBeNull();
	expect(JSON.parse(zip.readAsText("ring-buffer.ndjson")).fields).toEqual({ cookie: "[redacted]", count: "2" });
});

it("reports no logs when only the summary is available", async () => {
	const { result } = await exportPackage(true);
	expect(result.logs).toEqual({ files: 0, entries: 0, unavailable: 0 });
});

it("retains complete recent lines from an oversized log without exporting a truncated credential", async () => {
	const path = join(fixture.root, "main", "oversized.log");
	await writeFile(path, "Authorization: Bearer ");
	await truncate(path, 21 * 1024 * 1024);
	await appendFile(path, "private-partial-line\nlatest stream event\n");
	const { zip, result } = await exportPackage(true);
	expect(result.logs?.files).toBe(1);
	expect(zip.readAsText("logs/main/oversized.log")).toBe("latest stream event\n");
});
