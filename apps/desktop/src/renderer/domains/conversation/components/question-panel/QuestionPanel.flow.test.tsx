// @vitest-environment jsdom
import { initI18n, i18n } from "@shared/i18n";
import { pendingQuestionsAtom } from "@shared/store/atoms";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider, createStore } from "jotai";
import { beforeAll, afterEach, expect, it, vi } from "vitest";
import { QuestionPanel } from "../QuestionPanel";

beforeAll(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});
const pending = {
	sessionId: "s",
	requestId: "req",
	questions: [
		{ header: "Place", question: "Where?", options: [{ label: "Local", description: "" }] },
		{ header: "Extras", question: "Include?", multiSelect: true, options: [{ label: "Docs", description: "" }] },
	],
};
function setup() {
	const respond = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("agent567", { session: { respondToQuestion: respond } });
	const store = createStore();
	store.set(pendingQuestionsAtom, { s: pending });
	const user = userEvent.setup();
	const view = render(
		<Provider store={store}>
			<QuestionPanel pending={pending} />
		</Provider>,
	);
	return { store, respond, user, view };
}
it("keeps answers across steps and a failed response, then submits the ordered answers once", async () => {
	const { user, store, respond } = setup();
	await user.click(screen.getByText("Local"));
	await user.click(screen.getByText("下一步"));
	await user.click(screen.getByText("Docs"));
	await user.click(screen.getByText("其它（自定义输入）"));
	await user.type(screen.getByRole("textbox"), "guide");
	await user.click(screen.getByText("上一题"));
	expect(screen.getByRole("button", { name: "Local" }).getAttribute("aria-pressed")).toBe("true");
	await user.click(screen.getByText("下一步"));
	expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("guide");
	respond.mockRejectedValueOnce(new Error("offline"));
	await user.click(screen.getByText("提交"));
	expect(await screen.findByRole("alert")).toBeTruthy();
	expect(store.get(pendingQuestionsAtom).s).toBe(pending);
	await user.click(screen.getByText("提交"));
	await waitFor(() => expect(store.get(pendingQuestionsAtom).s).toBeUndefined());
	expect(respond).toHaveBeenLastCalledWith("req", {
		cancelled: false,
		answers: [
			{ question: "Where?", answers: ["Local"] },
			{ question: "Include?", answers: ["Docs", "guide"] },
		],
	});
});

it("routes skipped questions back to the missing answer and resets drafts on a different request", async () => {
	const { user, view, store, respond } = setup();
	await user.click(screen.getByText("Extras"));
	await user.click(screen.getByText("Docs"));
	await user.click(screen.getByText("前往未答题"));
	expect(screen.getByText("Where?")).toBeTruthy();
	await user.click(screen.getByText("Local"));
	const next = { ...pending, requestId: "new" };
	view.rerender(
		<Provider store={store}>
			<QuestionPanel pending={next} />
		</Provider>,
	);
	expect(screen.getByRole("button", { name: "Local" }).getAttribute("aria-pressed")).toBe("false");
	expect(respond).not.toHaveBeenCalled();
});

it("keeps a newer request when a previous cancellation completes late", async () => {
	const { user, store, respond } = setup();
	let complete!: () => void;
	const pendingResponse = new Promise<void>((resolve) => {
		complete = resolve;
	});
	respond.mockReturnValueOnce(pendingResponse);
	await user.click(screen.getByText("取消"));
	expect(respond).toHaveBeenCalledWith("req", { cancelled: true, answers: [] });
	const next = { ...pending, requestId: "next" };
	store.set(pendingQuestionsAtom, { s: next });
	complete();
	await pendingResponse;
	expect(store.get(pendingQuestionsAtom).s).toBe(next);
});
