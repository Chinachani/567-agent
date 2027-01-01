import type { GitHubInspection, GitHubRepositoryOrigin } from "@preload/api";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import {
	Button,
	Input,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@vetta-org/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { changeSet } from "../lib/plugin-change-set";
import type { AbilitiesModel, PluginAbility } from "../types";
import { PluginInstallSetupDialog } from "./PluginInstallSetupDialog";

export function githubUpdateAddress(origin: GitHubRepositoryOrigin): string {
	if (origin.releaseTag) return origin.repository + "/releases";
	if (!origin.ref) return origin.repository;
	return (
		origin.repository +
		"/tree/" +
		[origin.ref, origin.directory].filter(Boolean).join("/").split("/").map(encodeURIComponent).join("/")
	);
}

function errorKey(error: unknown) {
	const codes = ["address", "notFound", "network", "large", "limited", "unsafe", "expired", "conflict"] as const;
	return codes.find((code) => String(error).includes(`github-install:${code}`)) ?? "failed";
}

export function GitHubInstallDialog({
	model,
	initialAddress = "",
	onClose,
	onBuild,
}: {
	model: AbilitiesModel;
	initialAddress?: string;
	onClose: () => void;
	onBuild: (source: string) => void;
}) {
	const { t } = useTranslation(["abilities", "common"]);
	const [address, setAddress] = useState(initialAddress);
	const [inspection, setInspection] = useState<GitHubInspection>();
	const [phase, setPhase] = useState<"idle" | "checking" | "installing">("idle");
	const [error, setError] = useState<ReturnType<typeof errorKey>>();
	const [selected, setSelected] = useState<string[]>([]);
	const [completed, setCompleted] = useState<string[]>([]);
	const [reviews, setReviews] = useState<Array<{ slug: string; previous?: PluginAbility }>>([]);
	const request = useRef<string | undefined>(undefined);
	function discard() {
		const id = request.current;
		request.current = undefined;
		if (id) void window.agent567.abilities.discardGitHub(id).catch(() => undefined);
	}
	useEffect(() => {
		// Only a user-initiated repository update check opens with a saved address.
		if (initialAddress) void inspect();
		return discard;
	}, []);
	function reset() {
		discard();
		setInspection(undefined);
		setSelected([]);
		setCompleted([]);
		setError(undefined);
		setPhase("idle");
	}
	async function inspect() {
		if (phase !== "idle" || !address.trim()) return;
		reset();
		const id = crypto.randomUUID();
		request.current = id;
		setPhase("checking");
		try {
			await waitForCommittedPaint();
			if (request.current !== id) return;
			const next = await window.agent567.abilities.inspectGitHub(id, address.trim());
			if (request.current === id) setInspection(next);
		} catch (reason) {
			if (request.current === id) setError(errorKey(reason));
		} finally {
			if (request.current === id) setPhase("idle");
		}
	}
	async function install() {
		const id = request.current;
		if (!id || !inspection || phase !== "idle") return;
		setError(undefined);
		setPhase("installing");
		const queue: typeof reviews = [];
		await waitForCommittedPaint();
		try {
			for (const candidate of inspection.candidates) {
				if (!selected.includes(candidate.key) || request.current !== id) continue;
				await window.agent567.abilities.installGitHub(id, candidate.key);
				setCompleted((old) => [...old, candidate.key]);
				setSelected((old) => old.filter((key) => key !== candidate.key));
				if (candidate.type === "plugin") {
					const previous = model.allItems.find(
						(item): item is PluginAbility => item.type === "plugin" && item.installed && item.slug === candidate.slug,
					);
					queue.push({ slug: candidate.slug, previous });
				}
			}
		} catch (reason) {
			setError(errorKey(reason));
		}
		try {
			await model.refreshLocalInstallState();
			if (request.current === id) setReviews(queue);
		} catch {
			setError("failed");
		} finally {
			if (request.current === id) setPhase("idle");
		}
	}
	const review = reviews[0];
	const plugin =
		review &&
		model.allItems.find(
			(item): item is PluginAbility =>
				item.type === "plugin" && item.installed && item.slug === review.slug && Boolean(item.repositoryOrigin),
		);
	if (plugin) {
		const previous = review.previous;
		const item: PluginAbility = previous
			? {
					...plugin,
					setupMode: "update",
					permissionChanges: changeSet(previous.permissions, plugin.permissions),
					commandChanges: changeSet(previous.commands, plugin.commands),
				}
			: { ...plugin, setupMode: "install" };
		return (
			<PluginInstallSetupDialog
				key={plugin.id}
				item={item}
				model={model}
				onClose={() => setReviews((old) => old.slice(1))}
			/>
		);
	}
	const busy = phase !== "idle";
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && phase !== "installing") onClose();
			}}
		>
			<DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{t("github.title")}</DialogTitle>
					<DialogDescription>{t("github.hint")}</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-wrap items-end gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						void inspect();
					}}
				>
					<label className="min-w-0 flex-1 basis-64 text-[12px]">
						{t("github.address")}
						<Input
							value={address}
							disabled={phase === "installing"}
							maxLength={2048}
							onChange={(event) => {
								reset();
								setAddress(event.target.value);
							}}
							placeholder={t("github.example")}
							className="mt-1"
						/>
					</label>
					<Button type="submit" disabled={busy || !address.trim()} variant="outline">
						{t("github.inspect")}
					</Button>
				</form>
				{error && (
					<p role="alert" className="text-[12px] text-destructive">
						{t(`github.errors.${error}`)}
					</p>
				)}
				<div role="status" className="break-all text-[12px] text-muted-foreground">
					{busy
						? t(`github.${phase}`)
						: inspection?.candidates.length === 0
							? t("github.empty")
							: inspection?.repository}
					{completed.length > 0 && <p>{t("github.completed", { count: completed.length })}</p>}
				</div>
				{inspection && inspection.candidates.length > 0 && (
					<>
						<ul className="max-h-[40vh] divide-y divide-border overflow-y-auto">
							{inspection.candidates.map((candidate) => {
								const { key, slug, title, directory, version } = candidate;
								const status = completed.includes(key) ? "installed" : candidate.status;
								const selectable = status === "available" || status === "update";
								return (
									<li key={key} className="py-2">
										<label className="flex items-start gap-3">
											<input
												type="checkbox"
												className="mt-1 shrink-0 accent-primary"
												disabled={busy || !selectable}
												checked={selected.includes(key)}
												onChange={(event) =>
													setSelected(
														event.target.checked ? [...selected, key] : selected.filter((value) => value !== key),
													)
												}
											/>
											<span className="min-w-0 flex-1 break-words text-[12px]">
												<span className="block text-[13px] font-medium">
													{title} {version}
												</span>
												<span className="block break-all text-muted-foreground">
													{t(`type.${candidate.type}`)} {slug} / {candidate.releaseTag ?? (directory || ".")}
												</span>
												{candidate.description && <span className="line-clamp-2">{candidate.description}</span>}
												{candidate.permissions.length > 0 && (
													<span className="block break-all">
														{t("github.permissions", { list: candidate.permissions.join(", ") })}
													</span>
												)}
												{candidate.commands.length > 0 && (
													<span className="block break-all">
														{t("github.commands", { list: candidate.commands.join(", ") })}
													</span>
												)}
												{status !== "available" && (
													<span className="block font-medium">{t(`github.status.${status}`)}</span>
												)}
											</span>
										</label>
										{status === "source" && (
											<Button
												variant="ghost"
												size="sm"
												disabled={busy}
												onClick={() =>
													onBuild([inspection.repository, inspection.ref, directory, slug].filter(Boolean).join(" / "))
												}
											>
												{t("github.build")}
											</Button>
										)}
									</li>
								);
							})}
						</ul>
						<p className="text-[12px] text-muted-foreground">{t("github.trust")}</p>
					</>
				)}
				<DialogFooter>
					<Button variant="ghost" disabled={phase === "installing"} onClick={onClose}>
						{completed.length ? t("github.done") : t("common:actions.cancel")}
					</Button>
					{inspection && inspection.candidates.length > 0 && (
						<Button variant="primary" disabled={busy || !selected.length} onClick={() => void install()}>
							{t("github.install", { count: selected.length })}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
