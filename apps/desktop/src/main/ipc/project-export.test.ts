import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AdmZip from "adm-zip";
import type { IpcRenderer } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProjectApi } from "../../preload/apis/project.js";

const host = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	showSaveDialog: vi.fn(),
	showOpenDialog: vi.fn(),
	allowProjectRoot: vi.fn(),
}));
vi.mock("electron", () => ({
	dialog: host,
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => host.handlers.set(channel, handler),
		removeHandler: (channel: string) => host.handlers.delete(channel),
	},
}));
vi.mock("./fs.js", () => ({ allowProjectRoot: host.allowProjectRoot }));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));
vi.mock("../conversations/session-query-service.js", () => ({ listSessionHistory: async () => [] }));
vi.mock("../project-collaboration/service.js", () => ({ getProjectCollaborationService: vi.fn() }));

const { project } = createProjectApi({
	invoke: async (channel: string, ...args: unknown[]) => host.handlers.get(channel)!({}, ...args),
} as IpcRenderer);
const current = { file: "_567-export.json", format: "567-project-export" };
const legacy = { file: "_vetta-export.json", format: "vetta-project-export" };
const metadata = { version: 1, name: "Demo", rootDir: "Demo", type: "normal" };
let home: string;
let workspace: string;
let unregister: () => void;

beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), "567-project-export-"));
	workspace = join(home, "workspace");
	await mkdir(workspace);
	vi.stubEnv("AGENT567_HOME", home);
	vi.resetModules();
	const { initializeMainMessages } = await import("../i18n/messages.js");
	initializeMainMessages("en");
	const { registerProjectExportIpc } = await import("./project-export.js");
	unregister = registerProjectExportIpc();
});

afterEach(async () => {
	unregister?.();
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	await rm(home, { recursive: true, force: true });
});

function openArchive(zip: AdmZip, name = "Demo.567.zip") {
	const file = join(home, name);
	zip.writeZip(file);
	host.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
	return project.import();
}

function archiveWithManifest(file: string, format: string, fields: Record<string, unknown> = {}) {
	const zip = new AdmZip();
	zip.addFile(file, Buffer.from(JSON.stringify({ ...metadata, format, ...fields })));
	return zip;
}

describe("project archive IPC", () => {
	it("exports only the 567 manifest and imports the saved ZIP into a distinct workspace directory", async () => {
		const source = join(workspace, "Demo");
		const sessions = join(source, ".567agent", "sessions");
		await mkdir(sessions, { recursive: true });
		await writeFile(join(sessions, "a.jsonl"), JSON.stringify({ cwd: source }));
		await writeFile(join(sessions, "a.lock"), "stale");
		const file = join(home, "Demo.567.zip");
		host.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
		expect(await project.export(source)).toEqual({ saved: true, zipPath: file });
		expect(host.showSaveDialog).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Export project",
				defaultPath: "Demo.567.zip",
				filters: [{ name: "567 Agent Project Export", extensions: ["zip"] }],
			}),
		);
		const zip = new AdmZip(file);
		expect(zip.getEntry(legacy.file)).toBeNull();
		expect(JSON.parse(zip.readAsText(current.file))).toMatchObject({ ...metadata, format: current.format });
		expect(zip.getEntry("Demo/.567agent/sessions/a.lock")).toBeNull();
		host.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
		const path = join(workspace, "Demo-2");
		expect(await project.import()).toMatchObject({ path, name: "Demo-2", type: "normal" });
		expect(host.showOpenDialog).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Import Project",
				filters: [{ name: "567 Agent Project Export", extensions: ["zip"] }],
			}),
		);
		expect(JSON.parse(await readFile(join(path, ".567agent", "sessions", "a.jsonl"), "utf8"))).toEqual({ cwd: path });
		expect(JSON.parse(await readFile(join(home, "desktop-config.json"), "utf8")).projects).toContainEqual({
			path,
			name: "Demo-2",
		});
	});

	it.each(["Demo.vetta.zip", "Demo.567.zip"])("imports legacy batch state from %s", async (file) => {
		const zip = archiveWithManifest(legacy.file, legacy.format, { type: "batch", originalPath: "C:\\Demo" });
		const missing = join(home, "missing.txt");
		zip.addFile(
			"Demo/.vetta/meta.json",
			Buffer.from(JSON.stringify({ type: "batch", items: [{ sourcePath: missing }] })),
		);
		zip.addFile(
			"Demo/.vetta/task-states.json",
			Buffer.from(JSON.stringify({ sessionPath: "C:\\Demo\\.vetta\\sessions\\a.jsonl" })),
		);
		const path = join(workspace, "Demo");
		expect(await openArchive(zip, file)).toMatchObject({ path, type: "batch", missingSources: [missing] });
		expect(JSON.parse(await readFile(join(path, ".vetta", "task-states.json"), "utf8"))).toEqual({
			sessionPath: join(path, ".vetta", "sessions", "a.jsonl"),
		});
	});

	it.each([current, legacy])(
		"rejects invalid $format archives before writing or authorizing a project",
		async ({ file, format }) => {
			for (const [fields, code] of [
				[{ version: 2 }, "incompatible-version"],
				[{ version: 0 }, "incompatible-version"],
				[{ version: "1" }, "incompatible-version"],
				[{ type: "flowing" }, "unsupported-type"],
				[{ name: "../outside" }, "invalid-zip"],
				[{ name: "C:\\outside" }, "invalid-zip"],
				[{ rootDir: ".." }, "invalid-zip"],
				[{ rootDir: "" }, "unsupported-zip"],
				[{ collaboration: { schemaVersion: 9 } }, "unsupported-zip"],
			] as const) {
				expect(await openArchive(archiveWithManifest(file, format, fields)), JSON.stringify(fields)).toMatchObject({
					error: { code },
				});
			}
			const zip = archiveWithManifest(file, format);
			zip.addFile("Demo/safe.txt", Buffer.from("safe"));
			zip.getEntry("Demo/safe.txt")!.entryName = "Demo/../escape.txt";
			expect(await openArchive(zip)).toMatchObject({ error: { code: "invalid-zip" } });
			expect(await readdir(workspace)).toEqual([]);
			expect(host.allowProjectRoot).not.toHaveBeenCalled();
		},
	);

	it("rolls back a failed extraction and allows retry with the same project name", async () => {
		const conflict = archiveWithManifest(current.file, current.format);
		conflict.addFile("Demo/docs", Buffer.from("file"));
		conflict.addFile("Demo/docs/readme.txt", Buffer.from("nested"));
		expect(await openArchive(conflict)).toMatchObject({ error: { code: "extract-failed" } });
		expect(await readdir(workspace)).toEqual([]);
		expect(host.allowProjectRoot).not.toHaveBeenCalled();
		const valid = archiveWithManifest(current.file, current.format);
		valid.addFile("Demo/readme.txt", Buffer.from("ready"));
		expect(await openArchive(valid)).toMatchObject({ name: "Demo" });
		expect(await readFile(join(workspace, "Demo", "readme.txt"), "utf8")).toBe("ready");
	});

	it("rejects missing, mismatched, corrupt or ambiguous manifests without falling back", async () => {
		const duplicate = archiveWithManifest(current.file, current.format);
		duplicate.addFile("copy.json", Buffer.from(JSON.stringify({ ...metadata, format: current.format })));
		duplicate.getEntry("copy.json")!.entryName = current.file;
		const malformed = new AdmZip();
		malformed.addFile(legacy.file, Buffer.from("{"));
		const both = archiveWithManifest(legacy.file, legacy.format);
		both.addFile(current.file, Buffer.from(JSON.stringify({ ...metadata, format: current.format })));
		const corrupt = archiveWithManifest(legacy.file, legacy.format);
		corrupt.addFile(current.file, Buffer.from("{"));
		for (const zip of [
			new AdmZip(),
			malformed,
			duplicate,
			archiveWithManifest(current.file, "unknown-project-export"),
			archiveWithManifest(legacy.file, current.format),
			archiveWithManifest(current.file, legacy.format),
			both,
			corrupt,
		]) {
			expect(await openArchive(zip)).toMatchObject({ error: { code: "unsupported-zip" } });
		}
		expect(await readdir(workspace)).toEqual([]);
		expect(host.allowProjectRoot).not.toHaveBeenCalled();
	});
});
