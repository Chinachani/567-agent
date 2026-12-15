import type { Api567Status } from "@preload/api-types/567api";
import { Button } from "@shared/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@shared/components/ui/dialog";
import { Input } from "@shared/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@shared/components/ui/select";
import { ArrowLeft, ArrowRight, RefreshCw, Search, ShieldCheck, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	personalSections,
	adminSections,
	canViewSection,
	preferences,
	type CenterSection,
	type CenterQuery,
	type CenterResult,
	type CenterAction,
	type CenterField,
} from "@/shared/account-center";
import { AccountActionDialog, type Selection } from "./AccountActionDialog";
import { displayQuota } from "../format-balance";
import { formatAmount, type BillingRate } from "@/shared/billing-rate";
import type { PriceRow } from "@/shared/account-center";
import { DeviceGrantPanel } from "./DeviceGrantPanel";

function useCenterLabels() {
	const { t } = useTranslation("settings");
	function format(section: CenterSection, key: CenterField, value: string | number | boolean, billing?: BillingRate) {
		if (key === "duration" && typeof value === "string") {
			const [unit, count] = value.split(":");
			if (unit === "year" || unit === "month" || unit === "day" || unit === "hour" || unit === "custom")
				return `${count} ${t(`accountCenter.period.${unit}`)}`;
		}
		if (
			key === "resetPeriod" &&
			(value === "daily" || value === "weekly" || value === "monthly" || value === "never" || value === "custom")
		)
			return t(`accountCenter.reset.${value}`);
		if (key === "balancePay" && value === false) return t("accountCenter.notAvailable");
		if (key === "status") {
			if (section === "activity" || section === "audit")
				return t(value ? "accountCenter.success" : "accountCenter.failed");
			if (value === true || value === 1) return t("accountCenter.enabled");
			if (value === false || value === 2) return t("accountCenter.disabled");
			if (value === 3) return t(section === "channels" ? "accountCenter.autoDisabled" : "accountCenter.expired");
			if (value === 4 && section === "tokens") return t("accountCenter.exhausted");
			if (
				value === "success" ||
				value === "pending" ||
				value === "failed" ||
				value === "active" ||
				value === "expired" ||
				value === "cancelled"
			)
				return t(`accountCenter.${value}`);
		}
		if (key === "role" && value === 100) return t("accountCenter.root");
		if (key === "role" && value === 10) return t("accountCenter.administrator");
		if (key === "role" && value === 1) return t("accountCenter.commonUser");
		if (key === "type" && value === 2) return t("accountCenter.usage");
		if (key === "type" && value === 5) return t("accountCenter.error");
		if (key === "type" && value === 6) return t("accountCenter.refund");
		if (key === "remaining" && value === "unlimited") return t("accountCenter.unlimited");
		if (typeof value === "boolean") return t(value ? "accountCenter.yes" : "accountCenter.no");
		if (typeof value === "number" && ["created", "lastActive", "expires", "nextReset"].includes(key)) {
			if (value === -1 && key === "expires") return t("accountCenter.never");
			return value > 0 ? new Date(value * 1000).toLocaleString() : "—";
		}
		if (typeof value === "number") {
			if (
				value === 0 &&
				((key === "quota" && (section === "plans" || section === "allPlans")) ||
					(key === "usedTotal" && section === "subscriptions") ||
					key === "purchaseLimit")
			)
				return t("accountCenter.unlimited");
			if (["quota", "used", "remaining", "usedTotal", "rewards", "todayQuota"].includes(key)) {
				return displayQuota(value, billing);
			}
			if (["todayTokens", "inputTokens", "outputTokens", "requests"].includes(key)) return value.toLocaleString();
		}
		return String(value) || "—";
	}
	function label(action: CenterAction) {
		if (action.kind === "checkin") return t("accountCenter.check");
		if (action.kind === "subscriptions") return t(`accountCenter.${action.preference}`);
		if (!("enabled" in action)) return t(`accountCenter.${action.kind}`);
		return t(action.enabled ? "accountCenter.enable" : "accountCenter.disable");
	}
	return { format, label, t };
}
function ModelPrices({ prices }: { prices?: PriceRow[] }) {
	const { t } = useTranslation("settings");
	if (!prices?.length) return <p className="mt-1 text-xs text-muted-foreground">{t("accountCenter.noPrice")}</p>;
	return (
		<ul className="mt-2 divide-y divide-border/40 text-xs tabular-nums">
			{prices.map((price, index) => (
				<li
					key={`${price.group}-${index}`}
					className="grid items-baseline gap-2 py-2 sm:grid-cols-[minmax(6rem,26%)_1fr]"
				>
					<span className="min-w-0 break-words text-muted-foreground">{price.group}</span>
					<div className="min-w-0 space-y-1.5">
						{(price.tiers ?? [price]).map((tier, i) => (
							<div key={i} className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
								{tier.label && <span className="break-all font-medium">{tier.label}</span>}
								{tier.limit && (
									<span className="text-muted-foreground">
										{t(`accountCenter.limit.${tier.limit.field}`)} {tier.limit.comparison}{" "}
										{tier.limit.tokens.toLocaleString()} Token
									</span>
								)}
								{(
									[
										"inputUsd",
										"outputUsd",
										"cacheUsd",
										"writeUsd",
										"writeHourUsd",
										"writeHalfDayUsd",
										"callUsd",
										"imageUsd",
										"imageInputUsd",
										"imageOutputUsd",
										"imageCacheUsd",
										"audioInputUsd",
										"audioOutputUsd",
									] as const
								).map((key) => {
									const amount = tier[key];
									if (amount === undefined) return null;
									return (
										<span key={key} className="whitespace-nowrap">
											<span className="text-muted-foreground">{t(`accountCenter.${key}`)}</span>{" "}
											<strong className="font-medium">
												${amount.toLocaleString(undefined, { maximumSignificantDigits: 9 })}
											</strong>
										</span>
									);
								})}
							</div>
						))}
						{price.conditional && <span className="text-muted-foreground">{t("accountCenter.conditional")}</span>}
						{price.variable && <span className="text-muted-foreground">{t("accountCenter.variable")}</span>}
					</div>
				</li>
			))}
		</ul>
	);
}
function ModelFilters({
	query,
	page,
	change,
	disabled,
}: {
	query: CenterQuery;
	page: Extract<CenterResult, { status: "ready" }>;
	change: (query: CenterQuery) => void;
	disabled: boolean;
}) {
	const { t } = useTranslation("settings");
	return (
		<div className="flex flex-wrap items-center gap-2">
			{(["vendor", "group"] as const).map((key) => {
				const list = key === "vendor" ? page.vendors : page.groups;
				const label = t(key === "vendor" ? "accountCenter.allVendors" : "accountCenter.allGroups");
				const selected = query[key];
				return (
					<Select
						key={key}
						disabled={disabled}
						value={selected === undefined ? "all" : `item:${selected}`}
						onValueChange={(value) =>
							change({ ...query, page: 1, [key]: value === "all" ? undefined : value.slice(5) })
						}
					>
						<SelectTrigger className="h-8 w-44 max-w-full" aria-label={label}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">{label}</SelectItem>
							{[...new Set([...(list ?? []), ...(selected === undefined ? [] : [selected])])].map((item) => (
								<SelectItem key={item} value={`item:${item}`}>
									{item || t("accountCenter.otherVendor")}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				);
			})}
		</div>
	);
}
function searchKey(section: CenterSection) {
	switch (section) {
		case "models":
			return "findModel";
		case "orders":
		case "allOrders":
			return "findOrder";
		case "tasks":
		case "allTasks":
			return "findTask";
		case "activity":
		case "allLogs":
			return "findRequest";
		case "audit":
			return "findUser";
		case "profile":
		case "checkin":
		case "sessions":
		case "subscriptions":
			return undefined;
		default:
			return "find";
	}
}
function CenterPage({
	section,
	status,
	showSubscriptions,
}: {
	section: CenterSection;
	status: Api567Status;
	showSubscriptions: () => void;
}) {
	const { format, label, t } = useCenterLabels();
	const [query, setQuery] = useState<CenterQuery>({ section, page: 1, keyword: "" });
	const [result, setResult] = useState<CenterResult>();
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [purchased, setPurchased] = useState(false);
	const [selection, setSelection] = useState<Selection>();
	const [cooldown, setCooldown] = useState(0);
	const guard = useRef(false);
	const generation = status.accountGeneration ?? 0;
	const page = result?.status === "ready" ? result : undefined;
	const billing = page?.billing ?? status.billing;
	const busy = !result || saving;
	const disabled = busy || cooldown > 0;
	const search = searchKey(section);
	const total = page ? Math.max(1, Math.ceil(page.total / page.pageSize)) : 1;
	function change(next: CenterQuery, refresh = false) {
		setPurchased(false);
		setSaved(false);
		setSelection(undefined);
		setResult(undefined);
		setQuery({ ...next, refresh: refresh || undefined });
	}
	useEffect(() => {
		let active = true;
		void window.agent567.api567
			.accountCenter({ generation, query })
			.then((response) => {
				if (!active) return;
				if (response.status === "ready" && query.page > 1 && !response.rows.length) {
					const lastPage = Math.max(1, Math.ceil(response.total / response.pageSize));
					if (lastPage < query.page) {
						setQuery({ ...query, page: lastPage, refresh: undefined });
						return;
					}
				}
				setResult(response);
			})
			.catch(() => {
				if (active) setResult({ status: "unavailable" });
			});
		return () => {
			active = false;
		};
	}, [query, generation]);
	useEffect(() => {
		if (result?.status !== "limited" || !result.retryAt) return;
		setCooldown(result.retryAt);
		const timer = setTimeout(() => setCooldown(0), Math.max(0, result.retryAt - Date.now()));
		return () => clearTimeout(timer);
	}, [result]);
	async function confirm(action: CenterAction) {
		if (!selection || !page || guard.current) return;
		guard.current = true;
		setSaving(true);
		setSaved(false);
		try {
			const outcome = await window.agent567.api567.accountCenter({
				generation,
				action,
				ticket: page.ticket,
			});
			if (outcome.status === "saved") {
				if (action.kind === "purchasePlan") {
					setPurchased(true);
					setResult(undefined);
					setQuery({ ...query, refresh: undefined });
					return;
				}
				setSaved(true);
				setResult(undefined);
				setQuery({
					...query,
					page:
						page.rows.length === 1 && ["deleteToken", "signOutDevice"].includes(action.kind)
							? Math.max(1, query.page - 1)
							: query.page,
				});
			} else setResult(outcome);
		} catch {
			setResult({ status: "uncertain" });
		} finally {
			setSelection(undefined);
			guard.current = false;
			setSaving(false);
		}
	}
	return (
		<div aria-busy={busy} className="min-w-0 space-y-4">
			<div className="flex flex-wrap items-center gap-2">
				<h3 className="mr-auto font-semibold text-base">{t(`accountCenter.${section}`)}</h3>
				{search && (
					<form
						className="flex min-w-0 gap-1"
						onSubmit={(event) => {
							event.preventDefault();
							if (!disabled)
								change({
									...query,
									page: 1,
									keyword: String(new FormData(event.currentTarget).get("search") ?? "").trim(),
								});
						}}
					>
						<Input
							className="h-8 min-w-0 w-48"
							name="search"
							maxLength={128}
							placeholder={t(`accountCenter.${search}`)}
							aria-label={t(`accountCenter.${search}`)}
						/>
						<Button
							type="submit"
							size="icon-sm"
							variant="secondary"
							disabled={disabled}
							aria-label={t("accountCenter.search")}
						>
							<Search className="size-4" />
						</Button>
					</form>
				)}
				<Button variant="outline" size="sm" disabled={disabled} onClick={() => change({ ...query }, true)}>
					<RefreshCw className="size-3.5" />
					{t("refresh")}
				</Button>
			</div>
			{(purchased || (section === "plans" && result?.status === "uncertain")) && (
				<div
					className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 p-3 text-sm"
					role="status"
				>
					{t(purchased ? "accountCenter.purchased" : "accountCenter.purchaseUncertain")}
					<Button variant="outline" size="sm" onClick={showSubscriptions}>
						{t("accountCenter.viewSubscriptions")}
					</Button>
				</div>
			)}
			{saved && (
				<p role="status" className="text-sm text-primary">
					{t("accountCenter.saved")}
				</p>
			)}
			{!result && <p role="status">{t("refreshing")}</p>}
			{result &&
				result.status !== "ready" &&
				result.status !== "saved" &&
				!(section === "plans" && result.status === "uncertain") && (
					<p role="alert" className="text-sm text-muted-foreground">
						{result.status === "limited"
							? cooldown
								? t("accountCenter.limited", { time: new Date(cooldown).toLocaleTimeString() })
								: t("accountCenter.retry")
							: t(`accountCenter.errors.${result.status}`)}
					</p>
				)}
			{page?.preference && (
				<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
					<span>{t("accountCenter.balance")}</span>
					<Select
						value={page.preference}
						disabled={disabled}
						onValueChange={(value) => {
							const preference = preferences.find((key) => key === value);
							if (preference && preference !== page.preference)
								setSelection({ action: { kind: "subscriptions", preference }, target: t("accountCenter.balance") });
						}}
					>
						<SelectTrigger className="w-48" aria-label={t("accountCenter.balance")}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{preferences.map((pref) => (
								<SelectItem key={pref} value={pref}>
									{t(`accountCenter.${pref}`)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			)}
			{page && (
				<>
					{section === "models" && (
						<>
							<ModelFilters page={page} query={query} change={change} disabled={disabled} />
							<p className="text-xs text-muted-foreground">
								{t(page.pricingUnavailable ? "accountCenter.priceUnavailable" : "accountCenter.priceGuide")}
							</p>
						</>
					)}
					{section !== "profile" && (
						<p className="text-xs text-muted-foreground">{t("accountCenter.count", { count: page.total })}</p>
					)}
					{page.rows.length === 0 ? (
						<p className="py-10 text-center text-sm text-muted-foreground">{t("accountCenter.empty")}</p>
					) : (
						<div className="divide-y divide-border/60 rounded-xl border border-border/60">
							{page.rows.map(({ title, fields, action, actions, prices, vendor }, index) => (
								<div key={`${page.ticket}-${index}`} className="min-w-0">
									{section === "models" && (index === 0 || vendor !== page.rows[index - 1]?.vendor) && (
										<h4 className="bg-muted/50 px-4 py-2 text-xs font-semibold">
											{vendor || t("accountCenter.otherVendor")}
										</h4>
									)}
									<div className="px-4 py-3">
										<div className="flex flex-wrap items-center justify-between gap-2">
											<span className="min-w-0 select-text break-all text-sm font-medium">
												{title || t(`accountCenter.${section}`)}
											</span>
											<div className="flex flex-wrap items-center gap-1.5 empty:hidden">
												{[...(action ? [action] : []), ...(actions ?? [])].map((item) => (
													<Button
														key={item.kind}
														size="sm"
														variant="outline"
														className={
															item.kind === "deleteToken" || item.kind === "signOutDevice"
																? "text-destructive"
																: undefined
														}
														disabled={disabled}
														onClick={() =>
															setSelection({
																action: item,
																target:
																	section === "sessions"
																		? `${fields.note || title} · ${fields.client || ""} · ${format(section, "created", fields.created ?? 0)}`
																		: title || status.username || "",
																balance:
																	item.kind === "purchasePlan"
																		? status.quota
																		: typeof fields.quota === "number"
																			? fields.quota
																			: undefined,
															})
														}
													>
														{label(item)}
													</Button>
												))}
											</div>
										</div>
										{section === "models" && <ModelPrices prices={prices} />}
										{section === "profile" && (
											<dl className="my-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
												{(["quota", "used", "todayQuota", "todayTokens"] as const).map((key) => {
													const value = fields[key];
													return (
														<div key={key} className="min-w-0 rounded-lg bg-muted/50 p-3">
															<dt className="text-xs text-muted-foreground">
																{t(`accountCenter.profileFields.${key}`)}
															</dt>
															<dd className="mt-1 select-text break-all font-semibold text-lg tabular-nums">
																{typeof value === "number" && key !== "todayTokens"
																	? displayQuota(value, billing)
																	: (value?.toLocaleString() ?? "—")}
															</dd>
														</div>
													);
												})}
											</dl>
										)}
										<dl className="mt-1.5 flex min-w-0 flex-wrap gap-x-5 gap-y-1.5 text-xs tabular-nums">
											{Object.entries(fields).map(([field, value]) => {
												if (value == null || value === "") return null;
												if (section === "profile" && ["quota", "used", "todayQuota", "todayTokens"].includes(field))
													return null;
												const key = field as CenterField;
												return (
													<div key={field} className="flex min-w-0 gap-2">
														<dt className="shrink-0 text-muted-foreground">{t(`accountCenter.field.${key}`)}</dt>
														<dd className="select-text break-all">{format(section, key, value, billing)}</dd>
													</div>
												);
											})}
										</dl>
									</div>
								</div>
							))}
						</div>
					)}
					{(total > 1 || query.page > 1) && (
						<div className="flex items-center justify-end gap-2 text-xs">
							<Button
								size="icon-sm"
								variant="outline"
								aria-label={t("accountCenter.prev")}
								disabled={disabled || query.page <= 1}
								onClick={() => change({ ...query, page: query.page - 1 })}
							>
								<ArrowLeft className="size-4" />
							</Button>
							{t("accountCenter.pagination", { page: query.page, total })}
							<Button
								size="icon-sm"
								variant="outline"
								aria-label={t("accountCenter.next")}
								disabled={disabled || query.page >= total}
								onClick={() => change({ ...query, page: query.page + 1 })}
							>
								<ArrowRight className="size-4" />
							</Button>
						</div>
					)}
					{page.rows.some(
						(row) =>
							row.fields.quota != null ||
							row.fields.used != null ||
							row.fields.rewards != null ||
							typeof row.fields.remaining === "number" ||
							row.fields.usedTotal != null ||
							row.fields.todayQuota != null,
					) && (
						<p className="text-xs text-muted-foreground">
							{t(formatAmount(0, billing) ? "accountCenter.converted" : "accountCenter.units")}
						</p>
					)}
				</>
			)}
			{section === "profile" && status.authType === "account" && <DeviceGrantPanel api={window.agent567.api567} />}
			{selection && (
				<AccountActionDialog
					heading={`${t(`accountCenter.${section}`)} · ${label(selection.action)}`}
					selection={selection}
					saving={saving}
					billing={billing}
					onCancel={() => setSelection(undefined)}
					onConfirm={(value) => void confirm(value)}
				/>
			)}
		</div>
	);
}
export function AccountCenterDialog({ status, onClose }: { status: Api567Status; onClose: () => void }) {
	const { t } = useTranslation("settings");
	const [selected, setSelected] = useState<CenterSection>("profile");
	if (!status.isLoggedIn) return null;
	const personal = personalSections.filter((key) => key !== "sessions" || status.authType === "account");
	const admin = adminSections.filter((key) => canViewSection(key, status));
	const section = [...personal, ...admin].some((key) => key === selected) ? selected : "profile";
	function nav(sections: readonly CenterSection[]) {
		return sections.map((key) => (
			<Button
				key={key}
				variant={section === key ? "secondary" : "ghost"}
				size="sm"
				className="shrink-0 justify-start text-xs"
				aria-pressed={section === key}
				onClick={() => setSelected(key)}
			>
				{t(`accountCenter.${key}`)}
			</Button>
		));
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DialogContent className="flex h-[min(82dvh,46rem)] w-[calc(100%-2rem)] max-w-5xl flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
				<DialogHeader className="shrink-0 border-b px-5 py-4 pr-10">
					<DialogTitle>{t("accountCenter.title")}</DialogTitle>
					<DialogDescription className="truncate">{status.loginUsername || status.username}</DialogDescription>
				</DialogHeader>
				<div className="flex min-h-0 flex-1 flex-col sm:flex-row">
					<nav className="flex shrink-0 gap-1 overflow-x-auto border-b bg-muted/20 p-2 sm:w-44 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r">
						<div className="hidden items-center gap-2 px-3 py-2 text-xs font-medium text-muted-foreground sm:flex">
							<UserRound className="size-3.5" />
							{t("accountCenter.personal")}
						</div>
						{nav(personal)}
						{admin.length > 0 && (
							<>
								<div className="flex shrink-0 items-center gap-2 border-l px-3 py-2 text-xs font-medium text-muted-foreground sm:mt-2 sm:border-l-0 sm:border-t">
									<ShieldCheck className="size-3.5" />
									{t("accountCenter.admin")}
								</div>
								{nav(admin)}
							</>
						)}
					</nav>
					<section
						className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-6"
						key={`${section}-${status.accountGeneration}-${status.serviceRoute}-${status.role}-${status.channelRead}-${status.channelOperate}-${status.channelWrite}-${status.auditRead}`}
					>
						<CenterPage section={section} status={status} showSubscriptions={() => setSelected("subscriptions")} />
					</section>
				</div>
			</DialogContent>
		</Dialog>
	);
}
