// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { usePluginFilePreviewModel } from "./usePluginFilePreviewModel";

describe("plugin preview media URLs", () => {
	it("encodes the full path and media kind for a local video", () => {
		const path = "/project/demo #1 & 2.webm";
		const { result } = renderHook(() => usePluginFilePreviewModel({ name: "demo.webm", path }, "webm", () => null));
		const url = new URL(result.current.file.getUrl({ mediaKind: "video" }));
		expect(url.href).toMatch(/^agent567-media:\/\/local\/stream\?/);
		expect(url.searchParams.get("path")).toBe(path);
		expect(url.searchParams.get("kind")).toBe("video");
	});

	it("passes through an existing media reference without rewriting its query", () => {
		const url = "vetta-media://local/stream?token=opaque%2Bvalue";
		const { result } = renderHook(() => usePluginFilePreviewModel({ name: "demo.png", url }, "png", () => null));
		expect(result.current.file.getUrl()).toBe(url);
	});
});
