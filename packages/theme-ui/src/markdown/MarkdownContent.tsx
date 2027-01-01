import { remarkResourceLinks } from "./resource-links";
import { remarkArtifactTrees } from "./artifact-tree";
import { ResourceMenu } from "./ResourceMenu";
import { ArtifactFiles, artifactFiles } from "./ArtifactFiles";
import { MarkdownHostProvider } from "./host";
import type { MarkdownHost } from "./host";
import { rehypeMarkdownLayout, tableColumn } from "./layout";
import { MarkdownImage } from "./MarkdownImage";
import { createContext, memo, useContext, useMemo, useRef } from "react";
import type { JSX } from "react";
import { SafeMarkdown } from "./SafeMarkdown";
import type { Components, Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { BuiltinCodeBlock, Formula } from "./builtin-renderers";
import { richRemarkPlugins } from "./rich-syntax";
import { SvgPreview } from "./SvgPreview";
import { defaultRichContentLabels } from "./rich-labels";
import type { MarkdownLabels } from "./rich-labels";
import { useRenderSnapshot } from "./use-render-snapshot";
export type { MarkdownLabels } from "./rich-labels";
import {
	MarkdownTable,
	MarkdownTableBody,
	MarkdownTableCell,
	MarkdownTableHead,
	MarkdownTableHeaderCell,
	MarkdownTableRow,
} from "../shared/MarkdownTable";
import { SkillTypeIcon } from "../skills/skill-icon";
import { InlineTokenChip } from "./InlineTokenChip";
import { WebsiteIcon } from "./WebsiteIcon";
import { chatUrlTransform, classifyMarkdownLink, normalizeLocalFileLinksInMarkdown } from "./markdown-link";
import { BATCHED_REPLY_LENGTH, useStreamingDisplayText, rehypeStreamingChunks } from "./streaming";
import {
	INLINE_TOKEN_TAG,
	rehypeInlineTokens,
	remarkInlineTokenAnnotations,
	projectAnnotationsToNormalizedMarkdown,
} from "./inline-tokens";
import type { InlineTokenSupport } from "./inline-tokens";
import type { HastElement } from "./nodes";
import { useMarkdownDefinition } from "./definition";
import type { MarkdownDefinition } from "./definition";
import { splitStableMarkdownBlocks } from "./stable-blocks";
import { projectTaskNotifications } from "./task-notifications";

/** 文件 / 链接 badge 的公共样式：半透明主题色底 + 主题色描边与文字。 */
const LINK_BADGE_CLASS =
	"inline-flex max-w-full items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-px align-middle text-[13px] font-medium text-primary no-underline transition-colors hover:bg-primary/20";

const remarkPlugins = [remarkGfm, ...richRemarkPlugins];
const assistantRemarkPlugins = [...remarkPlugins, remarkResourceLinks, remarkArtifactTrees];

const MarkdownCodeLiveContext = createContext(false);

function cn(...parts: Array<string | false | null | undefined>): string {
	return parts.filter(Boolean).join(" ");
}

export interface MarkdownContentProps {
	host?: MarkdownHost;
	definition?: MarkdownDefinition;
	text: string;
	isStreamingTail?: boolean;
	className?: string;
	theme: "light" | "dark";
	labels: MarkdownLabels;
	getFileIconClass: (fileName: string) => string;
	onOpenFile: (path: string) => void;
	onOpenUrl: (url: string) => void;
	/** 传入即启用行内 token 渲染；仅用户消息需要，助手 markdown 不受影响。 */
	inlineTokens?: InlineTokenSupport;
}

/** 绝对路径形式的链接文字（POSIX、Windows 盘符、UNC、~/）。相对路径保留原样，用于同名文件的区分。 */
const ABSOLUTE_PATH_LABEL = /^(?:\/|[A-Za-z]:[\\/]|\\\\|~\/)/;

function basename(path: string): string {
	const normalized = path.replace(/[\\/]+$/, "");
	const idx = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
	return idx === -1 ? normalized : normalized.slice(idx + 1);
}

interface MarkdownDocumentProps {
	animateChunks: boolean;
	components: Components;
	definition: MarkdownDefinition;
	inlineTokens?: InlineTokenSupport;
	live: boolean;
	text: string;
}

/**
 * 一块已经冻结或仍在增长的 markdown。独立 memo：流式时只有 tail 的 `text` 变，
 * 已提交块不会跟着整篇重跑 remark；流式结束后分块结构保持不变，已提交块不会重挂。
 */
const MarkdownDocument = memo(function MarkdownDocument({
	animateChunks,
	components,
	definition,
	inlineTokens,
	live,
	text,
}: MarkdownDocumentProps): JSX.Element {
	const hasStructuredAnnotations = inlineTokens?.annotations !== undefined;
	const rehypePlugins = useMemo(() => {
		const plugins: NonNullable<Options["rehypePlugins"]> = [...(definition.rehypePlugins ?? [])];
		plugins.push(rehypeMarkdownLayout);
		if (animateChunks) plugins.push(rehypeStreamingChunks);
		if (inlineTokens && !hasStructuredAnnotations) plugins.push(() => rehypeInlineTokens(inlineTokens.parse));
		return plugins.length > 0 ? plugins : undefined;
	}, [animateChunks, hasStructuredAnnotations, inlineTokens, definition]);
	const markdownSource = useMemo(() => normalizeLocalFileLinksInMarkdown(text), [text]);
	const normalizedAnnotations = useMemo(
		() =>
			inlineTokens?.annotations
				? projectAnnotationsToNormalizedMarkdown(text, markdownSource, inlineTokens.annotations)
				: undefined,
		[text, inlineTokens?.annotations, markdownSource],
	);
	const baseRemarkPlugins = inlineTokens ? remarkPlugins : assistantRemarkPlugins;
	const activeRemarkPlugins = useMemo(
		() =>
			normalizedAnnotations?.length
				? [
						...baseRemarkPlugins,
						...(definition.remarkPlugins ?? []),
						() => remarkInlineTokenAnnotations(normalizedAnnotations),
					]
				: [...baseRemarkPlugins, ...(definition.remarkPlugins ?? [])],
		[normalizedAnnotations, definition, baseRemarkPlugins],
	);
	const resolvedComponents = useMemo(
		() => ({ ...components, ...definition.components, ...definition.elements }),
		[components, definition],
	);
	return (
		<MarkdownCodeLiveContext.Provider value={live}>
			<SafeMarkdown
				source={text}
				live={live}
				remarkPlugins={activeRemarkPlugins}
				rehypePlugins={rehypePlugins}
				components={resolvedComponents}
				urlTransform={chatUrlTransform}
			>
				{markdownSource}
			</SafeMarkdown>
		</MarkdownCodeLiveContext.Provider>
	);
});

/**
 * Memo'd markdown renderer for chat text blocks. Host injects file/url handlers and theme.
 *
 * `components` 映射的函数引用必须在 streaming 期间保持稳定：React 把 components.p 等
 * 当成元素类型；引用一变就会整树 remount，`.streaming-chunk` 的 CSS 入场动画对已有
 * 文本整段重播，表现为 text block 高频闪烁。labels / 回调通过 ref 读取，不进 deps。
 */
export const MarkdownContent = memo(function MarkdownContent({
	text,
	isStreamingTail = false,
	className,
	theme,
	labels,
	getFileIconClass,
	onOpenFile,
	onOpenUrl,
	inlineTokens,
	definition: definitionOverride,
	host,
}: MarkdownContentProps): JSX.Element {
	const inheritedDefinition = useMarkdownDefinition();
	const definition = definitionOverride ?? inheritedDefinition;
	const definitionRef = useRef(definition);
	definitionRef.current = definition;
	// Coalesce before scanning task wrappers, splitting documents or starting rich renderers.
	const batched = !inlineTokens && text.length >= BATCHED_REPLY_LENGTH;
	const batch = useRenderSnapshot(
		text,
		true,
		isStreamingTail && batched,
		text.length >= 50_000 ? 320 : text.length >= 4096 ? 120 : 80,
	);
	// A replacement belongs on screen immediately, even if an append is still queued.
	const snapshot = text.startsWith(batch) ? batch : text;
	const notificationLabel = labels.backgroundTask;
	const projectedText = useMemo(
		() => (!inlineTokens && notificationLabel ? projectTaskNotifications(snapshot, notificationLabel) : snapshot),
		[snapshot, inlineTokens, notificationLabel],
	);
	const { displayText, animateChunks } = useStreamingDisplayText(projectedText, isStreamingTail);
	const frozenBlocksRef = useRef(false);
	if (isStreamingTail && !inlineTokens) frozenBlocksRef.current = true;
	const splitDocuments = (frozenBlocksRef.current || batched) && !inlineTokens;

	const labelsRef = useRef(labels);
	const getFileIconClassRef = useRef(getFileIconClass);
	const onOpenFileRef = useRef(onOpenFile);
	const onOpenUrlRef = useRef(onOpenUrl);
	const inlineTokensRef = useRef(inlineTokens);
	labelsRef.current = labels;
	getFileIconClassRef.current = getFileIconClass;
	onOpenFileRef.current = onOpenFile;
	onOpenUrlRef.current = onOpenUrl;
	inlineTokensRef.current = inlineTokens;

	const components = useMemo<Components>(
		() => ({
			h1: ({ children }) => (
				<h1 className="mb-3 mt-4 text-[20px] font-bold leading-tight text-foreground">{children}</h1>
			),
			h2: ({ children }) => (
				<h2 className="mb-2 mt-3.5 text-[17px] font-bold leading-tight text-foreground">{children}</h2>
			),
			h3: ({ children }) => (
				<h3 className="mb-2 mt-3 text-[15px] font-semibold leading-tight text-foreground">{children}</h3>
			),
			h4: ({ children }) => <h4 className="mb-1.5 mt-2.5 text-[14px] font-semibold text-foreground">{children}</h4>,
			p: ({ children }) => <p className="my-1.5 text-[14px] leading-[1.6] text-foreground">{children}</p>,
			ul: ({ node, children }) => {
				const files = artifactFiles(node);
				return files ? (
					<ArtifactFiles
						files={files}
						labels={labelsRef.current}
						icon={(name) => getFileIconClassRef.current(name)}
						open={(path) => onOpenFileRef.current(path)}
					/>
				) : (
					<ul className="md-bullet-list my-1.5 text-[14px] leading-[1.6] text-foreground">{children}</ul>
				);
			},
			ol: ({ children }) => (
				<ol className="my-1.5 ml-4 list-decimal space-y-0.5 text-[14px] leading-[1.6] text-foreground marker:text-primary">
					{children}
				</ol>
			),
			li: ({ children }) => <li>{children}</li>,
			img: ({ src, alt, title, node }) => (
				<MarkdownImage
					inline={node?.properties.dataInlineImage === true}
					linked={node?.properties.dataLinked === true}
					src={src}
					alt={alt}
					title={title}
					labels={labelsRef.current}
				/>
			),
			code: function MarkdownCode({ className: codeClassName, children }) {
				const live = useContext(MarkdownCodeLiveContext);
				const raw = String(children);
				if (codeClassName?.includes("math-inline") || codeClassName?.includes("math-display")) {
					return (
						<Formula
							source={raw.replace(/\n$/, "")}
							display={codeClassName.includes("math-display")}
							live={live}
							labels={labelsRef.current}
						/>
					);
				}
				const isBlock = (codeClassName?.startsWith("language-") ?? false) || raw.includes("\n");
				if (isBlock) {
					const lang = codeClassName?.replace("language-", "") ?? "";
					const code = raw.replace(/\n$/, "");
					const CodeBlock = definitionRef.current.codeBlock ?? BuiltinCodeBlock;
					return <CodeBlock lang={lang} code={code} theme={theme} labels={labelsRef.current} live={live} />;
				}
				return <code className="rounded bg-muted px-1 py-0.5 text-[13px] text-foreground">{children}</code>;
			},
			pre: ({ children }) => <>{children}</>,
			blockquote: ({ children }) => (
				<blockquote className="my-2 border-l-2 border-primary/10 pl-3 text-[14px] italic text-muted-foreground">
					{children}
				</blockquote>
			),
			table: ({ children }) => (
				<MarkdownTable
					labels={{
						...labelsRef.current.table,
						copy: labelsRef.current.copyTable ?? labelsRef.current.copy,
						copied: labelsRef.current.copied,
					}}
				>
					{children}
				</MarkdownTable>
			),
			thead: ({ children }) => <MarkdownTableHead>{children}</MarkdownTableHead>,
			tbody: ({ children }) => <MarkdownTableBody>{children}</MarkdownTableBody>,
			tr: ({ children }) => <MarkdownTableRow>{children}</MarkdownTableRow>,
			// style 透传：remark-gfm 把 GFM 的列对齐（`|---:|`）写在这里。
			th: ({ children, style, node }) => (
				<MarkdownTableHeaderCell column={tableColumn(node?.properties.dataColumn)} style={style}>
					{children}
				</MarkdownTableHeaderCell>
			),
			td: ({ children, style, node }) => (
				<MarkdownTableCell column={tableColumn(node?.properties.dataColumn)} style={style}>
					{children}
				</MarkdownTableCell>
			),
			hr: () => <hr className="my-3 border-border" />,
			a: ({ href, children }) => {
				const kind = classifyMarkdownLink(href);
				if (kind.type === "file") {
					const fileName = basename(kind.path);
					// 模型偶尔把整条绝对路径写成 label，徽标里只留文件名，完整路径仍在 title 里。
					const label =
						typeof children === "string" && ABSOLUTE_PATH_LABEL.test(children.trim())
							? basename(children.trim())
							: children;
					return (
						<ResourceMenu
							kind="file"
							target={kind.path}
							open={() => onOpenFileRef.current(kind.path)}
							labels={labelsRef.current}
						>
							<button
								type="button"
								title={kind.path}
								className={cn(LINK_BADGE_CLASS, "cursor-pointer")}
								onClick={() => onOpenFileRef.current(kind.path)}
							>
								<span className={cn(getFileIconClassRef.current(fileName), "h-3.5 w-3.5 shrink-0")} />
								<span className="truncate">{label}</span>
							</button>
						</ResourceMenu>
					);
				}
				if (kind.type === "url") {
					return (
						<ResourceMenu
							kind="url"
							target={kind.url}
							open={() => onOpenUrlRef.current(kind.url)}
							labels={labelsRef.current}
						>
							<a
								href={kind.url}
								title={kind.url}
								className={LINK_BADGE_CLASS}
								onClick={(e) => {
									e.preventDefault();
									onOpenUrlRef.current(kind.url);
								}}
							>
								<WebsiteIcon href={kind.url} />
								<span className="truncate">{children}</span>
							</a>
						</ResourceMenu>
					);
				}
				// mailto / fragment / unknown: never target=_blank — that opens the OS browser
				// for misclassified local paths. Keep visible but non-navigating.
				return (
					<span className="text-chart-2 underline decoration-chart-2/30" title={kind.href || undefined}>
						{children}
					</span>
				);
			},
			strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
			"agent567-svg": ({ node }: { node?: HastElement }) => {
				const source = node?.properties?.source;
				const rich = labelsRef.current.rich ?? defaultRichContentLabels;
				return typeof source === "string" ? (
					<SvgPreview source={source} label={rich.svg} failed={rich.failed} live />
				) : null;
			},
			em: ({ children }) => <em className="italic">{children}</em>,
			// 行内 token：与输入框里的胶囊同款（半透明主题色底 + 描边，align-middle 对齐正文）。
			[INLINE_TOKEN_TAG]: ({ node }: { node?: HastElement }) => {
				const properties = node?.properties ?? {};
				const kind = String(properties["data-token-kind"] ?? "");
				const value = String(properties["data-token-value"] ?? "");
				if (!kind || !value) return null;
				if (kind === "image") {
					return (
						<InlineTokenChip
							icon="icon-[solar--gallery-linear]"
							label={inlineTokensRef.current?.getImageLabel(value) ?? basename(value)}
							title={basename(value)}
						/>
					);
				}
				if (kind === "skill") {
					const ability = inlineTokensRef.current?.getSkill?.(value);
					return (
						<InlineTokenChip
							iconNode={<SkillTypeIcon icon={ability?.icon} className="h-3 w-3" />}
							label={ability?.label ?? value}
							title={value}
						/>
					);
				}
				if (kind === "connector") {
					const connector = inlineTokensRef.current?.getConnector?.(value);
					return (
						<InlineTokenChip
							icon="icon-[solar--plug-circle-linear]"
							iconUrl={connector?.iconUrl}
							label={connector?.label ?? value}
							title={value}
						/>
					);
				}
				if (kind === "member") {
					const member = inlineTokensRef.current?.getMember?.(value);
					const handle = String(properties["data-token-handle"] ?? value);
					if (!member) return <>{`@${handle}`}</>;
					return (
						<InlineTokenChip
							iconNode={
								<span
									aria-hidden="true"
									className="icon-[solar--user-rounded-linear] h-3 w-3 rounded-full bg-muted text-foreground"
								/>
							}
							label={`@${member.label || handle}`}
							title={member.meta ? `${member.label || handle} · ${member.meta}` : handle}
							tone="member"
						/>
					);
				}
				const isDirectory = properties["data-token-directory"] === "true";
				const fileName = basename(value);
				return (
					<ResourceMenu
						kind="file"
						target={value}
						open={() => onOpenFileRef.current(value)}
						labels={labelsRef.current}
					>
						<span className="inline-block max-w-full">
							<InlineTokenChip
								asButton
								icon={isDirectory ? "icon-[solar--folder-linear]" : getFileIconClassRef.current(fileName)}
								label={fileName}
								title={value}
								onClick={() => onOpenFileRef.current(value)}
							/>
						</span>
					</ResourceMenu>
				);
			},
		}),
		// theme 进 deps：代码块高亮主题变化时需要换组件树。其余 host 注入值走 ref。
		[theme],
	);

	// 切块一旦启用就保持到实例卸载：流式结束时 `animateChunks` 要等 settle 才关，若此刻把
	// 已冻结块并回单一文档，已上屏的节点会整段重挂并再包成 `.streaming-chunk` 重放淡入。
	// 遇到跨块脚注时保留整篇解析，保证编号和引用一致。
	const split = useMemo(
		() => (splitDocuments ? splitStableMarkdownBlocks(displayText) : null),
		[displayText, splitDocuments],
	);
	const committed = split?.committed ?? [];
	const tail = split ? split.tail : displayText;
	const showTail = !split || tail.length > 0 || committed.length === 0;

	return (
		<MarkdownHostProvider host={host}>
			<div className={cn("markdown-body break-words", animateChunks && "markdown-streaming-tail", className)}>
				{committed.map((block, index) => (
					<MarkdownDocument
						key={`committed-${index}`}
						animateChunks={false}
						components={components}
						definition={definition}
						live={false}
						text={block}
					/>
				))}
				{showTail ? (
					<MarkdownDocument
						key="tail"
						animateChunks={animateChunks}
						components={components}
						definition={definition}
						inlineTokens={inlineTokens}
						live={isStreamingTail || animateChunks}
						text={tail}
					/>
				) : null}
			</div>
		</MarkdownHostProvider>
	);
});
