import { SkillDefaultIcon, SkillTypeIcon } from "@vetta-org/theme-ui/skills";
import { cn } from "@vetta-org/ui";
import { useState } from "react";
import type { AbilityType } from "@shared/lib/api";
import { ABILITY_TYPE_ICON, isIconifyIcon, isRenderableImageIcon } from "../lib/ability-presentation";

/**
 * 统一图标三态：空=按 type 落默认图 / `solar:xxx`=Iconify / 其余=图片 URL。
 * 图片加载失败自动退回默认图（插件包内图在插件重载期间可能短暂 404）。
 */
export function AbilityIcon({
	icon,
	type,
	className,
	iconClassName = "h-5 w-5",
}: {
	icon?: string;
	type: AbilityType;
	className?: string;
	iconClassName?: string;
}): JSX.Element {
	const [image, setImage] = useState<{ src: string; loaded: boolean }>();
	const current = icon === image?.src ? image : undefined;
	const showImage = isRenderableImageIcon(icon) && current?.loaded !== false;

	return (
		<div
			className={cn(
				"relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/40 bg-accent/50 text-foreground",
				className,
			)}
		>
			{showImage && icon ? (
				/* 首屏最多几十张远程图标：懒加载 + 异步解码，避免首开时集中抢主线程与网络。 */
				<img
					key={icon}
					src={icon}
					referrerPolicy="no-referrer"
					fetchPriority="low"
					onLoad={() => setImage({ src: icon, loaded: true })}
					alt=""
					loading="lazy"
					decoding="async"
					className={cn("absolute inset-0 h-full w-full object-contain", !current?.loaded && "opacity-0")}
					onError={() => setImage({ src: icon, loaded: false })}
				/>
			) : null}
			{current?.loaded ? null : isIconifyIcon(icon) ? (
				<SkillTypeIcon icon={icon} className={iconClassName} />
			) : type === "skill" ? (
				<SkillDefaultIcon className={iconClassName} />
			) : (
				<span className={cn(iconClassName, ABILITY_TYPE_ICON[type], "text-muted-foreground")} />
			)}
		</div>
	);
}
