import {
	isShortAbilityKeyword,
	matchesAbilityNamePrefix,
	normalizeAbilityKeyword,
} from "../../../../shared/ability-search";
import type { AbilityItem, AbilityReviewFilter, AbilityScope } from "../types";
import { abilityCategoryKey, normalizeAbilityCategory } from "./ability-categories";
import { isMarketAbilityListed } from "./merge-ability-catalogs";

export interface AbilityCatalogQuery {
	scope: AbilityScope;
	keyword?: string;
	category?: string;
	types?: AbilityItem["type"][];
	reviewFilter?: AbilityReviewFilter;
	tag?: string;
	sourceIds?: string[];
	page: number;
	pageSize: number;
}

export interface AbilityCatalogPage {
	items: AbilityItem[];
	total: number;
	page: number;
	pageSize: number;
	pageCount: number;
}

/** 只使用不会随安装操作变化的字段排序，避免卡片在操作后跳位。 */
export function compareAbilities(a: AbilityItem, b: AbilityItem): number {
	if (a.downloadCount !== b.downloadCount) return b.downloadCount - a.downloadCount;
	const titleOrder = a.title.localeCompare(b.title);
	return titleOrder || a.id.localeCompare(b.id);
}

function sourceId(item: AbilityItem): string {
	return item.catalogSource.id;
}

/** 「公开」展示已列入市场的条目以及 567 Agent 内置能力。 */
export function isAbilityListedInDiscover(item: AbilityItem): boolean {
	return (item.fromMarket && (!item.market || isMarketAbilityListed(item.market))) || item.isBuiltin;
}

/** 更新分区只显示已安装且有新版本的实际能力，套装本身不参与操作。 */
export function isAbilityListedInUpdates(item: AbilityItem): boolean {
	return item.type !== "bundle" && item.installed && item.needsUpdate && !item.readonly;
}

export function matchesAbilityKeyword(item: AbilityItem, keyword: string): boolean {
	if (!keyword) return true;
	if (isShortAbilityKeyword(keyword)) {
		return [item.slug, item.title].some((text) => matchesAbilityNamePrefix(text, keyword));
	}
	return item.searchTerms.some((term) => term.toLowerCase().includes(keyword));
}

export function queryAbilityCatalog(items: AbilityItem[], query: AbilityCatalogQuery): AbilityCatalogPage {
	const page = Number.isInteger(query.page) && query.page > 0 ? query.page : 1;
	const pageSize = Number.isInteger(query.pageSize) && query.pageSize > 0 ? query.pageSize : 60;
	const filtered = filterAbilityCatalog(items, query).sort(compareAbilities);
	// 内置能力随 App 分发、数量有限，整组返回不参与分页：它们 downloadCount 为 0 会排在最后，
	// 若按扁平列表切片，「567 Agent 内置」分组只会出现零星几条，分组计数也跟着显示成已加载数。
	const builtin = filtered.filter((item) => item.isBuiltin);
	const paged = filtered.filter((item) => !item.isBuiltin);
	const total = filtered.length;
	return {
		items: [...paged.slice((page - 1) * pageSize, page * pageSize), ...builtin],
		total,
		page,
		pageSize,
		pageCount: Math.ceil(paged.length / pageSize),
	};
}

/** Facets use the same predicates as the page, without pagination or sorting. */
export function filterAbilityCatalog(
	items: AbilityItem[],
	query: Omit<AbilityCatalogQuery, "page" | "pageSize">,
): AbilityItem[] {
	const keyword = normalizeAbilityKeyword(query.keyword ?? "");
	const types = query.types ? new Set(query.types) : null;
	const sources = query.sourceIds ? new Set(query.sourceIds) : null;
	const isPublic = query.scope === "discover" || query.scope === "public";
	const isUpdates = query.scope === "updates";
	return items.filter(
		(item) =>
			(isUpdates ? isAbilityListedInUpdates(item) : isPublic ? isAbilityListedInDiscover(item) : item.installed) &&
			matchesAbilityKeyword(item, keyword) &&
			(!query.category || abilityCategoryKey(item) === normalizeAbilityCategory(query.category)) &&
			(!types || types.has(item.type)) &&
			(query.reviewFilter !== "unreviewed" || item.reviewStatus === "unreviewed") &&
			(!query.tag ||
				item.tags.some((tag) => tag.trim().toLocaleLowerCase() === query.tag?.trim().toLocaleLowerCase())) &&
			(!sources || sources.has(sourceId(item))),
	);
}
