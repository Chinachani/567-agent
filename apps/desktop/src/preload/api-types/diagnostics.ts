import type { DiagnosticsReport } from "../../shared/diagnostics-report.js";

export interface DiagnosticsLogSummary {
	files: number;
	entries: number;
	unavailable: number;
}

export interface DiagnosticsExportResult {
	zipPath: string;
	logs?: DiagnosticsLogSummary;
}

export interface DesktopDiagnosticsApi {
	readReport(): Promise<DiagnosticsReport>;
	repairRuntimes(): Promise<DiagnosticsReport>;
	exportDiagnosticsPackage(includeLogs?: boolean): Promise<DiagnosticsExportResult>;
	getLogDir(): Promise<string>;
}
