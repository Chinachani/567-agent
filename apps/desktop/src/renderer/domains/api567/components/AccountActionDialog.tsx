import { Button } from "@shared/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@shared/components/ui/dialog";
import { Input } from "@shared/components/ui/input";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CenterAction } from "@/shared/account-center";
import { displayQuota, quotaUnits } from "../format-balance";
import { formatAmount, type BillingRate } from "@/shared/billing-rate";

export interface Selection {
	action: CenterAction;
	target: string;
	balance?: number;
}
export function AccountActionDialog({
	selection,
	heading,
	billing,
	saving,
	onCancel,
	onConfirm,
}: {
	selection: Selection;
	heading: string;
	billing?: BillingRate;
	saving: boolean;
	onCancel: () => void;
	onConfirm: (value: CenterAction) => void;
}) {
	const { t } = useTranslation("settings");
	const [action, setAction] = useState(selection.action);
	const [review, setReview] = useState(false);
	const [rawValue, setRawValue] = useState("");
	const editing =
		action.kind === "editUser" ||
		action.kind === "editPlan" ||
		action.kind === "editChannel" ||
		action.kind === "deviceNote" ||
		action.kind === "adjustQuota";
	const risky =
		action.kind === "deleteToken" ||
		action.kind === "signOutDevice" ||
		(action.kind === "adjustQuota" && action.mode === "subtract");
	function field(
		key:
			| "name"
			| "username"
			| "displayName"
			| "group"
			| "remark"
			| "priority"
			| "weight"
			| "title"
			| "subtitle"
			| "price"
			| "quota"
			| "purchaseLimit"
			| "note",
		value: string | number,
		maxLength?: number,
		required = false,
	) {
		const numeric = typeof value === "number";
		return (
			<label className="grid min-w-0 gap-1.5 text-sm" key={key}>
				<span>{t(`accountCenter.editFields.${key}`)}</span>
				<Input
					type={numeric ? "number" : "text"}
					required={required || numeric}
					maxLength={maxLength}
					step={key === "price" ? 0.000001 : 1}
					min={numeric && key !== "priority" ? 0 : undefined}
					max={key === "price" ? 9999 : undefined}
					value={numeric && Number.isNaN(value) ? "" : value}
					onChange={(event) =>
						setAction({ ...action, [key]: numeric ? event.target.valueAsNumber : event.target.value })
					}
				/>
			</label>
		);
	}
	function controls() {
		switch (action.kind) {
			case "deviceNote":
				return field("note", action.note, 80);
			case "editUser":
				return (
					<>
						{field("username", action.username, 20, true)}
						{field("displayName", action.displayName, 20)}
						{field("group", action.group, 64, true)}
						{field("remark", action.remark, 255)}
					</>
				);
			case "editChannel":
				return (
					<>
						{field("name", action.name, 128, true)}
						{field("priority", action.priority)}
						{field("weight", action.weight)}
					</>
				);
			case "editPlan":
				return (
					<>
						{field("title", action.title, 128, true)}
						{field("subtitle", action.subtitle, 255)}
						{field("price", action.price)}
						{field("quota", action.quota)}
						{action.quota > 0 && formatAmount(action.quota, billing)}
						{field("purchaseLimit", action.purchaseLimit)}
					</>
				);
			case "adjustQuota":
				return (
					<>
						<div className="flex gap-2">
							{(["add", "subtract"] as const).map((mode) => (
								<Button
									type="button"
									key={mode}
									aria-pressed={action.mode === mode}
									variant={action.mode === mode ? "secondary" : "outline"}
									onClick={() => setAction({ ...action, mode })}
								>
									{t(`accountCenter.${mode}`)}
								</Button>
							))}
						</div>
						<label className="grid gap-1.5 text-sm">
							{t("accountCenter.adjustValue")}
							<Input
								type="number"
								min={1}
								max={Number.MAX_SAFE_INTEGER}
								required
								step={1}
								value={rawValue}
								onChange={(event) => {
									setRawValue(event.target.value);
									setAction({ ...action, value: event.target.valueAsNumber });
								}}
							/>
						</label>
					</>
				);
			default:
				return null;
		}
	}
	const adjusting = action.kind === "adjustQuota";
	const validAmount = adjusting && Number.isSafeInteger(action.value) && action.value > 0;
	const changed = JSON.stringify(action) !== JSON.stringify(selection.action);
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !saving) onCancel();
			}}
		>
			<DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{heading}</DialogTitle>
					<DialogDescription className="break-all">
						{selection.target} {"id" in action ? `#${action.id}` : ""}
					</DialogDescription>
				</DialogHeader>
				<form
					className="grid min-w-0 gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (saving) return;
						if (adjusting && !review) {
							setReview(true);
							return;
						}
						onConfirm(action);
					}}
				>
					<fieldset className="grid min-w-0 gap-3 empty:hidden" disabled={saving || review}>
						{controls()}
					</fieldset>
					{action.kind === "purchasePlan" && (
						<div className="space-y-2 rounded-lg bg-muted p-3 text-sm tabular-nums">
							<p className="text-lg font-medium">
								{action.price} {action.currency}
							</p>
							<p>
								{t("accountCenter.field.duration")} · {action.duration}{" "}
								{action.durationUnit === "year" ||
								action.durationUnit === "month" ||
								action.durationUnit === "day" ||
								action.durationUnit === "hour" ||
								action.durationUnit === "custom"
									? t(`accountCenter.period.${action.durationUnit}`)
									: action.durationUnit}
							</p>
							<p>
								{t("accountCenter.field.usedTotal")} ·{" "}
								{action.quota === 0 ? t("accountCenter.unlimited") : displayQuota(action.quota, billing)}
							</p>
							{selection.balance !== undefined && (
								<p>
									{t("api567Account.quota")} · {displayQuota(selection.balance, billing)}
								</p>
							)}
							{action.reset &&
								(action.reset === "daily" ||
									action.reset === "weekly" ||
									action.reset === "monthly" ||
									action.reset === "custom" ||
									action.reset === "never") && (
									<p>
										{t("accountCenter.field.resetPeriod")} ·{" "}
										{action.reset === "custom"
											? `${action.resetSeconds} ${t("accountCenter.period.custom")}`
											: t(`accountCenter.reset.${action.reset}`)}
									</p>
								)}
							{action.limit > 0 && (
								<p>
									{t("accountCenter.field.purchaseLimit")} · {action.limit}
								</p>
							)}
							{action.upgrade && (
								<p>
									{t("accountCenter.field.group")} · {action.upgrade}
								</p>
							)}
							{action.downgrade && (
								<p>
									{t("accountCenter.expiryGroup")} · {action.downgrade}
								</p>
							)}
							{action.overflow && <p>{t("accountCenter.overflow")}</p>}
						</div>
					)}
					{adjusting && validAmount && (
						<div className="space-y-1 rounded-lg bg-muted p-3 text-sm tabular-nums" role="status">
							<div>
								{t(`accountCenter.${action.mode}`)} · {quotaUnits(action.value)} {formatAmount(action.value, billing)}
							</div>
							{selection.balance !== undefined && (
								<div>
									{t("accountCenter.previewBalance")} {displayQuota(selection.balance, billing)} →{" "}
									{displayQuota(selection.balance + (action.mode === "add" ? action.value : -action.value), billing)}
								</div>
							)}
						</div>
					)}
					<p className="text-sm text-muted-foreground">{t(`accountCenter.impact.${action.kind}`)}</p>
					<div className="flex flex-wrap justify-end gap-2">
						<Button
							type="button"
							variant="ghost"
							disabled={saving}
							onClick={() => (review ? setReview(false) : onCancel())}
						>
							{t(review ? "accountCenter.back" : "accountCenter.cancel")}
						</Button>
						<Button
							type="submit"
							variant={risky ? "destructive" : "default"}
							disabled={saving || (editing && !changed) || (adjusting && !validAmount)}
						>
							{t(
								action.kind === "purchasePlan"
									? "accountCenter.confirmPurchase"
									: adjusting && !review
										? "accountCenter.review"
										: "accountCenter.confirm",
							)}
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}
