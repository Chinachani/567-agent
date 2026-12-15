import { readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import AdmZip from "adm-zip";
import {
	type ProjectCollaborationTransfer,
	parseProjectCollaborationTransfer,
} from "../project-collaboration/transfer.js";

const MANIFEST_NAME = "_567-export.json";
const MANIFEST_FORMAT = "567-project-export";
const MANIFEST_VERSION = 1;
// Both .vetta.zip and early .567.zip exports used the legacy manifest.
const FORMATS_BY_NAME = new Map([
	[MANIFEST_NAME, MANIFEST_FORMAT],
	["_vetta-export.json", "vetta-project-export"],
]);

export type SupportedProjectType = "normal" | "batch";

interface ProjectManifest {
	type: SupportedProjectType;
	name: string;
	originalPath: string;
	rootDir: string;
	collaboration?: ProjectCollaborationTransfer;
}

export class ProjectExportError extends Error {
	constructor(
		readonly code:
			| "unsupported-type"
			| "invalid-zip"
			| "unsupported-zip"
			| "incompatible-version"
			| "extract-failed"
			| "user-cancelled",
		message: string,
	) {
		super(message);
		this.name = "ProjectExportError";
	}
}

function unsupportedArchive(): ProjectExportError {
	return new ProjectExportError("unsupported-zip", "不支持的项目");
}

function validateSegment(name: string): void {
	const trimmed = name.trim();
	const driveOrStream = /^[a-z]:/i.test(name) || (process.platform === "win32" && name.includes(":"));
	if (!trimmed || trimmed === "." || trimmed === ".." || /[\\/]/.test(name) || name.includes("\0") || driveOrStream) {
		throw new ProjectExportError("invalid-zip", `检测到非法路径条目：${name}`);
	}
}

function addDirectoryToZip(zip: AdmZip, sourceDir: string, zipDir: string): void {
	for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
		// Skip symlinks for safety (could point outside project dir, surprise users).
		if (entry.isSymbolicLink()) continue;
		if (!entry.isDirectory() && (!entry.isFile() || entry.name.endsWith(".lock"))) continue;
		validateSegment(entry.name);
		const sourcePath = join(sourceDir, entry.name);
		if (entry.isDirectory()) {
			addDirectoryToZip(zip, sourcePath, `${zipDir}/${entry.name}`);
		} else {
			zip.addLocalFile(sourcePath, zipDir);
		}
	}
}

export function writeProjectArchive(zipPath: string, manifest: ProjectManifest): void {
	validateSegment(manifest.name);
	validateSegment(manifest.rootDir);
	const zip = new AdmZip();
	const data = { format: MANIFEST_FORMAT, version: MANIFEST_VERSION, ...manifest, exportedAt: Date.now() };
	zip.addFile(MANIFEST_NAME, Buffer.from(JSON.stringify(data, null, 2), "utf-8"));
	addDirectoryToZip(zip, manifest.originalPath, manifest.rootDir);
	zip.writeZip(zipPath);
}

function parseManifest(entries: AdmZip.IZipEntry[]): ProjectManifest {
	const manifests = entries.filter((entry) => FORMATS_BY_NAME.has(entry.entryName));
	if (manifests.length !== 1) throw unsupportedArchive();
	const [entry] = manifests;
	const parsed: unknown = JSON.parse(entry.getData().toString("utf-8"));
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw unsupportedArchive();
	const m = parsed as Record<string, unknown>;
	if (m.format !== FORMATS_BY_NAME.get(entry.entryName)) throw unsupportedArchive();
	if (m.version !== MANIFEST_VERSION) {
		throw new ProjectExportError("incompatible-version", `不支持的导出版本：${String(m.version)}`);
	}
	if (m.type !== "normal" && m.type !== "batch") {
		throw new ProjectExportError("unsupported-type", `不支持的项目类型：${String(m.type)}`);
	}
	if (typeof m.name !== "string" || !m.name || typeof m.rootDir !== "string" || !m.rootDir) throw unsupportedArchive();
	const rootDir = m.rootDir.replace(/\/$/, "");
	validateSegment(m.name);
	validateSegment(rootDir);
	return {
		type: m.type,
		name: m.name,
		rootDir,
		originalPath: typeof m.originalPath === "string" ? m.originalPath : "",
		collaboration: m.collaboration === undefined ? undefined : parseProjectCollaborationTransfer(m.collaboration),
	};
}

export function readProjectArchive(zipPath: string) {
	try {
		const entries = new AdmZip(zipPath).getEntries();
		return { manifest: parseManifest(entries), entries };
	} catch (error) {
		if (error instanceof ProjectExportError) throw error;
		throw unsupportedArchive();
	}
}

/** Validate the entire payload before reserving a destination or writing files. */
export function projectExtractionEntries(entries: AdmZip.IZipEntry[], rootDir: string, projectDir: string) {
	const prefix = `${rootDir}/`;
	const root = resolve(projectDir);
	const result: { entry: AdmZip.IZipEntry; dest: string }[] = [];
	for (const entry of entries) {
		if (!entry.entryName.startsWith(prefix) || entry.entryName === prefix) continue;
		const relative = entry.entryName.slice(prefix.length).replace(/\/$/, "");
		for (const part of relative.split("/")) validateSegment(part);
		const dest = resolve(root, relative);
		if (!dest.startsWith(root + sep)) {
			throw new ProjectExportError("invalid-zip", `检测到非法路径条目：${entry.entryName}`);
		}
		result.push({ entry, dest });
	}
	return result;
}
