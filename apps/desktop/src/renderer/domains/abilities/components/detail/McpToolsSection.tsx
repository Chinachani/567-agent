import type { McpAvailableTool } from "@preload/api-types/mcp";
import { Button } from "@shared/components/ui/button";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMcpToolsModel } from "../../hooks/useMcpToolsModel";
import type { AbilitiesModel, McpAbility } from "../../types";

export function McpToolsSection({
	item,
	model,
}: {
	item: McpAbility;
	model: Pick<AbilitiesModel, "mcp" | "configure" | "edit">;
}): JSX.Element {
	const { t } = useTranslation("abilities");
	const server = model.mcp.config?.mcpServers[item.serverName];
	const enabled = item.installed && item.enabled && !item.setupRequired;
	const state = useMcpToolsModel(item.serverName, enabled, server);
	const pinned = new Set(server?.pinnedTools);
	const tools = enabled && state.phase === "ready" ? state.tools : [];
	const available = new Set(tools.map((tool) => tool.name));
	const missing = [...pinned].filter((name) => !available.has(name));
	return (
		<section className="flex flex-col gap-4" aria-label={t("mcp.tools.title")}>
			<div className="flex items-center gap-3">
				<span className="icon-[solar--code-square-linear] h-4 w-4 text-primary" aria-hidden="true" />
				<h2 className="text-[15px] font-semibold text-foreground">{t("mcp.tools.title")}</h2>
				{state.phase === "ready" ? (
					<span className="rounded-full bg-muted px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
						{state.tools.length}
					</span>
				) : null}
				<span className="h-px flex-1 bg-border/40" aria-hidden="true" />
			</div>
			{!item.installed || !item.enabled || item.setupRequired ? (
				<p className="text-[12px] text-muted-foreground">
					{t(
						!item.installed
							? "mcp.tools.installFirst"
							: !item.enabled
								? "mcp.tools.enableFirst"
								: "mcp.tools.setupFirst",
					)}
				</p>
			) : state.phase === "loading" ? (
				<p role="status" className="flex items-center gap-2 text-[12px] text-muted-foreground">
					<span className="icon-[solar--refresh-linear] h-3.5 w-3.5 animate-spin" aria-hidden="true" />
					{t("mcp.tools.loading")}
				</p>
			) : state.phase === "error" ? (
				<div className="flex flex-wrap items-start justify-between gap-3 rounded-lg bg-destructive/10 p-3">
					<div role="alert" className="min-w-0 text-[12px] text-destructive">
						<p>{t("mcp.tools.error")}</p>
						{state.error ? (
							<p className="mt-2 whitespace-pre-wrap break-words font-mono leading-relaxed">{state.error}</p>
						) : null}
					</div>
					<div className="flex flex-wrap gap-2">
						{item.canConfigure && (
							<Button variant="outline" size="sm" onClick={() => model.configure(item)}>
								{t("actions.configure")}
							</Button>
						)}
						{!item.canConfigure && item.canEdit && (
							<Button variant="outline" size="sm" onClick={() => model.edit(item)}>
								{t("actions.edit")}
							</Button>
						)}
						<Button variant="outline" size="sm" onClick={state.retry}>
							{t("mcp.tools.retry")}
						</Button>
					</div>
				</div>
			) : state.tools.length === 0 && !pinned.size ? (
				<p className="text-[12px] text-muted-foreground">{t("mcp.tools.empty")}</p>
			) : null}
			{tools.some((tool) => !tool.appOnly) && (
				<p className="text-[12px] text-muted-foreground">{t("mcp.tools.pinHint")}</p>
			)}
			{(!enabled || state.phase !== "loading") && (tools.length > 0 || missing.length > 0) && (
				<McpToolList
					key={item.serverName}
					tools={[...tools, ...missing.map((name) => ({ name, description: t("mcp.tools.unavailable") }))]}
					pinned={pinned}
					saving={model.mcp.saving}
					onPin={(name, value) => model.mcp.onSetToolPinned(item.serverName, name, value)}
				/>
			)}
		</section>
	);
}

function McpToolList({
	tools,
	pinned,
	saving,
	onPin,
}: {
	tools: McpAvailableTool[];
	pinned: ReadonlySet<string>;
	saving: boolean;
	onPin: (name: string, pinned: boolean) => Promise<void>;
}): JSX.Element {
	const { t } = useTranslation("abilities");
	const [pending, setPending] = useState<string>();
	const [failed, setFailed] = useState<string>();
	async function toggle(name: string) {
		if (pending || saving) return;
		setPending(name);
		setFailed(undefined);
		try {
			await onPin(name, !pinned.has(name));
		} catch {
			setFailed(name);
		} finally {
			setPending(undefined);
		}
	}
	return (
		<ul className="divide-y divide-border/40 rounded-xl border border-border/50 bg-card/40 px-4">
			{tools.map(({ name, description, appOnly }) => {
				const isPinned = pinned.has(name);
				return (
					<li key={name} className="py-3">
						<div className="flex items-center justify-between gap-3">
							<h3 className="min-w-0 break-all font-mono text-[12px] font-semibold text-foreground">{name}</h3>
							{(!appOnly || isPinned) && (
								<Button
									type="button"
									variant={isPinned ? "secondary" : "ghost"}
									size="sm"
									className="shrink-0"
									aria-label={t(isPinned ? "mcp.tools.unpinLabel" : "mcp.tools.pinLabel", { name })}
									aria-busy={pending === name}
									aria-disabled={saving || !!pending}
									onClick={() => void toggle(name)}
								>
									<span aria-hidden="true" className="icon-[solar--pin-linear] h-3.5 w-3.5" />
									{t(pending === name ? "mcp.tools.savingPin" : isPinned ? "mcp.tools.unpin" : "mcp.tools.pin")}
								</Button>
							)}
						</div>
						{appOnly && <span className="text-[12px] text-muted-foreground">{t("mcp.tools.appOnly")}</span>}
						<p className="mt-1.5 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-muted-foreground">
							{description || t("mcp.tools.noDescription")}
						</p>
						{failed === name && (
							<p role="alert" className="mt-1.5 text-[12px] text-destructive">
								{t("mcp.tools.pinFailed", { name })}
							</p>
						)}
					</li>
				);
			})}
		</ul>
	);
}
