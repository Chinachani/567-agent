import type { PriceTier } from "../../shared/account-center.js";

const columns = new Map<string, Exclude<keyof PriceTier, "label" | "limit">>([
	["p", "inputUsd"],
	["c", "outputUsd"],
	["cr", "cacheUsd"],
	["cc", "writeUsd"],
	["cc1h", "writeHourUsd"],
	["cc12h", "writeHalfDayUsd"],
	["img", "imageInputUsd"],
	["img_o", "imageOutputUsd"],
	["img_cr", "imageCacheUsd"],
	["ai", "audioInputUsd"],
	["ao", "audioOutputUsd"],
]);
const numeric = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
function price(text: string, ratio: number) {
	if (!numeric.test(text)) return;
	const value = Number(text) * ratio;
	if (Number.isFinite(value)) return value;
}
// Read only the site's literal unit prices. Expressions never execute in either process.
function readTier(body: string, ratio: number, byImage: boolean): PriceTier | undefined {
	const fixed = /^fixed\(\s*([^()\s]+)\s*\)$/.exec(body);
	if (fixed) {
		const amount = price(fixed[1], ratio);
		if (amount !== undefined) return byImage ? { imageUsd: amount } : { callUsd: amount };
		return;
	}
	if (byImage) return;
	const tier: PriceTier = {};
	for (const part of body.split(/(?<![eE])\+/)) {
		const pair = part.split("*").map((term) => term.trim());
		if (pair.length > 2) return;
		if (numeric.test(pair[0])) pair.reverse();
		const key = columns.get(pair[0]);
		const amount = price(pair[1] ?? "1", ratio);
		if (!key || amount === undefined || tier[key] !== undefined) return;
		tier[key] = amount;
	}
	return tier;
}

// Match delimiters outside quotes so nested request tests and time zones never
// become prices. Only return the numeric parts of a recognized price tree.
function topLevel(source: string, separator: string) {
	let depth = 0;
	let quote = "";
	let branches = 0;
	for (let i = 0; i < source.length; i++) {
		const ch = source[i];
		if (quote) {
			if (ch === "\\") i++;
			else if (ch === quote) quote = "";
		} else if (ch === '"' || ch === "'") quote = ch;
		else if (ch === "(") depth++;
		else if (ch === ")") {
			if (--depth < 0) return separator === ")" ? i : -1;
		} else if (!depth) {
			if (ch === separator && !branches) return i;
			if (ch === "?") branches++;
			if (ch === ":") branches--;
		}
	}
	return -1;
}
function unwrap(source: string) {
	let text = source.trim();
	for (let i = 0; i < 12 && text.startsWith("(") && topLevel(text.slice(1), ")") === text.length - 2; i++)
		text = text.slice(1, -1).trim();
	return text;
}
function branch(text: string) {
	const split = topLevel(text, "?");
	if (split < 1) return;
	const rest = text.slice(split + 1);
	const otherwise = topLevel(rest, ":");
	if (otherwise < 1) return;
	return {
		test: unwrap(text.slice(0, split)),
		yes: unwrap(rest.slice(0, otherwise)),
		no: unwrap(rest.slice(otherwise + 1)),
	};
}
export function priceTiers(expression: unknown, ratio: number) {
	if (typeof expression !== "string" || expression.length > 16384) return;
	const source = unwrap(expression.trim().replace(/^v1:\s*/, ""));
	const tiers: PriceTier[] = [];
	let conditional = false;
	function visit(text: string, depth: number, byImage: boolean): boolean {
		if (depth > 12 || tiers.length >= 32) return false;
		const choice = branch(text);
		if (choice) {
			if (/[;{}]|\btier\b/.test(choice.test)) return false;
			const limit = /^(len|p|c)\s*(<=|<|>=|>)\s*(\d{1,15})$/.exec(choice.test);
			const start = tiers.length;
			if (!visit(choice.yes, depth + 1, byImage)) return false;
			if (limit && tiers.length === start + 1) {
				const field = limit[1];
				if (field === "len" || field === "p" || field === "c")
					tiers[start].limit = { field, comparison: limit[2], tokens: Number(limit[3]) };
			}
			return visit(choice.no, depth + 1, byImage);
		}
		const product = topLevel(text, "*");
		if (product > 0) {
			const base = unwrap(text.slice(0, product));
			let rest = text.slice(product + 1);
			for (let i = 0; i < 8; i++) {
				const next = topLevel(rest, "*");
				const factor = unwrap(next === -1 ? rest : rest.slice(0, next));
				if (factor === "image_count" && !byImage) byImage = true;
				else {
					const rule = branch(factor);
					if (
						!rule ||
						/\btier\b|[;{}]/.test(rule.test) ||
						price(rule.yes, 1) === undefined ||
						price(rule.no, 1) === undefined
					)
						return false;
					conditional = true;
				}
				if (next === -1) return visit(base, depth + 1, byImage);
				rest = rest.slice(next + 1);
			}
			return false;
		}
		const match = /^tier\s*\(\s*(["'])([^"'\r\n]{0,96})\1\s*,\s*([\s\S]+)\)$/.exec(text);
		if (!match) return false;
		const body = unwrap(match[3]).replace(/\bmax\(\s*len\s*-\s*ai\s*,\s*0\s*\)/g, "p");
		const tier = readTier(body, ratio, byImage);
		if (!tier) return false;
		const label = match[2].trim();
		if (label && !["base", "request", "default"].includes(label)) tier.label = label;
		tiers.push(tier);
		return true;
	}
	if (!visit(source, 0, false)) return;
	return conditional ? { tiers, conditional: true } : { tiers };
}
