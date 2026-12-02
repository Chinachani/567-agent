import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgent567HomePath } from "@567agent/action-rpc";
import { atomicWriteJSONAsync } from "@567agent/toolkit/atomic-write";
import { net } from "electron";
import { parseModelContext } from "../../shared/model-context.js";
import { getModelContextReference } from "../../shared/model-context-reference.js";
import { combineModelMetadata } from "./model-context-metadata.js";
import type { ModelDefinition } from "./model-settings-service.js";
import { parseProviderReasoning } from "./parse-provider-models.js";

const ROOT = "https://basellm.github.io/llm-metadata/api/i18n/zh";
const MODELS_URL = `${ROOT}/newapi/models.json`;
const VENDORS_URL = `${ROOT}/newapi/vendors.json`;
const DETAILS_URL = `${ROOT}/all.json`;
const REFRESH_MS = 12 * 60 * 60_000;
const RETRY_MS = 60_000;

interface CatalogModel {
	readonly metadata: ModelDefinition;
	readonly vendorIcon?: string;
}

type Catalog = ReadonlyMap<string, CatalogModel>;
type Row = Record<string, unknown>;
type CatalogResult = { catalog: Catalog; success: boolean };

function object(value: unknown): Row {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}

function text(value: unknown, limit = 256): string | undefined {
	return typeof value === "string" && value.length <= limit ? value.trim() || undefined : undefined;
}

function rows(value: unknown): Row[] {
	const payload = object(value);
	return payload.success === true && Array.isArray(payload.data) ? payload.data.slice(0, 5000).map(object) : [];
}

function modalities(value: unknown): string[] | undefined {
	return Array.isArray(value) && value.length > 0 && value.length <= 16 && value.every((item) => text(item, 32))
		? value
		: undefined;
}

function hasCatalogFeeds({ models, details }: Row): boolean {
	return (
		rows(models).length > 0 &&
		Object.values(object(details)).some((provider) => Object.keys(object(object(provider).models)).length > 0)
	);
}

export function buildApi567ModelCatalog(models: unknown, vendors: unknown, details: unknown): Catalog {
	const vendorIcons = new Map(
		rows(vendors).flatMap((vendor) => {
			const name = text(vendor.name);
			return name && vendor.status === 1 ? [[name, text(vendor.icon)] as const] : [];
		}),
	);
	const detailsById = new Map<string, Array<{ vendor?: string; raw: Row }>>();
	const qualifiedDetails = new Map<string, { vendor?: string; raw: Row }>();
	for (const [providerId, value] of Object.entries(object(details))) {
		const provider = object(value);
		for (const [id, raw] of Object.entries(object(provider.models))) {
			const model = object(raw);
			if (model.status === "deprecated") continue;
			const entry = { vendor: text(provider.name), raw: model };
			const entries = detailsById.get(id) ?? [];
			entries.push(entry);
			detailsById.set(id, entries);
			qualifiedDetails.set(`${providerId}/${id}`, entry);
		}
	}
	const catalog = new Map<string, CatalogModel>();
	const listed = new Map(
		rows(models).flatMap((row) => {
			const id = text(row.model_name, 1024);
			return id && row.status === 1 && row.name_rule === 0 ? [[id, row] as const] : [];
		}),
	);
	for (const id of new Set([...listed.keys(), ...detailsById.keys(), ...qualifiedDetails.keys()])) {
		const row = listed.get(id);
		const vendor = text(row?.vendor_name);
		const qualified = qualifiedDetails.get(id);
		const matches = detailsById.get(id) ?? (qualified ? [qualified] : []);
		const named = vendor ? matches.filter((entry) => entry.vendor === vendor) : [];
		const match = named.length === 1 ? named[0] : matches.length === 1 && !vendor ? matches[0] : undefined;
		const raw = match?.raw;
		const limits = parseModelContext(raw);
		const io = object(raw?.modalities);
		const reasoning = parseProviderReasoning(raw);
		const taggedReasoning = text(row?.tags, 1024)
			?.split(/[,，]/u)
			.some((tag) => tag.trim() === "推理");
		catalog.set(id, {
			metadata: {
				id,
				name: text(raw?.name),
				input: modalities(io.input),
				output: modalities(io.output),
				...limits,
				contextWindowSource: limits.contextWindow === undefined ? "unknown" : "catalog",
				...reasoning,
				reasoning: reasoning.reasoning ?? (taggedReasoning ? true : undefined),
			},
			vendorIcon: vendorIcons.get(vendor ?? match?.vendor ?? ""),
		});
	}
	return catalog;
}

let cached: CatalogResult = { catalog: new Map(), success: false };
let refreshAfter = 0;
let pending: Promise<CatalogResult> | undefined;
let readCache: Promise<void> | undefined;
let lastVendors: unknown;

async function readCatalogJson(url: string): Promise<unknown> {
	const response = await net.fetch(url, {
		credentials: "omit",
		redirect: "error",
		signal: AbortSignal.timeout(5000),
		headers: { Accept: "application/json" },
	});
	if (!response.ok) throw new Error(`BaseLLM metadata HTTP ${response.status}`);
	return response.json();
}

export async function loadApi567ModelCatalog(force = false): Promise<CatalogResult> {
	const cachePath = join(getAgent567HomePath(), "agent", "api567-model-metadata.json");
	readCache ??= readFile(cachePath, "utf8")
		.then((raw) => {
			const saved = object(JSON.parse(raw));
			if (!hasCatalogFeeds(saved)) return;
			lastVendors = saved.vendors;
			cached = { catalog: buildApi567ModelCatalog(saved.models, saved.vendors, saved.details), success: true };
			if (typeof saved.fetchedAt === "number" && saved.fetchedAt <= Date.now())
				refreshAfter = saved.fetchedAt + REFRESH_MS;
		})
		.catch(() => undefined);
	await readCache;
	if (!force && Date.now() < refreshAfter) return cached;
	pending ??= (async () => {
		try {
			const feeds = await Promise.allSettled([MODELS_URL, VENDORS_URL, DETAILS_URL].map(readCatalogJson));
			const [models, vendorsFeed, details] = feeds.map((feed) =>
				feed.status === "fulfilled" ? feed.value : undefined,
			);
			if (!hasCatalogFeeds({ models, details })) throw new Error("Incomplete BaseLLM model catalog");
			if (rows(vendorsFeed).length) lastVendors = vendorsFeed;
			const vendors = lastVendors;
			const fetchedAt = Date.now();
			const catalog = buildApi567ModelCatalog(models, vendors, details);
			cached = { catalog, success: true };
			refreshAfter = fetchedAt + REFRESH_MS;
			await atomicWriteJSONAsync(cachePath, { fetchedAt, models, vendors, details }).catch(() => undefined);
		} catch {
			cached = { ...cached, success: false };
			refreshAfter = Date.now() + RETRY_MS;
		}
		return cached;
	})().finally(() => {
		pending = undefined;
	});
	return pending;
}

function lookup(catalog: Catalog, model: ModelDefinition): CatalogModel | undefined {
	return catalog.get(model.id) ?? (model.modelId ? catalog.get(model.modelId) : undefined);
}

export function enrichApi567Model(model: ModelDefinition, catalog: Catalog): ModelDefinition {
	const id = model.modelId ?? model.id;
	const bundled = getModelContextReference(id);
	const capabilities = bundled?.capabilities;
	const fallback: ModelDefinition = {
		id,
		reasoning: capabilities?.reasoning,
		reasoningLevels: capabilities?.reasoningOptions?.find((option) => option.type === "effort")?.values?.slice(),
		input: capabilities?.input?.slice(),
		output: capabilities?.output?.slice(),
		maxTokens: bundled?.maxOutputTokens,
		contextWindow: bundled?.capacity ?? undefined,
		contextWindowSource: bundled?.capacity ? "catalog" : "unknown",
	};
	const publicModel = lookup(catalog, model)?.metadata;
	return combineModelMetadata(model, publicModel ? combineModelMetadata(publicModel, fallback) : fallback);
}

const VENDOR_ICONS = new Map([
	["OpenAI", "openai"],
	["Claude.Color", "claude"],
	["Gemini.Color", "gemini"],
	["DeepSeek.Color", "deepseek"],
	["XAI", "grok"],
	["Qwen.Color", "qwen"],
	["ZAI", "zai"],
	["Moonshot", "kimi"],
]);

export function api567CatalogGroupIcon(catalog: Catalog, models: readonly ModelDefinition[]): string | undefined {
	const icons = new Set(
		models.map((model) => {
			const icon = lookup(catalog, model)?.vendorIcon;
			return icon ? VENDOR_ICONS.get(icon) : undefined;
		}),
	);
	return icons.size === 1 ? icons.values().next().value : undefined;
}
