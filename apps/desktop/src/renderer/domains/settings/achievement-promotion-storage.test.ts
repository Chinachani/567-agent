// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { detectAchievementPromotion } from "./achievement-promotion-storage";
import { ACHIEVEMENTS } from "./achievements";

afterEach(() => localStorage.clear());

it("migrates only the requested achievement set and preserves promotion detection", () => {
	localStorage.setItem("vetta-achievement-highest-seen:classic", ACHIEVEMENTS[0].id);
	localStorage.setItem("vetta-achievement-highest-seen:other", "untouched");
	expect(detectAchievementPromotion("classic", ACHIEVEMENTS, 1)).toBe(ACHIEVEMENTS[1].id);
	expect(localStorage.getItem("agent567-achievement-highest-seen:classic")).toBe(ACHIEVEMENTS[1].id);
	expect(localStorage.getItem("vetta-achievement-highest-seen:classic")).toBeNull();
	expect(localStorage.getItem("vetta-achievement-highest-seen:other")).toBe("untouched");
});
