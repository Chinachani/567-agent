import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DiagnosticsExportResult } from "../../../../preload/api-types/diagnostics";
import type { DiagnosticsReport } from "../../../../shared/diagnostics-report";

type Operation = "check" | "repair" | "export" | "locate";

export function useDiagnosticsReport(open: boolean) {
	const [report, setReport] = useState<DiagnosticsReport | null>(null);
	const [operation, setOperation] = useState<Operation | null>(null);
	const [error, setError] = useState<Operation | null>(null);
	const [exported, setExported] = useState<DiagnosticsExportResult | null>(null);
	const generation = useRef(0);
	const perform = useCallback(async (action: Operation, includeLogs = false) => {
		const current = ++generation.current;
		setOperation(action);
		setError(null);
		setExported(null);
		try {
			await waitForCommittedPaint();
			if (current !== generation.current) return;
			const api = window.agent567.diagnostics;
			if (action === "locate") {
				const dir = await api.getLogDir();
				if (current === generation.current) await window.agent567.shell.showItemInFolder(dir);
			} else if (action === "export") {
				const result = await api.exportDiagnosticsPackage(includeLogs);
				if (current === generation.current) setExported(result);
			} else {
				const value = action === "repair" ? await api.repairRuntimes() : await api.readReport();
				if (current === generation.current) setReport(value);
			}
		} catch {
			if (current === generation.current) setError(action);
		} finally {
			if (current === generation.current) setOperation(null);
		}
	}, []);
	useEffect(() => {
		if (!open) return;
		void perform("check");
		return () => {
			generation.current++;
		};
	}, [open, perform]);
	return { report, busy: operation !== null, operation, error, exported, perform };
}
