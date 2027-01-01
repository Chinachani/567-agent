package org.agent567.android.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.times
import com.mikepenz.markdown.compose.LocalMarkdownColors
import com.mikepenz.markdown.compose.LocalMarkdownComponents
import com.mikepenz.markdown.compose.MarkdownElement
import com.mikepenz.markdown.compose.LocalMarkdownDimens
import com.mikepenz.markdown.compose.components.MarkdownComponentModel
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.compose.elements.MarkdownBulletList
import com.mikepenz.markdown.compose.elements.MarkdownCodeBlock
import com.mikepenz.markdown.compose.elements.MarkdownCodeFence
import com.mikepenz.markdown.compose.elements.MarkdownDivider
import com.mikepenz.markdown.compose.elements.MarkdownTable
import com.mikepenz.markdown.compose.elements.MarkdownTableHeader
import com.mikepenz.markdown.compose.elements.MarkdownTableRow
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.markdownDimens
import com.mikepenz.markdown.model.MarkdownState
import com.mikepenz.markdown.model.State
import com.mikepenz.markdown.model.rememberMarkdownState
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.conflate
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.withFrameNanos
import kotlin.time.TimeSource
import androidx.compose.runtime.snapshotFlow
import org.agent567.android.ui.i18n.Str
import org.agent567.android.core.model.withoutInlineImageData
import org.agent567.android.ui.theme.agent567Extra
import org.intellij.markdown.ast.findChildOfType
import org.intellij.markdown.flavours.gfm.GFMElementTypes.HEADER
import org.intellij.markdown.flavours.gfm.GFMTokenTypes.CELL

internal const val IMMEDIATE_REPLY_LENGTH = 1024
private const val CACHED_REPLY_LENGTH = 8192

/** Keep recently parsed replies with the current reader, never across accounts or sessions. */
internal class ReplyMarkdownCache {
    private val entries = linkedMapOf<String, MarkdownState>()

    operator fun get(source: String): MarkdownState? = entries[source]

    fun store(parsed: State.Success, links: Map<String, String?>, initial: Boolean = false) {
        if ((!initial && parsed.content.length > CACHED_REPLY_LENGTH) || parsed.content in entries) return
        if (entries.size >= 12) entries.remove(entries.keys.first())
        // The live renderer can be updated in place when a reply changes.
        entries[parsed.content] = object : MarkdownState {
            override val state = MutableStateFlow<State>(parsed)
            override val links = MutableStateFlow(links)
            override suspend fun parse() = parsed
        }
    }

    fun releaseOversized(source: String) {
        if (source.length > CACHED_REPLY_LENGTH) entries.remove(source)
    }
}

internal val LocalReplyMarkdownCache = staticCompositionLocalOf<ReplyMarkdownCache?> { null }

private fun replyMarkdownSource(text: String) = normalizeReplyBlocks(escapeConversationTags(withoutInlineImageData(text)))

/** Measure the tail with its actual height. Never restart this wait as new messages arrive. */
@Composable
internal fun ReplyMarkdownCache.readyForFirstLayout(initialReply: () -> String?): Boolean {
    var pending by remember {
        val source = initialReply()?.let(::replyMarkdownSource)
        mutableStateOf(source?.takeIf { this[it] == null })
    }
    val source = pending ?: return true
    val markdown = rememberMarkdownState(source, immediate = false)
    val parsed = markdown.state.collectAsState().value
    if (parsed is State.Loading) return false
    SideEffect {
        if (parsed is State.Success) store(parsed, markdown.links.value, initial = true)
        pending = null
    }
    return false
}

@Composable
private fun rememberReplyMarkdown(source: String, streaming: Boolean): MarkdownState {
    val cache = LocalReplyMarkdownCache.current
    val cached = remember(cache, source, streaming) { if (streaming) null else cache?.get(source) }
    if (cached != null) {
        SideEffect { cache?.releaseOversized(source) }
        return cached
    }
    // Measure short, finished replies in the first layout. Keep large documents and streaming off the UI thread.
    val state = rememberMarkdownState(
        source, retainState = true, immediate = cache != null && !streaming && source.length <= IMMEDIATE_REPLY_LENGTH,
    )
    if (cache != null && !streaming) {
        val parsed = state.state.collectAsState().value as? State.Success
        if (parsed != null && parsed.content == source) SideEffect { cache.store(parsed, state.links.value) }
    }
    return state
}

/**
 * Shared Markdown boundary for assistant text and tool details.
 *
 * The renderer owns parsing and document structure. Agent567 supplies Material 3 tokens,
 * code-fence chrome and wrapping table cells without rewriting the message source.
 */
@Composable
fun MarkdownContent(
    source: String,
    modifier: Modifier = Modifier,
    onSurface: Boolean = false,
    streaming: Boolean = false,
    compact: Boolean = false,
) {
    val textColor = if (onSurface) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface
    val visibleSource = if (streaming) {
        val latest by rememberUpdatedState(source)
        var snapshot by remember { mutableStateOf(source) }
        LaunchedEffect(Unit) {
            snapshotFlow { latest }.conflate().collect {
                // Read the freshest value after any backpressure, never replay intermediate prefixes.
                val next = latest
                if (snapshot != next) {
                    val start = TimeSource.Monotonic.markNow()
                    snapshot = next
                    // Two frame boundaries let Compose commit this change. The interval includes
                    // scheduling and layout; it is not a measurement of Markdown parsing alone.
                    withFrameNanos { }; withFrameNanos { }
                    val elapsed = start.elapsedNow().inWholeMilliseconds
                    delay(replyBatchDelay(next.length, elapsed))
                }
            }
        }
        if (source.startsWith(snapshot)) snapshot else source
    } else source
    val renderSource = remember(visibleSource) { replyMarkdownSource(visibleSource) }
    if (renderSource.isBlank()) return
    val state = rememberReplyMarkdown(renderSource, streaming)
    val components = remember {
        markdownComponents(
            codeFence = { model ->
                MarkdownCodeFence(model.content, model.node, style = model.typography.code) { code, language, _ ->
                    CodeBlockChrome(language = language, code = code)
                }
            },
            codeBlock = { model ->
                MarkdownCodeBlock(model.content, model.node, style = model.typography.code) { code, language, _ ->
                    CodeBlockChrome(language = language, code = code)
                }
            },
            table = { model -> MobileMarkdownTable(model) },
            blockQuote = { model -> MobileMarkdownQuote(model) },
            unorderedList = { model ->
                val files = remember(model.content, model.node) { artifactFiles(model.content, model.node) }
                if (files != null) ArtifactFiles(files)
                else MarkdownBulletList(model.content, model.node, style = model.typography.bullet)
            },
        )
    }
    val bodyTypography = if (compact) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyLarge
    val codeTypography = if (compact) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium
    Markdown(
        markdownState = state,
        colors =
            markdownColor(
                text = textColor,
                codeBackground = MaterialTheme.agent567Extra.chipBackground,
                inlineCodeBackground = MaterialTheme.agent567Extra.chipBackground,
                dividerColor = MaterialTheme.agent567Extra.border.copy(alpha = 0.7f),
            ),
        typography =
            markdownTypography(
                h1 = (if (compact) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleLarge)
                    .copy(color = textColor, fontWeight = FontWeight.SemiBold),
                h2 = (if (compact) MaterialTheme.typography.titleSmall else MaterialTheme.typography.titleMedium)
                    .copy(color = textColor, fontWeight = FontWeight.SemiBold),
                h3 = (if (compact) MaterialTheme.typography.labelLarge else MaterialTheme.typography.titleSmall)
                    .copy(color = textColor, fontWeight = FontWeight.SemiBold),
                h4 = (if (compact) MaterialTheme.typography.labelLarge else MaterialTheme.typography.titleSmall)
                    .copy(color = textColor),
                h5 = (if (compact) MaterialTheme.typography.labelMedium else MaterialTheme.typography.titleSmall)
                    .copy(color = textColor),
                h6 = (if (compact) MaterialTheme.typography.labelMedium else MaterialTheme.typography.labelLarge)
                    .copy(color = MaterialTheme.agent567Extra.secondaryText),
                text = bodyTypography.copy(color = textColor),
                paragraph = bodyTypography.copy(color = textColor),
                ordered = bodyTypography.copy(color = textColor),
                bullet = bodyTypography.copy(color = textColor),
                list = bodyTypography.copy(color = textColor),
                code =
                    codeTypography.copy(
                        color = MaterialTheme.colorScheme.onSurface,
                        fontFamily = FontFamily.Monospace,
                    ),
                inlineCode =
                    codeTypography.copy(
                        color = textColor,
                        fontFamily = FontFamily.Monospace,
                    ),
                textLink =
                    TextLinkStyles(
                        style = SpanStyle(color = MaterialTheme.agent567Extra.amberAccent, textDecoration = TextDecoration.Underline),
                    ),
                table = codeTypography.copy(color = textColor),
            ),
        dimens = markdownDimens(tableCellWidth = 136.dp, tableCellPadding = 8.dp),
        components = components,
        modifier = modifier.fillMaxWidth(),
    )
}

@Composable
private fun MobileMarkdownQuote(model: MarkdownComponentModel) {
    val components = LocalMarkdownComponents.current
    val accent = MaterialTheme.colorScheme.primary.copy(alpha = 0.55f)
    Column(
        Modifier.fillMaxWidth().drawBehind {
            val stroke = 2.dp.toPx()
            val x = stroke / 2
            val end = size.height - x
            if (end > x) {
                drawLine(accent, Offset(x, x), Offset(x, end), stroke, StrokeCap.Round)
                drawLine(accent, Offset(x, x), Offset(6.dp.toPx(), x), stroke, StrokeCap.Round)
                drawLine(accent, Offset(x, end), Offset(6.dp.toPx(), end), stroke, StrokeCap.Round)
            }
        }.padding(start = 14.dp, top = 4.dp, bottom = 4.dp),
    ) {
        for (child in model.node.children) {
            if (child.type == org.intellij.markdown.MarkdownTokenTypes.BLOCK_QUOTE) continue
            MarkdownElement(child, components, model.content, includeSpacer = false)
        }
    }
}

@Composable
private fun MobileMarkdownTable(model: MarkdownComponentModel) {
    val dimens = LocalMarkdownDimens.current
    val colors = LocalMarkdownColors.current
    val columnCount = remember(model.node) { model.node.findChildOfType(HEADER)?.children?.count { it.type == CELL } ?: 0 }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val scrollable = columnCount * dimens.tableCellWidth > maxWidth
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(dimens.tableCornerSize),
            border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border),
            color = MaterialTheme.colorScheme.surface,
        ) {
            Column {
                MarkdownTable(
                    content = model.content,
                    node = model.node,
                    style = model.typography.table,
                    headerBlock = { content, header, tableWidth, style ->
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(topStart = dimens.tableCornerSize, topEnd = dimens.tableCornerSize))
                                .background(colors.text.copy(alpha = 0.06f)),
                        ) {
                            MarkdownTableHeader(
                                content = content,
                                header = header,
                                tableWidth = tableWidth,
                                style = style,
                                verticalAlignment = Alignment.Top,
                                maxLines = Int.MAX_VALUE,
                                overflow = TextOverflow.Clip,
                            )
                        }
                    },
                    rowBlock = { content, row, tableWidth, style ->
                        Column(Modifier.fillMaxWidth()) {
                            // The renderer defaults to one line with ellipsis; rows must keep every cell.
                            MarkdownTableRow(
                                content = content,
                                header = row,
                                tableWidth = tableWidth,
                                style = style,
                                verticalAlignment = Alignment.Top,
                                maxLines = Int.MAX_VALUE,
                                overflow = TextOverflow.Clip,
                            )
                            MarkdownDivider()
                        }
                    },
                )
                if (scrollable) {
                    Text(
                        text = Str.tableSwipeHint,
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.text.copy(alpha = 0.7f),
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                    )
                }
            }
        }
    }
}

@Composable
fun CodeBlockChrome(
    language: String?,
    code: String,
    modifier: Modifier = Modifier,
) {
    @Suppress("DEPRECATION")
    val clipboard = LocalClipboardManager.current
    var copied by remember(code) { mutableStateOf(false) }
    var copyFailed by remember(code) { mutableStateOf(false) }
    LaunchedEffect(copied, copyFailed) {
        if (copied || copyFailed) {
            delay(if (copyFailed) 4000 else 1600)
            copied = false
            copyFailed = false
        }
    }
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 0.dp,
        border = BorderStroke(1.dp, MaterialTheme.agent567Extra.border.copy(alpha = 0.75f)),
    ) {
        Column {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .background(MaterialTheme.agent567Extra.chipBackground)
                        .padding(horizontal = 10.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = language?.ifBlank { Str.code } ?: Str.code,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.agent567Extra.secondaryText,
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    onClick = {
                        copied = try {
                            clipboard.setText(AnnotatedString(code))
                            true
                        } catch (_: RuntimeException) { false }
                        copyFailed = !copied
                    },
                ) {
                    Icon(
                        imageVector = if (copied) Icons.Default.Check else Icons.Default.ContentCopy,
                        contentDescription = if (copied) Str.copied else Str.copy,
                    )
                }
            }
            HorizontalDivider(color = MaterialTheme.agent567Extra.border.copy(alpha = 0.6f))
            if (copyFailed) Text(Str.copyUnavailable, Modifier.padding(horizontal = 12.dp), style = MaterialTheme.typography.labelSmall)
            SelectionContainer {
                Text(
                    text = code,
                    style =
                        MaterialTheme.typography.bodyMedium.copy(
                            fontFamily = FontFamily.Monospace,
                            fontSize = 13.sp,
                            lineHeight = 18.sp,
                        ),
                    modifier =
                        Modifier
                            .horizontalScroll(rememberScrollState())
                            .padding(12.dp),
                )
            }
        }
    }
}
