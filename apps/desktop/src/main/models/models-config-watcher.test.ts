import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteFile } from "@567agent/toolkit/atomic-write";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ModelsConfig, readModelsConfigFileSync } from "./model-settings-service.js";
import { changedProviderIds, ModelsConfigWatcher } from "./models-config-watcher.js";

describe("changedProviderIds", () => {
	it("lists added, removed and changed providers while ignoring object key order", () => {
		const before: ModelsConfig = {
			providers: {
				openai: { baseUrl: "https://api.openai.com/v1", api: "openai-responses" },
				kimi: { baseUrl: "https://api.moonshot.ai/v1" },
			},
		};
		const after: ModelsConfig = {
			providers: {
				openai: { api: "openai-responses", baseUrl: "https://api.openai.com/v1" },
				magpie: { baseUrl: "http://127.0.0.1:3425/v1", displayName: "Magpie" },
			},
		};
		expect(changedProviderIds(before, after).sort()).toEqual(["kimi", "magpie"]);
	});
});

describe("ModelsConfigWatcher", () => {
	let directory: string;

	beforeEach(() => {
		// Windows fs.watch needs the long spelling when processing rename events.
		directory = mkdtempSync(join(realpathSync.native(tmpdir()), "models-config-watcher-"));
	});

	afterEach(() => {
		rmSync(directory, { recursive: true, force: true });
	});

	it("watches an atomically replaced file and merges rapid writes into one reload", async () => {
		const path = join(directory, "models.json");
		const onExternalChange = vi.fn();
		atomicWriteFile(path, JSON.stringify({ providers: { kimi: {} } }));
		const watcher = new ModelsConfigWatcher(path, () => readModelsConfigFileSync(path), onExternalChange);
		watcher.start();
		try {
			atomicWriteFile(path, JSON.stringify({ providers: {} }));
			atomicWriteFile(path, JSON.stringify({ providers: { kimi: {} } }));
			atomicWriteFile(path, JSON.stringify({ providers: { kimi: {}, magpie: { displayName: "Magpie" } } }));
			await vi.waitFor(() => expect(onExternalChange).toHaveBeenCalledOnce(), { timeout: 2_000 });
			expect(onExternalChange).toHaveBeenCalledWith(["magpie"]);
		} finally {
			watcher.stop();
		}
	});

	it("does not treat an app write as external after noteWritten", async () => {
		const path = join(directory, "models.json");
		const config: ModelsConfig = { providers: { kimi: { baseUrl: "https://api.moonshot.ai/v1" } } };
		const onExternalChange = vi.fn();
		const watcher = new ModelsConfigWatcher(path, () => config, onExternalChange);
		watcher.noteWritten(config);
		watcher.check();
		expect(onExternalChange).not.toHaveBeenCalled();
	});

	it("skips incomplete and structurally invalid edits, then detects a default-model-only change", () => {
		const path = join(directory, "models.json");
		const onExternalChange = vi.fn();
		const config = { providers: { kimi: {} }, defaultModel: "kimi/initial" };
		atomicWriteFile(path, JSON.stringify(config));
		const watcher = new ModelsConfigWatcher(path, () => readModelsConfigFileSync(path), onExternalChange);
		for (const partial of ['{"providers":', "null", '{"providers":{"kimi":null}}']) {
			atomicWriteFile(path, partial);
			watcher.check();
		}
		expect(onExternalChange).not.toHaveBeenCalled();
		atomicWriteFile(path, JSON.stringify({ ...config, defaultModel: "kimi/next" }));
		watcher.check();
		expect(onExternalChange).toHaveBeenCalledExactlyOnceWith([]);
	});
});
