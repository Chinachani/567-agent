import { DiscoveryFiltersView, DiscoverySearchStatusView, FilterSelectField } from "@vetta-org/theme-ui/skills";
import { WorkspacePageHeader } from "@vetta-org/theme-ui/shared";
import { SegmentedControl } from "@vetta-org/theme-ui/shared";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@vetta-org/ui";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CapabilitiesTour } from "@shared/tour";
import { SettingsAiAssist } from "../../settings/ai-assist";
import { resolveCategoryLabel } from "../lib/ability-presentation";
import {
	ABILITY_CATEGORY_CONNECTORS,
	ABILITY_CATEGORY_UNCATEGORIZED,
	ABILITY_CATEGORY_VETTA_BUILTIN,
	ENABLE_ABILITY_CATEGORIES,
	type AbilitiesModel,
	type AbilityScope,
	type McpAbility,
} from "../types";
import { AbilitiesBanner } from "./AbilitiesBanner";
import { AbilityCard, type AbilityCardActions } from "./AbilityCard";
import { AbilityMcpDialogs } from "./AbilityMcpDialogs";
import { GitHubInstallDialog, githubUpdateAddress } from "./GitHubInstallDialog";
import { MakePluginDialog } from "./MakePluginDialog";
import { AddAbilityMenu } from "./AddAbilityMenu";
import { MarketplaceSourcesDialog } from "./MarketplaceSourcesDialog";
import { UnreviewedMcpPromptDialog } from "./UnreviewedMcpPromptDialog";

const ABILITIES_PAGE_CONTENT = "mx-auto w-full min-w-0 max-w-7xl px-[clamp(1rem,4%,2rem)]";
const ABILITY_CARD_GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-3";

export interface AbilitiesPageViewProps {
	model: AbilitiesModel;
	/** 是否按分类展示；缺省由代码级常量 ENABLE_ABILITY_CATEGORIES 控制。 */
	categorized?: boolean;
}

export function AbilitiesPageView({
	model,
	categorized = ENABLE_ABILITY_CATEGORIES,
}: AbilitiesPageViewProps): JSX.Element {
	const { t, i18n } = useTranslation("abilities");
	const { discovery } = model;
	const isPublic = model.scope === "discover" || model.scope === "public";
	const isUpdates = model.scope === "updates";
	const bulkRunning = model.bulkUpdate?.phase === "running";
	const bulkPaused = model.bulkUpdate?.phase === "paused";
	const skillFileInputRef = useRef<HTMLInputElement>(null);
	const pluginFileInputRef = useRef<HTMLInputElement>(null);
	const [github, setGithub] = useState<string>();
	const [maker, setMaker] = useState<string>();
	const updateAddresses = useMemo(
		() => [
			...new Set(
				model.allItems.flatMap((item) => (item.repositoryOrigin ? [githubUpdateAddress(item.repositoryOrigin)] : [])),
			),
		],
		[model.allItems],
	);
	const updatesEmptyTitle = model.refreshing
		? t("updates.checking")
		: model.loadError
			? t("updates.incomplete")
			: t(updateAddresses.length ? "github.noMarketUpdates" : "empty.updates");
	const [sourcesDialogOpen, setSourcesDialogOpen] = useState(false);
	const [filtersOpen, setFiltersOpen] = useState(false);
	const [unreviewedMcp, setUnreviewedMcp] = useState<McpAbility | null>(null);
	// Cards receive stable actions; handlers always use the last committed model.
	const modelRef = useRef(model);
	useLayoutEffect(() => {
		modelRef.current = model;
	}, [model]);
	const cardActions = useMemo<AbilityCardActions>(
		() => ({
			install: (item) => modelRef.current.install(item),
			uninstall: (item) => modelRef.current.uninstall(item),
			toggle: (item) => modelRef.current.toggle(item),
			reloadPlugin: (item) => modelRef.current.reloadPlugin(item),
			setup: (item) => modelRef.current.setup(item),
			configure: (item) => modelRef.current.configure(item),
			edit: (item) => modelRef.current.edit(item),
			revokeAuthorization: (item) => modelRef.current.revokeAuthorization(item),
		}),
		[],
	);
	const categoryLabel = (group: AbilitiesModel["categories"][number]) =>
		group.category === ABILITY_CATEGORY_UNCATEGORIZED
			? t("group.uncategorized")
			: group.category === ABILITY_CATEGORY_CONNECTORS
				? t("group.connectors")
				: group.category === ABILITY_CATEGORY_VETTA_BUILTIN
					? t("group.vettaBuiltin")
					: resolveCategoryLabel(group.category, group.categoryI18n, i18n.language);
	const categoryOptions = model.categories.map((group) => ({ value: group.category, label: categoryLabel(group) }));
	const hasActiveFilter = Boolean(
		model.searchQuery ||
			model.typeFilter ||
			model.category ||
			model.reviewFilter !== "all" ||
			model.tagFilter ||
			Object.values(model.discovery?.filters ?? {}).some((values) => values?.length),
	);
	const activeFilterCount =
		[model.typeFilter, model.category, model.reviewFilter !== "all", model.tagFilter].filter(Boolean).length +
		Object.values(model.discovery?.filters ?? {}).filter((values) => values?.length).length;

	return (
		<div className="relative flex h-full w-full min-w-0 flex-1 flex-col overflow-hidden">
			<input
				ref={skillFileInputRef}
				type="file"
				accept=".zip,.tar.gz,.tgz,application/zip,application/gzip,application/x-gzip"
				className="hidden"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file) model.importSkillArchive(file);
				}}
			/>
			<input
				ref={pluginFileInputRef}
				type="file"
				accept=".567plugin,application/vnd.567agent.plugin+zip,.vettapkg,application/vnd.vetta.plugin+zip,.zip,application/zip"
				className="hidden"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file) model.importPluginArchive(file);
				}}
			/>

			<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-background">
				<div className={`${ABILITIES_PAGE_CONTENT} flex flex-col gap-5 pb-4`}>
					<WorkspacePageHeader
						title={t("page.title")}
						description={t("page.subtitle")}
						actions={
							<>
								<Button variant="ghost" size="sm" onClick={() => setMaker("")}>
									<span className="icon-[solar--pen-2-linear] h-3.5 w-3.5" />
									{t("maker.title")}
								</Button>
								<Button variant="ghost" size="sm" onClick={() => setSourcesDialogOpen(true)}>
									<span className="icon-[mdi--github] h-3.5 w-3.5" />
									{t("sources.trigger")}
								</Button>
								{!isUpdates && (
									<Button variant="ghost" size="sm" disabled={model.refreshing} onClick={model.refresh}>
										<span
											className={`icon-[solar--refresh-linear] h-3.5 w-3.5 ${model.refreshing ? "animate-spin" : ""}`}
										/>
										{t("actions.refresh")}
									</Button>
								)}
								<SettingsAiAssist tabId="mcp" />
							</>
						}
						className="pt-6"
					/>

					<AbilitiesBanner />
					{github !== undefined && (
						<GitHubInstallDialog
							model={model}
							initialAddress={github}
							onClose={() => setGithub(undefined)}
							onBuild={(source) => {
								setGithub(undefined);
								setMaker(source);
							}}
						/>
					)}
					{maker !== undefined && <MakePluginDialog source={maker} onClose={() => setMaker(undefined)} />}
					{isUpdates && updateAddresses.length > 0 && (
						<section className="flex flex-col gap-2">
							<h2 className="text-[13px] font-semibold">{t("github.updates")}</h2>
							{updateAddresses.map((address) => (
								<div
									className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2"
									key={address}
								>
									<span className="min-w-0 flex-1 basis-48 break-all text-[12px] text-muted-foreground">{address}</span>
									<Button variant="outline" size="sm" onClick={() => setGithub(address)}>
										{t("github.check")}
									</Button>
								</div>
							))}
						</section>
					)}
					{isUpdates && (
						<section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
							<div className="min-w-0">
								<div className="flex items-center gap-2">
									<h2 className="text-[13px] font-semibold text-foreground">{t("updates.title")}</h2>
									{model.updateItems.length > 0 && (
										<span className="text-[11px] text-muted-foreground">
											{t("updates.count", { count: model.updateItems.length })}
										</span>
									)}
								</div>
								<p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
									{model.bulkUpdate?.phase === "paused"
										? t("updates.paused")
										: model.bulkUpdate
											? t("updates.updating", {
													completed: model.bulkUpdate.completed,
													total: model.bulkUpdate.total,
												})
											: t("updates.description")}
								</p>
							</div>
							<div className="flex flex-wrap items-center gap-2">
								<Button
									size="sm"
									variant="outline"
									disabled={model.refreshing || bulkRunning || bulkPaused}
									onClick={model.refresh}
									aria-busy={model.refreshing}
								>
									<span
										className={`icon-[solar--refresh-linear] h-3.5 w-3.5 ${model.refreshing ? "animate-spin" : ""}`}
									/>
									{model.refreshing ? t("updates.checking") : t("updates.check")}
								</Button>
								<Button
									size="sm"
									variant="secondary"
									disabled={model.refreshing || bulkRunning || (!bulkPaused && model.updateItems.length === 0)}
									onClick={bulkPaused ? model.resumeBulkUpdate : model.updateAll}
									aria-busy={bulkRunning}
								>
									{bulkPaused ? t("updates.continue") : t("updates.updateAll")}
								</Button>
							</div>
						</section>
					)}
				</div>

				<div className="sticky top-0 z-30 bg-background after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-3 after:bg-gradient-to-b after:from-background after:to-transparent">
					<div
						className={`${ABILITIES_PAGE_CONTENT} flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5`}
					>
						<div
							data-tour="capabilities-search-add"
							className="flex min-w-0 flex-[1_1_22rem] flex-wrap items-center gap-2"
						>
							<div className="relative min-w-[min(100%,9rem)] flex-1">
								<span className="icon-[solar--magnifer-linear] absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/40" />
								<input
									type="text"
									aria-label={t("search.placeholder")}
									placeholder={t("search.placeholder")}
									value={model.searchQuery}
									onChange={(event) => model.setSearchQuery(event.target.value)}
									className="h-9 w-full rounded-lg border border-border bg-card pl-8 pr-3 text-[13px] text-foreground placeholder:text-muted-foreground transition-colors focus:outline-none focus:ring-1 focus:ring-ring"
								/>
							</div>
							<div className="flex max-w-full flex-wrap items-center gap-2">
								<Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
									<PopoverTrigger asChild>
										<Button
											variant={activeFilterCount > 0 ? "secondary" : "outline"}
											size="sm"
											className="h-9 shrink-0"
										>
											<span className="icon-[solar--filter-linear] h-3.5 w-3.5" />
											{t("filter.trigger")}
											{activeFilterCount > 0 && <span className="ml-0.5 tabular-nums">{activeFilterCount}</span>}
										</Button>
									</PopoverTrigger>
									<PopoverContent
										align="start"
										className="w-72 max-w-[var(--radix-popover-content-available-width)] max-h-[min(600px,var(--radix-popover-content-available-height))] overflow-y-auto"
									>
										<p className="px-1 text-[12px] font-semibold">{t("filter.title")}</p>
										<FilterSelectField
											label={t("filter.type")}
											value={model.typeFilter}
											allLabel={t("filter.allTypes")}
											options={(
												model.availableTypes ??
												Array.from(new Set(model.allItems.map((item) => item.type))).filter(Boolean)
											).map((type) => ({ value: type, label: t(`type.${type}`) }))}
											onValueChange={(value) => model.setTypeFilter(value as typeof model.typeFilter)}
										/>
										<FilterSelectField
											label={t("filter.category")}
											value={model.category}
											allLabel={t("filter.allCategories")}
											options={categoryOptions}
											onValueChange={model.setCategory}
										/>
										<FilterSelectField
											label={t("filter.review")}
											value={model.reviewFilter}
											options={[
												{ value: "all", label: t("filter.allReviewStatuses") },
												{ value: "unreviewed", label: t("filter.unreviewed") },
											]}
											onValueChange={(value) => model.setReviewFilter(value as typeof model.reviewFilter)}
										/>
										<FilterSelectField
											label={t("filter.tag")}
											value={model.tagFilter}
											allLabel={t("filter.allTags")}
											options={model.availableTags.map((tag) => ({ value: tag, label: tag }))}
											onValueChange={model.setTagFilter}
										/>
										{isPublic && model.discovery && (
											<DiscoveryFiltersView
												title={t("discoveryV2.filtersTitle")}
												allLabel={t("discoveryV2.all")}
												fields={(
													["runtimeMode", "platforms", "permissionScopes", "authentication", "publisherType"] as const
												).map((facet) => ({
													key: facet,
													label: t(`discoveryV2.${facet}`),
													value: model.discovery?.filters[facet]?.[0] ?? "",
													options: Object.keys(model.discovery?.facets[facet] ?? {})
														.sort()
														.map((value) => ({
															value,
															label: i18n.t(`abilities:discoveryV2.values.${value}`, {
																defaultValue: value,
															}),
														})),
													onChange: (value) => model.discovery?.setFilter(facet, value),
												}))}
											/>
										)}
										<div className="flex justify-end pt-1">
											<Button
												type="button"
												variant="ghost"
												size="sm"
												disabled={activeFilterCount === 0}
												onClick={() => {
													model.setTypeFilter("");
													model.setCategory("");
													model.setReviewFilter("all");
													model.setTagFilter("");
													model.discovery?.clearFilters();
												}}
											>
												{t("filter.clear")}
											</Button>
										</div>
									</PopoverContent>
								</Popover>
								<AddAbilityMenu
									onInspectGitHub={() => setGithub("")}
									importing={model.importing}
									onImportSkill={() => {
										model.setScope("mine");
										skillFileInputRef.current?.click();
									}}
									onImportPlugin={() => {
										model.setScope("mine");
										pluginFileInputRef.current?.click();
									}}
									onAddMcp={() => {
										model.setScope("mine");
										model.startAddManualMcp();
									}}
								/>
							</div>
						</div>
						<div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5">
							<div data-tour="capabilities-scope">
								<SegmentedControl
									items={[
										{ key: "discover" as AbilityScope, label: t("scope.discover") },
										{ key: "mine" as AbilityScope, label: t("scope.mine") },
										{
											key: "updates" as AbilityScope,
											label: t("scope.updates"),
											badge: model.updateItems.length,
										},
									]}
									value={model.scope}
									onChange={model.setScope}
								/>
							</div>
						</div>
					</div>
					{categoryOptions.length > 1 && (
						<div
							role="group"
							aria-label={t("filter.category")}
							className={ABILITIES_PAGE_CONTENT + " flex gap-1 overflow-x-auto pb-2"}
						>
							{[{ value: "", label: t("filter.allCategories") }, ...categoryOptions].map((option) => (
								<Button
									key={option.value}
									size="sm"
									className="shrink-0"
									variant={model.category === option.value ? "secondary" : "ghost"}
									aria-pressed={model.category === option.value}
									onClick={() => model.setCategory(option.value)}
								>
									{option.label}
								</Button>
							))}
						</div>
					)}
				</div>

				<div className={`${ABILITIES_PAGE_CONTENT} flex flex-col gap-5 pb-8 pt-3`}>
					{model.loadError && (
						<div className="flex items-start gap-2 rounded-lg bg-muted/60 px-3 py-2 text-[12px] text-muted-foreground/70">
							<span className="icon-[solar--info-circle-linear] mt-0.5 h-3.5 w-3.5 shrink-0" />
							<span>{t("error.partial", { error: model.loadError })}</span>
						</div>
					)}
					{model.operationError && (
						<div role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
							{t("error.operationFailed", { error: model.operationError })}
						</div>
					)}
					<div data-tour="capabilities-list">
						{model.loading ? (
							<div className="flex min-h-52 flex-col items-center justify-center gap-2 text-muted-foreground">
								<span className="icon-[solar--refresh-linear] h-8 w-8 animate-spin" />
								<span className="text-[12px]">{t("loading")}</span>
							</div>
						) : model.items.length === 0 && !model.discovery?.active ? (
							<div className="flex min-h-52 flex-col items-center justify-center gap-3 rounded-xl border border-border/50 bg-card/30 text-center">
								<span className="icon-[solar--magic-stick-3-linear] h-10 w-10 text-muted-foreground" />
								<div>
									<p className="text-[13px] font-semibold text-foreground">
										{hasActiveFilter
											? t("empty.noMatch")
											: isPublic
												? t("empty.discover")
												: isUpdates
													? updatesEmptyTitle
													: t("empty.mine")}
									</p>
									<p className="mt-1 text-[11px] text-muted-foreground">
										{hasActiveFilter
											? t("empty.noMatchHint")
											: isUpdates
												? t(updateAddresses.length ? "github.checkHint" : "empty.updatesHint")
												: t("empty.hint")}
									</p>
								</div>
							</div>
						) : (
							<div className="flex flex-col gap-6">
								{categorized ? (
									model.groups.map((group) => (
										<section key={group.category} className="flex flex-col gap-2">
											<div className="flex items-baseline gap-2">
												<h2 className="text-[13px] font-semibold text-foreground/90">{categoryLabel(group)}</h2>
												<span className="text-[11px] tabular-nums text-muted-foreground">{group.items.length}</span>
											</div>
											<div className={ABILITY_CARD_GRID}>
												{group.items.map((item) => (
													<AbilityCard
														key={item.id}
														item={item}
														model={cardActions}
														onUnreviewedMcpAdd={setUnreviewedMcp}
													/>
												))}
											</div>
										</section>
									))
								) : (
									<div className={ABILITY_CARD_GRID}>
										{model.items.map((item) => (
											<AbilityCard
												key={item.id}
												item={item}
												model={cardActions}
												onUnreviewedMcpAdd={setUnreviewedMcp}
											/>
										))}
									</div>
								)}
								{model.hasMore && (
									<div className="flex justify-center pt-2">
										<Button variant="secondary" size="sm" onClick={model.loadMore}>
											{t("actions.loadMore", { remaining: model.totalItems - model.items.length })}
										</Button>
									</div>
								)}
							</div>
						)}
					</div>
					{discovery?.active && (
						<section className="flex flex-col gap-3" aria-label={t("discoveryV2.title")}>
							<h2 className="text-[13px] font-semibold">{t("discoveryV2.title")}</h2>
							<DiscoverySearchStatusView
								label={t(
									discovery.requestedPage || discovery.complete
										? "discoveryV2.complete"
										: discovery.running
											? "discoveryV2.searching"
											: discovery.cancelled
												? "discoveryV2.cancelled"
												: "discoveryV2.partial",
									{ count: discovery.matched },
								)}
								description={
									discovery.requestedPage
										? t(
												discovery.running
													? "discoveryV2.loadingPage"
													: discovery.cancelled
														? "discoveryV2.cancelledPage"
														: "discoveryV2.failedPage",
												{ page: discovery.requestedPage },
											)
										: discovery.complete
											? ""
											: t("discoveryV2.progress", { scanned: discovery.scanned, total: discovery.total })
								}
								pageLabel={t("discoveryV2.page", { page: discovery.pageNumber })}
								running={discovery.running}
								canRetry={!discovery.running && !discovery.complete}
								canPrevious={discovery.pageNumber > 1}
								canNext={discovery.hasNext}
								labels={{
									cancel: t(discovery.requestedPage ? "actions.cancel" : "discoveryV2.cancel"),
									retry: discovery.requestedPage
										? t("discoveryV2.retryPage", { page: discovery.requestedPage })
										: t("discoveryV2.retry"),
									previous: t("discoveryV2.previous"),
									next: t("discoveryV2.next"),
								}}
								onCancel={discovery.cancel}
								onRetry={discovery.retry}
								onPrevious={discovery.previous}
								onNext={discovery.next}
							/>
							{discovery.items.length > 0 ? (
								<div className={ABILITY_CARD_GRID}>
									{discovery.items.map((item) => (
										<AbilityCard key={item.id} item={item} model={cardActions} onUnreviewedMcpAdd={setUnreviewedMcp} />
									))}
								</div>
							) : (
								<p className="py-6 text-center text-[12px] text-muted-foreground">
									{t(discovery.complete ? "discoveryV2.emptyComplete" : "discoveryV2.emptyPending")}
								</p>
							)}
						</section>
					)}
				</div>
			</div>

			<AbilityMcpDialogs mcp={model.mcp} />
			<UnreviewedMcpPromptDialog
				item={unreviewedMcp}
				open={unreviewedMcp !== null}
				onOpenChange={(open) => {
					if (!open) setUnreviewedMcp(null);
				}}
			/>
			{sourcesDialogOpen && (
				<MarketplaceSourcesDialog
					sources={model.marketplaceSources}
					catalog={model.marketplaceCatalog}
					refreshing={model.refreshing}
					onRefresh={model.refreshMarketplaceSource}
					onAdd={async (input) => {
						await model.addMarketplaceSource(input);
						model.setScope("discover");
					}}
					onUpdate={model.updateMarketplaceSource}
					onRemove={model.removeMarketplaceSource}
					onClearCredential={model.clearMarketplaceSourceCredential}
					onClose={() => setSourcesDialogOpen(false)}
				/>
			)}
			<CapabilitiesTour />
		</div>
	);
}
