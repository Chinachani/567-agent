import { expect, it } from "vitest";
import { isMainWindowAppNavigation } from "./main-window-navigation.js";

it("keeps packaged navigation inside the configured renderer entry", () => {
	const renderer = "file:///C:/567%20Agent/resources/app.asar/renderer/index.html";
	expect(isMainWindowAppNavigation(`${renderer}#/settings/models`, renderer)).toBe(true);
	expect(isMainWindowAppNavigation(renderer.replace("index.html", "other.html"), renderer)).toBe(false);
	expect(isMainWindowAppNavigation(renderer.replace("file:///", "file://other-host/"), renderer)).toBe(false);
});

it("allows the development server origin, and blocks different origins and untrusted schemes", () => {
	const renderer = "http://localhost:5173/";
	expect(isMainWindowAppNavigation(`${renderer}settings/models`, renderer)).toBe(true);
	for (const url of [
		"http://localhost:5174/",
		"https://example.invalid/",
		"data:text/plain,test",
		"file:///index.html",
		"invalid",
	]) {
		expect(isMainWindowAppNavigation(url, renderer)).toBe(false);
	}
});
