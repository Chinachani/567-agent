import type * as FileSystem from "node:fs/promises";
import { mkdir, rm } from "node:fs/promises";

import { basename, join } from "node:path";
import { CAPABILITY_ERROR_CODES, FOUNDATION_STORAGE_CAPABILITIES } from "@vetta-org/capability-sdk";
import AdmZip from "adm-zip";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { getDesktopCapabilityHost } from "../capabilities/capability-host.js";
import {
	applyPluginSetup,
	grantPluginPermissions,
	installPluginFromArchive,
	revokePluginPermissions,
	setPluginEnabled,
	uninstallPlugin,
} from "./plugin-catalog.js";
import { readPluginFile } from "./plugin-storage-service.js";

const state = vi.hoisted(() => ({
	root: `${process.cwd()}/.tmp-plugin-save-${crypto.randomUUID()}`,
	onHead: undefined as (() => void) | undefined,
	closeReleasedSessions: vi.fn(async () => {}),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
	const fs = await importOriginal<typeof FileSystem>();
	return {
		...fs,
		writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
			await fs.writeFile(...args);
			if (typeof args[0] === "string" && basename(args[0]).startsWith("HEAD.")) state.onHead?.();
		},
	};
});
vi.mock("@567agent/action-rpc", () => ({ getAgent567HomePath: () => state.root }));
vi.mock("electron", () => ({ app: { isPackaged: true }, webContents: { getAllWebContents: () => [] } }));
vi.mock("../logger.js", () => ({
	getAppLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../credentials/desktop-credential-vault.js", () => ({ getDesktopCredentialVault: () => ({}) }));
vi.mock("../browser-automation/index.js", () => ({
	getBrowserAutomationService: () => ({
		closeAll: vi.fn(),
		closeReleasedSessions: state.closeReleasedSessions,
		createSession: async () => ({
			id: "attached",
			source: "attach",
			profile: { type: "ephemeral" },
			headed: true,
			status: "ready",
			createdAt: 1,
		}),
	}),
}));
vi.mock("../capabilities/domain-providers.js", () => ({
	registerDesktopDomainProviders: () => ({ dispose: vi.fn() }),
}));
vi.mock("../cloud-bridge.js", () => ({}));
vi.mock("../filesystem/filesystem-service.js", () => ({}));
vi.mock("../themes/theme-data-store.js", () => ({}));
vi.mock("./plugin-network-electron-fetch.js", () => ({}));
vi.mock("./plugin-network-service.js", () => ({}));

const originalResourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");
beforeAll(async () => {
	await mkdir(join(state.root, "system-plugins"), { recursive: true });
	Object.defineProperty(process, "resourcesPath", { value: state.root, configurable: true });
});
afterEach(() => {
	vi.useRealTimers();
	state.onHead = undefined;
});
afterAll(async () => {
	getDesktopCapabilityHost().dispose();
	if (originalResourcesPath) Object.defineProperty(process, "resourcesPath", originalResourcesPath);
	else Reflect.deleteProperty(process, "resourcesPath");
	await rm(state.root, { recursive: true, force: true });
});

const adapter = () => getDesktopCapabilityHost().adapters.plugin;
async function installPackage(
	id: string,
	grantedPermissions: Array<"storage.read" | "storage.write" | "browser.read" | "browser.attach"> = [
		"storage.read",
		"storage.write",
	],
) {
	const zip = new AdmZip();
	zip.addFile(
		"plugin.json",
		Buffer.from(
			JSON.stringify({
				id,
				name: id,
				version: "1.0.0",
				pluginApiVersion: "^2.0.0",
				entry: "entry.js",
				moduleFederation: { remoteName: "demo", expose: "./plugin" },
				permissions: ["storage.read", "storage.write", "fs.read", "browser.read", "browser.attach"],
				browser: { allowedHosts: ["example.com"] },
			}),
		),
	);
	zip.addFile("entry.js", Buffer.from("throw Error('not loaded')"));
	await installPluginFromArchive(zip.toBuffer(), {
		source: "archive",
		enable: true,
		grantedPermissions: [...grantedPermissions, "fs.read"],
	});
}
async function install(id: string, grants?: Array<"storage.read" | "storage.write">) {
	await installPackage(id, grants);
	return adapter().openSession(id, "window:document");
}
function save(sessionId: string, data: string) {
	return adapter().commitStorage(sessionId, [{ type: "write", path: "state.json", data, encoding: "utf8" }]);
}
const revoked = expect.objectContaining({ code: CAPABILITY_ERROR_CODES.SESSION_REVOKED });
const denied = expect.objectContaining({ code: CAPABILITY_ERROR_CODES.ACCESS_DENIED });

it("detaches on setup save, keeps revoked grants out of the old activation and limits final storage", async () => {
	const id = "attach-setup";
	await installPackage(id, ["storage.write", "browser.read", "browser.attach"]);
	const session = adapter().openSession(id);
	const attached = await adapter().createBrowserSession(session, { source: "attach" });
	applyPluginSetup(id, { enabled: true, grantedPermissions: ["storage.write", "browser.read"], grantedCommands: [] });
	expect(state.closeReleasedSessions).toHaveBeenCalledWith(id, [attached.id]);
	grantPluginPermissions(id, ["browser.attach", "storage.read"]);
	expect(() => adapter().snapshotBrowser(session, attached.id, {})).toThrowError(denied);
	expect(() => adapter().createBrowserSession(session, { source: "attach" })).toThrowError(denied);
	setPluginEnabled(id, false);
	expect(() => adapter().getBrowserSession(session, attached.id)).toThrowError(denied);
	expect(() => adapter().listStorage(session)).toThrowError(denied);
	await save(session, "final");
	expect(await readPluginFile(id, "state.json", "utf8")).toBe("final");
	adapter().closeSession(session);
	expect(state.closeReleasedSessions).toHaveBeenCalledTimes(1);
});

it.each(["disable", "uninstall"])(
	"allows the old activation to save its own final revision after %s, then rejects it",
	async (operation) => {
		const session = await install(operation);
		await save(session, "before");
		const oldClient = adapter().client(session, {});
		if (operation === "disable") setPluginEnabled(operation, false);
		else uninstallPlugin(operation);
		expect(() => adapter().openSession(operation)).toThrowError(denied);
		expect(() => adapter().readFile(session, "example.txt")).toThrowError(denied);
		expect(() => adapter().pluginIdForSession(session)).toThrowError(denied);
		expect(() => adapter().putStorageBlobFromFile(session, {})).toThrowError(denied);
		await expect(
			oldClient.invoke(FOUNDATION_STORAGE_CAPABILITIES.LIST, { namespace: operation }),
		).rejects.toMatchObject(revoked);
		const cleanupClient = adapter().client(session, { storageFile: true, permission: "storage.read" });
		await expect(
			cleanupClient.invoke(FOUNDATION_STORAGE_CAPABILITIES.LIST, { namespace: "other" }),
		).rejects.toMatchObject({ code: CAPABILITY_ERROR_CODES.INVALID_CONSTRAINT });
		const revision = await save(session, "final");
		expect(await adapter().readStorageSnapshot(session, ["state.json"], "utf8")).toEqual({
			revision: revision.revision,
			files: { "state.json": "final" },
		});
		adapter().closeSession(session);
		expect(() => save(session, "late")).toThrowError(revoked);
		expect(await readPluginFile(operation, "state.json", "utf8")).toBe("final");
	},
);

it("intersects existing grants, current authorization and setup, even after revoke and regrant", async () => {
	const id = "partial";
	const session = await install(id, ["storage.read"]);
	applyPluginSetup(id, { enabled: false, grantedPermissions: ["storage.read", "storage.write"], grantedCommands: [] });
	expect(() => save(session, "hidden")).toThrowError(denied);
	await expect(adapter().listStorage(session)).resolves.toEqual([]);
	revokePluginPermissions(id, ["storage.read"]);
	grantPluginPermissions(id, ["storage.read"]);
	expect(() => adapter().listStorage(session)).toThrowError(revoked);
	const second = await install("revoke-setup");
	applyPluginSetup("revoke-setup", { enabled: false, grantedPermissions: ["storage.write"], grantedCommands: [] });
	expect(() => adapter().listStorage(second)).toThrowError(denied);
	await save(second, "write only");
});

it("retires cleanup synchronously on re-enable and same-version reinstall, before a replacement session opens", async () => {
	const session = await install("same-id");
	setPluginEnabled("same-id", false);
	setPluginEnabled("same-id", true);
	expect(() => save(session, "old")).toThrowError(revoked);
	const next = adapter().openSession("same-id");
	uninstallPlugin("same-id");
	await installPackage("same-id");
	expect(() => save(next, "old")).toThrowError(revoked);
	const replacement = adapter().openSession("same-id");
	await save(replacement, "new");
	expect(await readPluginFile("same-id", "state.json", "utf8")).toBe("new");
});

it("retires an active session when its package is replaced before a stop", async () => {
	const session = await install("replacement");
	await installPackage("replacement");
	setPluginEnabled("replacement", false);
	expect(() => save(session, "old")).toThrowError(revoked);
});

it("does not restore a revoked grant to an old activation when the user grants it again", async () => {
	const session = await install("regrant");
	revokePluginPermissions("regrant", ["storage.write"]);
	grantPluginPermissions("regrant", ["storage.write"]);
	setPluginEnabled("regrant", false);
	expect(() => save(session, "old")).toThrowError(denied);
	await expect(adapter().listStorage(session)).resolves.toEqual([]);
});

it("does not grant the final save to an activation with no storage grants", async () => {
	const session = await install("no-storage", []);
	setPluginEnabled("no-storage", false);
	expect(() => save(session, "blocked")).toThrowError(revoked);
	expect(() => adapter().listStorage(session)).toThrowError(revoked);
});

it("limits cleanup to five seconds without renewal on disable, permission edits or uninstall", async () => {
	const session = await install("deadline");
	vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
	setPluginEnabled("deadline", false);
	vi.advanceTimersByTime(4000);
	setPluginEnabled("deadline", false);
	revokePluginPermissions("deadline", ["storage.read"]);
	uninstallPlugin("deadline");
	await save(session, "last");
	vi.advanceTimersByTime(999);
	expect(adapter().pluginIdForSession(session, { storageFile: true, permission: "storage.write" })).toBe("deadline");
	vi.advanceTimersByTime(1);
	expect(() => save(session, "expired")).toThrowError(revoked);
	expect(await readPluginFile("deadline", "state.json", "utf8")).toBe("last");
});

it("rejects expired commits even before the timeout callback gets CPU time", async () => {
	const session = await install("clock");
	vi.useFakeTimers({ toFake: ["Date"] });
	await save(session, "prior");
	setPluginEnabled("clock", false);
	state.onHead = () => vi.setSystemTime(Date.now() + 5001);
	await expect(save(session, "expired")).rejects.toThrow();
	expect(() => save(session, "late")).toThrowError(revoked);
	expect(await readPluginFile("clock", "state.json", "utf8")).toBe("prior");
});

it.each(["close", "restart"])("aborts a pending final write on %s before publishing HEAD", async (action) => {
	const session = await install(action);
	await save(session, "prior");
	setPluginEnabled(action, false);
	state.onHead = () => {
		state.onHead = undefined;
		if (action === "close") adapter().closeSession(session);
		else setPluginEnabled(action, true);
	};
	await expect(save(session, "stale")).rejects.toThrow();
	expect(await readPluginFile(action, "state.json", "utf8")).toBe("prior");
	expect(() => save(session, "late")).toThrowError(revoked);
});

it("aborts a pending final write if the user revokes storage before HEAD is published", async () => {
	const id = "pending";
	const session = await install(id);
	await save(session, "original");
	setPluginEnabled(id, false);
	state.onHead = () => {
		state.onHead = undefined;
		revokePluginPermissions(id, ["storage.write"]);
	};
	await expect(save(session, "must not win")).rejects.toThrow();
	expect(await adapter().readStorageFile(session, "state.json", "utf8")).toBe("original");
	expect(() => save(session, "again")).toThrowError(denied);
});
