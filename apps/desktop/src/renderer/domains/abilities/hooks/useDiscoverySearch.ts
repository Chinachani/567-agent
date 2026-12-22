import type { OpenMarketplaceDiscoverySearch, OpenMarketplaceSourceSnapshot } from "@preload/api";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { McpDiscoveryQuery } from "../../../../shared/mcp-discovery";

const PAGE_SIZE = 60;
type SourceResults = Record<string, OpenMarketplaceDiscoverySearch>;
type ResultPage = { offset: number; results: SourceResults };
type ResultState = ResultPage & { key: string; queryKey: string; cancelled: boolean; previous?: ResultPage };
const MAX_CACHED_RESULT_PAGES = 8;

/** Main owns scanning and paging; replace a complete page only after the requested page loads. */
export function useDiscoverySearch(
	snapshots: OpenMarketplaceSourceSnapshot[],
	query: Omit<McpDiscoveryQuery, "offset" | "limit">,
	enabled: boolean,
) {
	const sources = useMemo(
		() => snapshots.filter((snapshot) => snapshot.source.enabled && snapshot.discovery?.protocol === 2),
		[snapshots],
	);
	const sourceKey = sources.map(({ sourceId, marketplaceVersion, discovery }) => [
		sourceId,
		marketplaceVersion,
		discovery?.revision,
	]);
	const queryKey = JSON.stringify([sourceKey, query]);
	const [page, setPage] = useState({ queryKey, offset: 0 });
	const offset = page.queryKey === queryKey ? page.offset : 0;
	if (page.queryKey !== queryKey) setPage({ queryKey, offset });
	const [attempt, setAttempt] = useState(0);
	const key = `${queryKey}:${offset}:${attempt}`;
	const [state, setState] = useState<ResultState>({ key: "", queryKey: "", offset: 0, results: {}, cancelled: false });
	const pageCacheRef = useRef(new Map<string, Map<number, SourceResults>>());
	const cancelRef = useRef<() => void>(() => undefined);
	const sourceRef = useRef(sources);
	sourceRef.current = sources;
	const queryRef = useRef(query);
	queryRef.current = query;
	const stateRef = useRef(state);
	stateRef.current = state;

	const cacheCompletedPage = useCallback(
		(pageOffset: number, results: SourceResults): void => {
			let pages = pageCacheRef.current.get(queryKey);
			if (!pages) {
				pages = new Map<number, SourceResults>();
				pageCacheRef.current.set(queryKey, pages);
			}
			pages.delete(pageOffset);
			pages.set(pageOffset, results);
			while (pages.size > MAX_CACHED_RESULT_PAGES) {
				const oldest = pages.keys().next().value;
				if (oldest === undefined) break;
				pages.delete(oldest);
			}
		},
		[queryKey],
	);
	useEffect(() => {
		if (!enabled || !sourceRef.current.length) return;
		if (stateRef.current.key === key && completed(stateRef.current.results)) return;
		let active = true;
		const targets = sourceRef.current;
		const requestQuery = queryRef.current;
		const requests = targets.map((snapshot) => ({ snapshot, id: crypto.randomUUID() }));
		const initial: SourceResults = {};
		for (const { snapshot, id } of requests)
			initial[snapshot.sourceId] = {
				requestId: id,
				sourceId: snapshot.sourceId,
				abilities: [],
				progress: {
					revision: snapshot.discovery?.revision ?? "",
					version: snapshot.discovery?.version ?? "",
					matched: 0,
					scanned: 0,
					total: snapshot.discovery?.total ?? 0,
					running: true,
					complete: false,
					failures: [],
				},
			};
		setState((old) => ({
			key,
			queryKey,
			offset,
			results: initial,
			cancelled: false,
			previous: pageBefore(old, queryKey, offset),
		}));
		const accept = (result: OpenMarketplaceDiscoverySearch) => {
			if (
				!active ||
				!requests.some(({ id, snapshot }) => id === result.requestId && snapshot.sourceId === result.sourceId)
			)
				return;
			setState((old) => {
				if (old.key !== key) return old;
				if (result.progress.running && !old.results[result.sourceId]?.progress.running) return old;
				const results = { ...old.results, [result.sourceId]: result };
				if (completed(results)) cacheCompletedPage(offset, results);
				return { ...old, results, previous: completed(results) ? undefined : old.previous };
			});
		};
		const unsubscribe = window.agent567.abilities.onDiscoverySearchUpdated(accept);
		const cancel = () => {
			active = false;
			for (const { id } of requests) void window.agent567.abilities.cancelDiscoverySearch(id).catch(() => undefined);
		};
		cancelRef.current = () => {
			cancel();
			setState((old) =>
				old.key === key
					? {
							...old,
							cancelled: true,
							results: Object.fromEntries(
								Object.entries(old.results).map(([source, result]) => [
									source,
									{ ...result, progress: { ...result.progress, running: false, complete: false } },
								]),
							),
						}
					: old,
			);
		};
		void (async () => {
			await waitForCommittedPaint();
			if (!active) return;
			await Promise.all(
				requests.map(async ({ snapshot, id }) => {
					try {
						accept(
							await window.agent567.abilities.searchDiscovery(id, snapshot.sourceId, {
								...requestQuery,
								offset,
								limit: PAGE_SIZE,
							}),
						);
					} catch {
						if (!active) return;
						setState((old) => {
							if (old.key !== key) return old;
							const previous = old.results[snapshot.sourceId];
							return {
								...old,
								results: {
									...old.results,
									[snapshot.sourceId]: {
										...previous,
										progress: {
											...previous.progress,
											running: false,
											complete: false,
											failures: [...previous.progress.failures, { path: "query", code: "network" }],
										},
									},
								},
							};
						});
					}
				}),
			);
		})();
		return () => {
			cancel();
			unsubscribe();
			cancelRef.current = () => undefined;
		};
	}, [cacheCompletedPage, key, queryKey, enabled, offset]);
	const current = state.key === key && enabled;
	const running =
		enabled &&
		sources.length > 0 &&
		(!current || Object.values(state.results).some((result) => result.progress.running));
	const previous = enabled ? (current ? state.previous : pageBefore(state, queryKey, offset)) : undefined;
	const visibleResults = previous?.results ?? (current ? state.results : undefined);
	const results = useMemo(() => (visibleResults ? Object.values(visibleResults) : []), [visibleResults]);
	const visibleOffset = previous?.offset ?? offset;
	const goTo = (targetOffset: number) => {
		if (targetOffset === offset && current && !completed(state.results)) {
			setAttempt((value) => value + 1);
		} else {
			setPage({ queryKey, offset: targetOffset });
			const cached = pageCacheRef.current.get(queryKey)?.get(targetOffset);
			if (cached) {
				setState({
					key: `${queryKey}:${targetOffset}:${attempt}`,
					queryKey,
					offset: targetOffset,
					results: cached,
					cancelled: false,
				});
			}
		}
	};
	return {
		sources,
		results,
		pageNumber: visibleOffset / PAGE_SIZE + 1,
		requestedPage: previous ? offset / PAGE_SIZE + 1 : undefined,
		running,
		complete: current && !running && completed(state.results),
		cancelled: current && state.cancelled,
		matched: results.reduce((sum, result) => sum + result.progress.matched, 0),
		scanned: results.reduce((sum, result) => sum + result.progress.scanned, 0),
		total: results.reduce((sum, result) => sum + result.progress.total, 0),
		hasNext: results.some((result) => result.progress.matched > visibleOffset + PAGE_SIZE),
		previous: () => goTo(Math.max(0, visibleOffset - PAGE_SIZE)),
		next: () => goTo(visibleOffset + PAGE_SIZE),
		cancel: () => cancelRef.current(),
		retry: () => setAttempt((value) => value + 1),
	};
}

function pageBefore(state: ResultState, queryKey: string, offset: number): ResultPage | undefined {
	if (state.queryKey !== queryKey) return undefined;
	if (state.offset !== offset && completed(state.results)) {
		return { offset: state.offset, results: state.results };
	}
	return state.previous?.offset !== offset ? state.previous : undefined;
}

function completed(results: SourceResults): boolean {
	const entries = Object.values(results);
	return entries.length > 0 && entries.every((result) => result.progress.complete);
}
