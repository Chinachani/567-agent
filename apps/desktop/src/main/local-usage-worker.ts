import { stat } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import { CompositeRuntimeSessionFileHistoryReader } from "@567agent/runtime-core";
import { createDesktopHistoricalSessionFormat } from "@567agent/runtime-desktop";
import { FileConversationRuntimeSessionFileHistoryReader } from "@567agent/runtime-node/conversation";
import { MAX_USAGE_SESSION_BYTES, projectLocalUsageCallDetail } from "./conversations/local-usage-detail.js";
import { collectLocalUsage, readJournalUsageDetail } from "./conversations/local-usage-index.js";
import type { LocalUsageWorkerRequest } from "./conversations/local-usage-log.js";

const reader = new CompositeRuntimeSessionFileHistoryReader([
	createDesktopHistoricalSessionFormat().sessionFileHistoryReader,
	new FileConversationRuntimeSessionFileHistoryReader(),
]);

async function run(request: LocalUsageWorkerRequest) {
	if (request.kind === "snapshot") return collectLocalUsage(request.sessions, request.index, reader);
	const info = await stat(request.path);
	if (!info.isFile()) return null;
	if (info.size > MAX_USAGE_SESSION_BYTES) return (await readJournalUsageDetail(request.path, request.row)) ?? null;
	try {
		return projectLocalUsageCallDetail(request.row, reader.read(request.path).history);
	} catch (error) {
		const detail = await readJournalUsageDetail(request.path, request.row).catch(() => undefined);
		if (detail !== undefined) return detail;
		throw error;
	}
}

void run(workerData as LocalUsageWorkerRequest).then((result) => parentPort?.postMessage(result));
