// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useChatExportHostModel } from "../hooks/useChatExportHostModel";
import { buildChatHtmlDocument } from "./chat-html-export";

describe("chat HTML export", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		Reflect.deleteProperty(document, "fonts");
	});

	it("shows the current app brand when a user exports a conversation", async () => {
		initI18n();
		await i18n.changeLanguage("en");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({ ok: false })),
		);
		const conversation = document.createElement("main");
		conversation.textContent = "A saved conversation";

		const html = await buildChatHtmlDocument(conversation, "My session");
		const exported = new DOMParser().parseFromString(html, "text/html");

		expect(exported.title).toBe("My session");
		expect(exported.querySelector("[data-share-nav]")?.textContent).toContain("567 Agent");
		expect(html).not.toContain("vetta-share-nav");
		expect(exported.querySelector("main")?.textContent).toBe("A saved conversation");
	});

	it("shows the save failure in the selected language without exposing the IPC channel", async () => {
		initI18n();
		await i18n.changeLanguage("en");
		const error = new Error("Error invoking remote method 'vetta:dialog:save-html': Error: Disk full");
		vi.stubGlobal("agent567", { dialog: { saveHtml: vi.fn().mockRejectedValue(error) } });
		vi.stubGlobal("fetch", async () => ({ ok: false }));
		vi.stubGlobal("alert", vi.fn());
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		Object.defineProperty(document, "fonts", { configurable: true, value: { ready: Promise.resolve() } });
		const onFinished = vi.fn();
		const { result } = renderHook(() => useChatExportHostModel({ messages: [], title: "Notes", onFinished }));
		result.current.rootRef.current = document.createElement("div");
		await waitFor(() => expect(onFinished).toHaveBeenCalledOnce());
		expect(log).toHaveBeenCalledWith("[ChatExport] export failed", "Disk full");
		expect(window.alert).toHaveBeenCalledWith("Export failed\nDisk full");
	});

	it.each([
		["en", "  ", "567 Agent Session.html", "567 Agent Session"],
		["zh", "", "567 Agent 会话.html", "567 Agent 会话"],
		["en", "A/B: <notes>", "A_B_ _notes_.html", "A/B: <notes>"],
	])("saves a %s conversation titled '%s' as %s", async (language, title, filename, expectedTitle) => {
		initI18n();
		await i18n.changeLanguage(language);
		const saveHtml = vi.fn(async (_name: string, _html: string) => ({ saved: true }));
		vi.stubGlobal("agent567", { dialog: { saveHtml } });
		vi.stubGlobal("fetch", async () => ({ ok: false }));
		Object.defineProperty(document, "fonts", { configurable: true, value: { ready: Promise.resolve() } });
		const onFinished = vi.fn();
		const { result, unmount } = renderHook(() => useChatExportHostModel({ messages: [], title, onFinished }));
		result.current.rootRef.current = document.createElement("div");
		await waitFor(() => expect(onFinished).toHaveBeenCalledOnce());
		expect(saveHtml).toHaveBeenCalledWith(filename, expect.any(String));
		const html = saveHtml.mock.calls[0][1];
		const exported = new DOMParser().parseFromString(html, "text/html");
		expect(exported.title).toBe(expectedTitle);
		expect(exported.documentElement.lang).toBe(language === "en" ? "en" : "zh-CN");
		unmount();
	});
});
