import { lstat, open, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import AdmZip from "adm-zip";
import { app } from "electron";
import type { DiagnosticsExportResult, DiagnosticsLogSummary } from "../preload/api-types/diagnostics.js";
import { type ReadRemoteHealth, readHealthReport } from "./diagnostics/health-report.js";
import { redactDiagnosticLog, redactDiagnosticValue } from "./diagnostics/redact-report.js";
import { logRingBuffer } from "./logger/log-ring-buffer.js";
import { APP_LOG_TYPE_LIST, getAppLogBaseDir } from "./logger.js";

// 单个诊断包内日志文件的总字节预算：足够带出最近上下文，又不至于产出超大 zip。
const MAX_LOG_BYTES = 20 * 1024 * 1024;
// 每个 type 目录最多纳入的文件数（按 mtime 取最新）。
const MAX_FILES_PER_TYPE = 6;

export interface DiagnosticsBundleResult extends DiagnosticsExportResult {
	sizeBytes: number;
}

// 打包诊断 zip：最近日志文件（各 type 取最新若干，受总字节预算约束）+ 内存 ring
// buffer 序列化的 NDJSON + 系统信息。落到 temp 目录，由调用方决定如何呈现给用户。
// 用异步 deflate + 异步写盘（writeZipPromise），避免同步压缩 ~20MB 阻塞主进程事件循环。
export async function buildDiagnosticsBundle(
	options: { includeLogs?: boolean; readRemoteHealth?: ReadRemoteHealth } = {},
): Promise<DiagnosticsBundleResult> {
	const zip = new AdmZip();
	const logs = options.includeLogs === true ? await addLogs(zip) : undefined;
	zip.addFile("health-report.json", Buffer.from((await readHealthReport(options.readRemoteHealth)).text, "utf8"));
	addSystemInfo(zip);

	const zipPath = join(app.getPath("temp"), `567-agent-diagnostics-${nowStamp()}.zip`);
	await zip.writeZipPromise(zipPath);
	return { zipPath, logs, sizeBytes: (await stat(zipPath)).size };
}

async function addLogs(zip: AdmZip): Promise<DiagnosticsLogSummary> {
	const summary = { files: 0, entries: 0, unavailable: 0 };
	const sources = await Promise.all(
		APP_LOG_TYPE_LIST.map(async (type) => ({
			type,
			files: await recentFiles(join(getAppLogBaseDir(), type), summary),
		})),
	);
	// Give each source a chance to contribute its newest file before older rotations use the budget.
	let budget = MAX_LOG_BYTES;
	for (let index = 0; index < MAX_FILES_PER_TYPE && budget > 0; index++) {
		for (const { type, files } of sources) {
			const file = files[index];
			if (!file || !budget) continue;
			try {
				const text = await readLogTail(file.path, budget);
				if (!text) continue;
				const data = Buffer.from(redactDiagnosticLog(text), "utf8");
				if (!data.length || data.length > budget) {
					summary.unavailable++;
					continue;
				}
				zip.addFile(`logs/${type}/${basename(file.path)}`, data);
				budget -= data.length;
				summary.files++;
			} catch {
				// Windows can temporarily lock individual files during rotation.
				summary.unavailable++;
			}
		}
	}
	const lines: string[] = [];
	for (const entry of logRingBuffer.snapshot()) {
		try {
			lines.push(redactDiagnosticLog(JSON.stringify(redactDiagnosticValue(entry))));
		} catch {
			summary.unavailable++;
		}
	}
	summary.entries = lines.length;
	if (lines.length) zip.addFile("ring-buffer.ndjson", Buffer.from(lines.join("\n"), "utf8"));
	return summary;
}

async function recentFiles(dir: string, summary: DiagnosticsLogSummary) {
	const entries: Array<{ path: string; mtimeMs: number }> = [];
	try {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
			const path = join(dir, entry.name);
			try {
				const info = await lstat(path);
				if (info.isFile() && info.size) entries.push({ path, mtimeMs: info.mtimeMs });
			} catch {
				summary.unavailable++;
			}
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") summary.unavailable++;
	}
	return entries.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_FILES_PER_TYPE);
}

async function readLogTail(path: string, budget: number): Promise<string> {
	const file = await open(path, "r");
	try {
		const { size } = await file.stat();
		const offset = Math.max(0, size - budget);
		const buffer = Buffer.alloc(size - offset);
		let total = 0;
		while (total < buffer.length) {
			const { bytesRead } = await file.read(buffer, total, buffer.length - total, offset + total);
			if (!bytesRead) break;
			total += bytesRead;
		}
		const text = buffer.toString("utf8", 0, total);
		// A truncated first line may have lost the name of a secret field.
		if (!offset) return text;
		const newline = text.indexOf("\n");
		return newline < 0 ? "" : text.slice(newline + 1);
	} finally {
		await file.close();
	}
}

function addSystemInfo(zip: AdmZip): void {
	const info = {
		version: app.getVersion(),
		platform: process.platform,
		arch: process.arch,
		node: process.versions.node,
		electron: process.versions.electron,
		locale: app.getLocale(),
		exportedAt: new Date().toISOString(),
	};
	zip.addFile("system-info.json", Buffer.from(JSON.stringify(info, null, 2), "utf-8"));
}

function nowStamp(): string {
	return new Date().toISOString().replace(/[:.]/g, "-");
}
