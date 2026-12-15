import { describe, expect, it } from "vitest";
import { parseVettaNpmPluginPackage } from "../src/npm-package.js";

const validPackage = {
	name: "@example/vetta-plugin-demo",
	version: "1.2.3",
	vetta: {
		schemaVersion: 1,
		type: "desktop-plugin",
		pluginId: "demo",
		archive: "release/567-plugin.567plugin",
	},
};

describe("parseVettaNpmPluginPackage", () => {
	it("parses a valid npm plugin distribution envelope", () => {
		expect(parseVettaNpmPluginPackage(validPackage)).toEqual(validPackage);
	});

	it("validates 567 metadata with the same path policy and rejects ambiguous declarations", () => {
		const { vetta: agent567, ...identity } = validPackage;
		expect(parseVettaNpmPluginPackage({ ...identity, agent567 })).toEqual(validPackage);
		expect(() => parseVettaNpmPluginPackage({ ...validPackage, agent567 })).toThrow("only one");
		expect(() => parseVettaNpmPluginPackage({ ...identity, agent567: { ...agent567, archive: "../x.567plugin" } }))
			.toThrow("npm archive");
	});

	it.each([
		["release/vetta-plugin.vettapkg", "release/vetta-plugin.vettapkg"],
		["release/vetta-plugin.zip", "release/vetta-plugin.zip"],
		["./artifacts\\demo-1.2.3.567plugin", "artifacts/demo-1.2.3.567plugin"],
	])("preserves published archive locations including %s", (archive, normalized) => {
		const parsed = parseVettaNpmPluginPackage({ ...validPackage, vetta: { ...validPackage.vetta, archive } });
		expect(parsed.vetta.archive).toBe(normalized);
	});

	it.each([
		"../plugin.zip",
		"release/../release/567-plugin.567plugin",
		"release\\..\\plugin.vettapkg",
		"/release/567-plugin.567plugin",
		"\\release\\567-plugin.567plugin",
		"\\\\server\\share\\plugin.vettapkg",
		"./C:/release/demo.zip",
		"release/demo:stream.567plugin",
		"release/demo\0.zip",
		"release/567-plugin.567plugin.js",
		"package.json",
	])("rejects unsafe or unsupported npm archives: %s", (archive) => {
		expect(() =>
			parseVettaNpmPluginPackage({
				...validPackage,
				vetta: { ...validPackage.vetta, archive },
			}),
		).toThrow("npm archive");
	});

	it("rejects unsupported metadata versions and extra fields", () => {
		expect(() =>
			parseVettaNpmPluginPackage({
				...validPackage,
				vetta: { ...validPackage.vetta, schemaVersion: 2 },
			}),
		).toThrow("schema version 1");
		expect(() =>
			parseVettaNpmPluginPackage({
				...validPackage,
				vetta: { ...validPackage.vetta, unexpected: true },
			}),
		).toThrow("schema version 1");
	});
});
