import { Button } from "@shared/components/ui/button";
import { Input } from "@shared/components/ui/input";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { SettingSection } from "@vetta-org/theme-ui/settings";
import type {
	DesktopAgentCatalog,
	DesktopAgentDelivery,
	DesktopAgentScope,
	DesktopAgentSession,
	DesktopAgentSources,
} from "../../../shared/agent-bridge-ipc";
import { WorkspacePageHeader } from "@vetta-org/theme-ui/shared";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DeliveryPanel, DeliverySummary, errorText } from "./DeliveryPanel";
import { ExternalAgentPermissionSetting } from "./ExternalAgentPermissionSetting";
import {
	type ExternalAgentPermission,
	useExternalAgentApprovalMode,
	useExternalAgentPermission,
} from "./useExternalAgentPermission";

const SELECT =
	"h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";
const SUMMARY =
	"cursor-pointer rounded-md px-3 py-2 text-sm font-medium text-foreground focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring";

function sessionKey(row: DesktopAgentSession) {
	return JSON.stringify([row.readOnly ? row.section?.id : null, row.displayId]);
}

function Filter({ label, children }: { label: string; children: ReactNode }) {
	return (
		<label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-muted-foreground">
			<span>{label}</span>
			{children}
		</label>
	);
}

function ClientExecutableControl({
	client,
	clientInfo,
	onChanged,
}: {
	client: DesktopAgentScope["client"];
	clientInfo: NonNullable<DesktopAgentSources>["clients"][number];
	onChanged: () => void;
}) {
	const { t } = useTranslation("project");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	async function changeExecutable(chooseFile: boolean) {
		setBusy(true);
		setError(undefined);
		try {
			const [path] = chooseFile ? await window.agent567.dialog.selectFiles(clientInfo.configuredExecutable) : [null];
			if (path === undefined) return;
			await window.agent567.agentBridge.setExecutablePath(client, path);
			onChanged();
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
			<span className="text-muted-foreground">{t("bridge.cliPath")}</span>
			<code
				className="min-w-0 max-w-full truncate text-foreground"
				title={clientInfo.detectedExecutable ?? clientInfo.configuredExecutable ?? clientInfo.defaultCommand}
			>
				{clientInfo.detectedExecutable ?? clientInfo.configuredExecutable ?? clientInfo.defaultCommand ?? client}
			</code>
			{clientInfo.installation && clientInfo.installation.kind !== "cli" ? (
				<span className="max-w-full truncate text-amber-400" title={clientInfo.installation.path}>
					{t("bridge.detectedWithoutCli", { path: clientInfo.installation.path })}
				</span>
			) : null}
			<Button variant="outline" size="sm" disabled={busy} onClick={() => void changeExecutable(true)}>
				{t("bridge.chooseCli")}
			</Button>
			{clientInfo.configuredExecutable ? (
				<Button variant="ghost" size="sm" disabled={busy} onClick={() => void changeExecutable(false)}>
					{t("bridge.resetCli")}
				</Button>
			) : null}
			{error ? (
				<p role="alert" className="basis-full break-words text-destructive">
					{error}
				</p>
			) : null}
		</div>
	);
}

function CatalogWorkspace({
	scope,
	scopeSummary,
	permission,
	historyOnly,
	selected,
	onSelect,
	onBack,
	onFork,
}: {
	scope: DesktopAgentScope;
	scopeSummary: string;
	permission: ExternalAgentPermission;
	historyOnly: boolean;
	selected: DesktopAgentSession | undefined;
	onSelect: (session: DesktopAgentSession) => void;
	onBack: () => void;
	onFork: (session: DesktopAgentSession) => void;
}) {
	const { t } = useTranslation("project");
	const { client, hostId, project } = scope;
	const [sessions, setSessions] = useState<DesktopAgentCatalog>({ sessions: [] });
	const [loading, setLoading] = useState(!historyOnly);
	const [error, setError] = useState<string>();
	const [group, setGroup] = useState("");
	const [query, setQuery] = useState("");
	const [saved, setSaved] = useState<readonly DesktopAgentSession[]>();
	const [savedError, setSavedError] = useState<string>();
	const [savedRevision, setSavedRevision] = useState(0);
	const isLocal = hostId === null;
	const [recent, setRecent] = useState<readonly DesktopAgentDelivery[]>([]);
	const [recentError, setRecentError] = useState<string>();
	const [creating, setCreating] = useState(false);
	const [createError, setCreateError] = useState<string>();
	const listTrigger = useRef<HTMLButtonElement>(null);
	const listHeading = useRef<HTMLHeadingElement>(null);
	const backButton = useRef<HTMLButtonElement>(null);

	useLayoutEffect(() => {
		if (selected) {
			backButton.current?.focus({ preventScroll: true });
		} else if (listTrigger.current) {
			const target = listTrigger.current.isConnected ? listTrigger.current : listHeading.current;
			target?.focus({ preventScroll: true });
			listTrigger.current = null;
		}
	}, [selected]);

	useEffect(() => {
		if (historyOnly) return;
		let current = true;
		void (async () => {
			await waitForCommittedPaint();
			if (!current) return;
			const result = await window.agent567.agentBridge.catalog({ client, hostId, project });
			if (current) setSessions(result);
		})()
			.catch((failure: unknown) => {
				if (current) setError(errorText(failure));
			})
			.finally(() => {
				if (current) setLoading(false);
			});
		return () => {
			current = false;
		};
	}, [client, hostId, project, historyOnly]);

	useEffect(() => {
		if (!isLocal) return;
		let current = true;
		void (async () => {
			await waitForCommittedPaint();
			if (!current) return;
			const result = await window.agent567.agentBridge.saved({ client, hostId, project });
			if (current) {
				setSaved(result);
				setSavedError(undefined);
			}
		})().catch((failure: unknown) => {
			if (current) setSavedError(errorText(failure));
		});
		return () => {
			current = false;
		};
	}, [client, hostId, isLocal, project, savedRevision]);

	async function loadMore() {
		if (loading || !sessions.nextCursor) return;
		setLoading(true);
		setError(undefined);
		try {
			const page = await window.agent567.agentBridge.catalog(scope, sessions.nextCursor);
			setSessions({
				nextCursor: page.nextCursor,
				sessions: [
					...new Map([...sessions.sessions, ...page.sessions].map((row) => [sessionKey(row), row])).values(),
				],
			});
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setLoading(false);
		}
	}

	async function createSession() {
		if (creating || historyOnly || (scope.client !== "opencode" && scope.client !== "antigravity")) return;
		setCreating(true);
		setCreateError(undefined);
		try {
			const created = await window.agent567.agentBridge.create(scope);
			setSessions((current) => ({
				...current,
				sessions: [created, ...current.sessions.filter((row) => sessionKey(row) !== sessionKey(created))],
			}));
			onSelect(created);
		} catch (failure) {
			setCreateError(errorText(failure));
		} finally {
			setCreating(false);
		}
	}

	async function showRecent() {
		setRecentError(undefined);
		try {
			setRecent(await window.agent567.agentBridge.recent(scope));
		} catch (failure) {
			setRecentError(errorText(failure));
		}
	}

	function groupFor(row: DesktopAgentSession) {
		if (row.section) return { id: `section:${row.section.id}`, name: row.section.name };
		if (scope.client === "codex" || !row.updatedAt) return { id: "ungrouped", name: t("bridge.ungrouped") };
		return Date.now() - row.updatedAt < 7 * 86_400_000
			? { id: "recent", name: t("bridge.recentGroup") }
			: { id: "earlier", name: t("bridge.olderGroup") };
	}
	function sessionRow(row: DesktopAgentSession, detail: string) {
		const meta = [
			detail,
			row.modelProvider && row.model ? `${row.modelProvider}/${row.model}` : row.model,
			row.updatedAt ? new Date(row.updatedAt).toLocaleString() : undefined,
		].filter(Boolean);
		return (
			<li key={sessionKey(row)}>
				<Button
					type="button"
					variant="ghost"
					className="group h-auto w-full min-w-0 justify-between gap-4 rounded-none px-4 py-3 text-left focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
					onClick={(event) => {
						listTrigger.current = event.currentTarget;
						onSelect(row);
					}}
				>
					<span className="flex min-w-0 flex-1 flex-col gap-1">
						<span className="truncate text-sm font-medium text-foreground">{row.title || row.displayId}</span>
						<span className="truncate text-xs text-muted-foreground">{meta.join(" · ") || row.displayId}</span>
					</span>
					<span
						aria-hidden="true"
						className="icon-[solar--alt-arrow-right-linear] size-4 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-primary"
					/>
				</Button>
			</li>
		);
	}
	const rows = sessions.sessions.map((row) => ({ row, section: groupFor(row) }));
	const groups = new Map(rows.map(({ section }) => [section.id, section.name]));
	const term = query.trim().toLowerCase();
	const savedSelection = selected && saved?.find((row) => sessionKey(row) === sessionKey(selected));
	const savedIds = new Set(saved?.map(sessionKey));
	const matching = rows.filter(
		({ row, section }) =>
			(!savedIds.has(sessionKey(row)) || term || group) &&
			(!group || group === section.id) &&
			[row.title, row.displayId, section.name].some((field) => field?.toLowerCase().includes(term)),
	);
	const emptyMessage =
		scope.client === "codex" && rows.length === 0 && !sessions.nextCursor
			? t("bridge.emptyCodexProject")
			: t("bridge.empty");

	return (
		<>
			{selected ? (
				<div className="flex w-full min-w-0 flex-col gap-4">
					<div className="flex min-w-0 flex-wrap items-center gap-3 border-b border-border/60 pb-4">
						<Button ref={backButton} variant="outline" size="sm" className="gap-1.5" onClick={onBack}>
							<span aria-hidden="true" className="icon-[solar--arrow-left-linear] h-4 w-4" />
							{t("bridge.backToSessions")}
						</Button>
						<p className="min-w-0 break-all text-xs text-muted-foreground">{scopeSummary}</p>
					</div>
					<DeliveryPanel
						key={selected.selectionId}
						selection={selected}
						scope={scope}
						permission={permission}
						savedSelectionId={isLocal && saved ? (savedSelection?.selectionId ?? null) : undefined}
						forkedFrom={savedSelection?.forkedFrom ?? selected.forkedFrom}
						onSavedChange={() => setSavedRevision((value) => value + 1)}
						onFork={(forked) => {
							onFork(forked);
							if (isLocal) setSavedRevision((value) => value + 1);
						}}
					/>
				</div>
			) : null}
			{/* Keep native disclosure and the originating row mounted while details are open. */}
			<div hidden={Boolean(selected)}>
				<section
					aria-label={t("bridge.sessions")}
					className="flex w-full min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-4 sm:p-5"
				>
					<div className="flex flex-wrap items-center justify-between gap-3">
						<h2 ref={listHeading} tabIndex={-1} className="text-sm font-semibold text-foreground">
							{t("bridge.sessions")}
						</h2>
						<div className="flex flex-wrap items-center justify-end gap-2">
							<p className="text-xs text-muted-foreground">{t("bridge.selectSession")}</p>
							{!historyOnly && (scope.client === "opencode" || scope.client === "antigravity") ? (
								<Button
									variant="outline"
									size="sm"
									disabled={creating}
									onClick={() => void createSession()}
								>
									{t(creating ? "bridge.creatingSession" : "bridge.createSession")}
								</Button>
							) : null}
						</div>
					</div>
					{!historyOnly && (scope.client === "opencode" || scope.client === "antigravity") ? (
						<p className="text-xs text-muted-foreground">{t("bridge.createSessionHelp")}</p>
					) : null}
					{isLocal && (saved?.length || savedError) ? (
						<div className="space-y-2">
							<h3 className="text-xs font-medium text-muted-foreground">{t("bridge.savedSessions")}</h3>
							{savedError ? (
								<p role="alert" className="break-words text-xs text-destructive">
									{savedError}
								</p>
							) : null}
							{saved?.length ? (
								<ul
									className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border bg-background"
									aria-label={t("bridge.savedSessions")}
								>
									{saved.map((row) =>
										sessionRow(row, t(row.forkedFrom ? "bridge.dedicatedBranch" : "bridge.savedSession")),
									)}
								</ul>
							) : null}
						</div>
					) : null}
					{!historyOnly ? (
						<div className="grid min-w-0 gap-3 @lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
							<Filter label={t("bridge.search")}>
								<Input
									type="search"
									value={query}
									onChange={(event) => setQuery(event.target.value)}
									aria-label={t("bridge.search")}
									placeholder={t("bridge.search")}
								/>
							</Filter>
							<Filter label={t("bridge.group")}>
								<select className={SELECT} value={group} onChange={(event) => setGroup(event.target.value)}>
									<option value="">{t("bridge.allGroups")}</option>
									{[...groups].map(([id, name]) => (
										<option key={id} value={id}>
											{name}
										</option>
									))}
								</select>
							</Filter>
						</div>
					) : null}
					{error ? (
						<p role="alert" className="break-words text-sm text-destructive">
							{error}
						</p>
					) : null}
					{createError ? (
						<p role="alert" className="break-words text-sm text-destructive">
							{createError}
						</p>
					) : null}
					{loading ? (
						<p role="status" className="text-sm text-muted-foreground">
							{t("bridge.loading")}
						</p>
					) : null}
					{historyOnly ? <p className="text-xs text-muted-foreground">{t("bridge.archiveHelp")}</p> : null}
					{!historyOnly && !loading && !error && matching.length === 0 && (!saved?.length || term || group) ? (
						<p className="text-sm text-muted-foreground">
							{term || group ? t("bridge.noMatchingSessions") : emptyMessage}
						</p>
					) : null}
					{matching.length > 0 ? (
						<ul className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border bg-background">
							{matching.map(({ row, section }) => sessionRow(row, section.name))}
						</ul>
					) : null}
					{sessions.nextCursor ? (
						<div className="flex justify-start">
							<Button variant="outline" size="sm" disabled={loading} onClick={() => void loadMore()}>
								{t("bridge.more")}
							</Button>
						</div>
					) : null}
					<details
						className="border-t border-border pt-3 text-sm"
						onToggle={(event) => {
							if (event.currentTarget.open) void showRecent();
						}}
					>
						<summary className="cursor-pointer font-medium">{t("bridge.recent")}</summary>
						<div className="mt-2 space-y-2">
							<Button variant="outline" size="sm" onClick={() => void showRecent()}>
								{t("bridge.refreshDeliveries")}
							</Button>
							{recentError ? (
								<p role="alert" className="break-words text-destructive">
									{recentError}
								</p>
							) : null}
							{recent.map((delivery) => (
								<DeliverySummary
									key={`${delivery.sessionId}:${delivery.requestId}`}
									delivery={delivery}
									showSession
								/>
							))}
							{!recentError && recent.length === 0 ? (
								<p className="text-muted-foreground">{t("bridge.noDeliveries")}</p>
							) : null}
						</div>
					</details>
				</section>
			</div>
		</>
	);
}

export function AgentBridgePage({ onFindConnectors }: { onFindConnectors?: (query: string) => void }) {
	const { t } = useTranslation(["project", "settings"]);
	const permission = useExternalAgentPermission("agentBridgeSendEnabled");
	const approvalPermission = useExternalAgentApprovalMode();
	const [data, setData] = useState<DesktopAgentSources>();
	const [error, setError] = useState<string>();
	const [loading, setLoading] = useState(true);
	const [hostId, setHostId] = useState<string | null>(null);
	const [project, setProject] = useState("");
	const [client, setClient] = useState<DesktopAgentScope["client"]>("codex");
	const [generation, setGeneration] = useState(0);
	const [detail, setDetail] = useState<{ session: DesktopAgentSession }>();
	const scrollRef = useRef<HTMLDivElement>(null);
	const listScrollTop = useRef<number | undefined>(undefined);

	function refresh() {
		setDetail(undefined);
		setLoading(true);
		setError(undefined);
		setGeneration((value) => value + 1);
	}

	useEffect(() => {
		let current = true;
		void (async () => {
			await waitForCommittedPaint();
			if (!current) return;
			const sources = await window.agent567.agentBridge.sources();
			if (!current) return;
			setData(sources);
			setClient((previous) =>
				[...sources.clients, ...(sources.historyClients ?? [])].some((item) => item.id === previous)
					? previous
					: (sources.clients[0]?.id ?? "codex"),
			);
		})()
			.catch((failure: unknown) => {
				if (current) setError(errorText(failure));
			})
			.finally(() => {
				if (current) setLoading(false);
			});
		return () => {
			current = false;
		};
	}, [generation]);

	const clients = data?.clients ?? [];
	const archives = data?.historyClients ?? [];
	const projects = data?.projects.filter((item) => item.hostId === hostId) ?? [];
	const selectedProject = projects.find((item) => item.path === project);
	const selectedClient = clients.find((item) => item.id === client);
	const selectedArchive = archives.find((item) => item.id === client);
	const projectPath = selectedProject?.path;
	const clientId = selectedClient?.id ?? selectedArchive?.id;
	const scope = useMemo(
		() => (projectPath && clientId ? { hostId, project: projectPath, client: clientId } : undefined),
		[hostId, projectPath, clientId],
	);
	const selected = scope ? detail?.session : undefined;
	const hostLabel = hostId ? (data?.hosts.find((host) => host.id === hostId)?.label ?? hostId) : t("bridge.local");
	const projectLabel = selectedProject
		? selectedProject.name
			? `${selectedProject.name} · ${selectedProject.path}`
			: selectedProject.path
		: "";
	const clientLabel = selectedClient
		? selectedClient.id === "codex"
			? t("bridge.builtInClient", { label: selectedClient.label })
			: selectedClient.label
		: (selectedArchive?.label ?? client);
	const scopeSummary = [hostLabel, projectLabel, clientLabel].filter(Boolean).join(" / ");

	useLayoutEffect(() => {
		const scroller = scrollRef.current;
		if (!scroller) return;
		if (detail) {
			scroller.scrollTop = 0;
		} else if (listScrollTop.current !== undefined) {
			scroller.scrollTop = listScrollTop.current;
			listScrollTop.current = undefined;
		}
	}, [detail]);

	function openSession(row: DesktopAgentSession) {
		listScrollTop.current = scrollRef.current?.scrollTop;
		setDetail({ session: row });
	}

	return (
		<div ref={scrollRef} className="w-full min-h-0 min-w-0 flex-1 overflow-y-auto">
			<div className="@container mx-auto w-full min-w-0 max-w-[800px] px-4 pt-6 pb-8 sm:px-8">
				{!selected ? <div>
					<WorkspacePageHeader
						title={t("settings:extensions.agentBridge.label")}
						description={t("bridge.settingsDescription")}
						className="mb-6"
					/>
					<SettingSection section={{ id: "agent-bridge-target" }} title={t("bridge.targetTitle")}>
						<div className="space-y-3 p-4">
							<div className="grid gap-3 @xl:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)]">
								<Filter label={t("bridge.host")}>
									<select
										className={SELECT}
										value={hostId ?? ""}
										onChange={(event) => {
											setHostId(event.target.value || null);
											setProject("");
										}}
									>
										<option value="">{t("bridge.local")}</option>
										{data?.hosts.map((host) => (
											<option key={host.id} value={host.id}>
												{host.label}
											</option>
										))}
									</select>
								</Filter>
								<Filter label={t("bridge.project")}>
									<select
										className={SELECT}
										value={selectedProject?.path ?? ""}
										onChange={(event) => {
											setProject(event.target.value);
										}}
									>
										<option value="">{t("bridge.selectProject")}</option>
										{projects.map((item) => (
											<option key={item.path} value={item.path}>
												{item.name ? `${item.name} · ${item.path}` : item.path}
											</option>
										))}
									</select>
								</Filter>
								<Filter label={t("bridge.client")}>
									<select
										className={SELECT}
										value={client}
										onChange={(event) => {
											const next = [...clients, ...archives].find((item) => item.id === event.target.value);
											if (next) {
												setClient(next.id);
											}
										}}
									>
										{clients.map(({ id, label }) => (
											<option key={id} value={id}>
												{id === "codex" ? t("bridge.builtInClient", { label }) : label}
											</option>
										))}
										{archives.length ? (
											<optgroup label={t("bridge.archiveClients")}>
												{archives.map(({ id, label }) => (
													<option key={id} value={id}>
														{label}
													</option>
												))}
											</optgroup>
										) : null}
									</select>
								</Filter>
							</div>
							{!hostId && selectedClient ? (
								<details key={client} open={!selectedClient.detectedExecutable}>
									<summary className={SUMMARY}>
										{t("bridge.cliSettings")}
										<span className="ml-2 text-xs font-normal text-muted-foreground">
											{t(selectedClient.detectedExecutable ? "bridge.cliDetected" : "bridge.cliNotDetected")}
										</span>
									</summary>
									<ClientExecutableControl client={client} clientInfo={selectedClient} onChanged={refresh} />
								</details>
							) : null}
							{hostId && !selectedArchive ? (
								<p className="text-[12px] text-muted-foreground">{t("bridge.sshCliHelp")}</p>
							) : null}
							<div className="flex flex-wrap items-center justify-between gap-3">
								<div className="min-w-0 flex-1 basis-48 text-[12px] text-muted-foreground">
									{error ? (
										<p role="alert" className="break-words text-destructive">
											{error}
										</p>
									) : null}
									{loading ? <p role="status">{t("bridge.loading")}</p> : null}
									{!loading && !error && !selectedProject ? (
										<p>{t(hostId && projects.length === 0 ? "bridge.noProjectOnHost" : "bridge.projectHelp")}</p>
									) : null}
									{!loading && data && clients.length === 0 ? (
										<p role="alert">{t("bridge.noClients")}</p>
									) : null}
								</div>
								<Button
									variant="outline"
									size="sm"
									disabled={loading}
									title={t("bridge.refreshHint")}
									onClick={refresh}
								>
									{t("bridge.refreshSources")}
								</Button>
							</div>
						</div>
					</SettingSection>
				</div> : null}
			{scope ? (
				<CatalogWorkspace
					key={JSON.stringify([scope, generation, Boolean(selectedArchive)])}
					scope={scope}
					scopeSummary={scopeSummary}
					historyOnly={Boolean(selectedArchive)}
					permission={permission}
					selected={selected}
					onSelect={openSession}
					onBack={() => setDetail(undefined)}
					onFork={(forked) => {
						// A completed fork may navigate only from the detail visit that started it.
						setDetail((current) => (current && current === detail ? { session: forked } : current));
					}}
				/>
			) : null}
				{!selected ? <div className="mt-4">
				<details className="rounded-lg border border-border/70">
						<summary className={SUMMARY}>
							{t("bridge.permissionsTitle")}
							{permission.enabled !== undefined ? (
								<span className="ml-2 text-xs font-normal text-muted-foreground">
									{t(permission.enabled ? "bridge.sendEnabled" : "bridge.readOnly")}
								</span>
							) : null}
							{approvalPermission.mode ? (
								<span className="ml-2 text-xs font-normal text-muted-foreground">
									{t(`settings:extensions.agentBridge.approvalModes.${approvalPermission.mode}`)}
								</span>
							) : null}
						</summary>
						<div className="divide-y divide-border/70 border-t border-border/70">
							<div><ExternalAgentPermissionSetting permission={permission} setting="send" /></div>
							<div><ExternalAgentPermissionSetting permission={approvalPermission} setting="approval" /></div>
						</div>
					</details>
					<details className="mt-2 rounded-lg border border-border/70" open={Boolean(data && projects.length === 0)}>
						<summary className={SUMMARY}>{t("bridge.guideTitle")}</summary>
						<div className="max-w-prose space-y-2 px-3 pb-3 text-[13px] leading-relaxed text-muted-foreground">
							<ol className="list-decimal space-y-1 pl-5">
								<li>{t("bridge.guideStep1")}</li>
								<li>{t("bridge.guideStep2")}</li>
								<li>{t("bridge.guideStep3")}</li>
							</ol>
							<p>{t("bridge.modelGuide")}</p>
							{onFindConnectors ? (
								<Button variant="outline" size="sm" onClick={() => onFindConnectors(t("bridge.connectorSearch"))}>
									{t("bridge.findConnectors")}
								</Button>
							) : null}
						</div>
					</details>
				</div> : null}
			</div>
		</div>
	);
}
