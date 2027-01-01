import { expect, it } from "vitest";
import { normalizeScreenElements, parseElementSnapshot } from "./screen-elements.js";

const display = { x: 100, y: 50, width: 800, height: 500 };

it("distinguishes an empty scan from absent or incomplete data and deduplicates matching controls", () => {
	const button = { role: "button", name: "Next", x: 100, y: 60, width: 30, height: 40 };
	expect(parseElementSnapshot({ elements: [], complete: true }, display)).toEqual({ elements: [], complete: true });
	for (const raw of [null, [], { elements: [] }, { elements: [{}], complete: true }])
		expect(parseElementSnapshot(raw, display)).toBeUndefined();
	const snapshot = parseElementSnapshot(
		{ elements: [button, button, { ...button, x: 300 }], complete: false },
		display,
		"Next",
	);
	expect(snapshot?.elements).toHaveLength(2);
	expect(snapshot?.complete).toBe(false);
});

it("filters by accessible text and converts screen bounds to primary-display coordinates", () => {
	const elements = normalizeScreenElements(
		[
			{ role: "Button", name: "Continue", x: 300, y: 150, width: 160, height: 50 },
			{ role: "Edit", name: "Password", x: 0, y: 0, width: 80, height: 20 },
			{ role: "Button", name: "Outside", x: 1200, y: 100, width: 40, height: 40 },
		],
		display,
		"continue",
	);
	expect(elements).toEqual([{ role: "Button", name: "Continue", x: 0.25, y: 0.2, width: 0.2, height: 0.1 }]);
});

it("rejects malformed or oversized accessibility data", () => {
	expect(normalizeScreenElements({ role: "button" }, display, undefined)).toEqual([]);
	expect(
		normalizeScreenElements(
			Array.from({ length: 161 }, (_, index) => ({
				role: "button",
				name: String(index),
				x: 100,
				y: 50,
				width: 10,
				height: 10,
			})),
			display,
			undefined,
		),
	).toEqual([]);
});
