package org.agent567.android.ui.chat

import kotlin.test.Test
import org.intellij.markdown.MarkdownElementTypes
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.parser.MarkdownParser
import kotlin.test.assertEquals

class MarkdownSourceTest {
    @Test fun batchesLongStreamsAndAccountsForWorkAlreadySpent() {
        assertEquals(50L, replyBatchDelay(100, 10))
        assertEquals(110L, replyBatchDelay(4096, 10))
        assertEquals(290L, replyBatchDelay(50_000, 10))
        assertEquals(0L, replyBatchDelay(50_000, 400))
    }

    @Test fun conversationOutputAndMessageTagsRemainVisibleAsLiteralText() {
        assertEquals(
            "收到 \\<output>结果\\</output> 和 \\<message>提示\\</message>",
            escapeConversationTags("收到 <output>结果</output> 和 <message>提示</message>"),
        )
    }

    @Test fun codeSpansFencesAndOrdinaryLinksAreUntouched() {
        val source = "`<output>`\n\n```xml\n<output>code</output>\n```\n\n[site](https://example.test)"
        assertEquals(source, escapeConversationTags(source))
    }

    @Test fun unrelatedHtmlAndUnknownTagsKeepTheirExistingMarkdownBehavior() {
        val source = "<br> <span>text</span> <tool>value</tool> <content>ignored</content>"
        assertEquals(source, escapeConversationTags(source))
    }

    @Test fun releaseNotesNormalizeCrLfAndTrimSurroundingWhitespace() {
        val raw = "\r\n## What's Changed\r\n- Fix dark icon\r- Render release notes\r\n\r\n"
        assertEquals("## What's Changed\n- Fix dark icon\n- Render release notes", normalizeReleaseNotesMarkdown(raw))
    }

    @Test fun desktopQuoteAndAdjacentTableAreDistinctBlocksWithWindowsNewlines() {
        val source = "> **风险**\r\n> 检查再执行\r\n| 服务 | 结果 |\r\n| :- | -: |\r\n| API | 正常 |"
        val normalized = normalizeReplyBlocks(source)
        val nodes = MarkdownParser(GFMFlavourDescriptor()).buildMarkdownTreeFromString(normalized).children
        assertEquals(listOf(MarkdownElementTypes.BLOCK_QUOTE, GFMElementTypes.TABLE),
            nodes.filter { it.children.isNotEmpty() }.map { it.type })
        assertEquals(normalized, normalizeReplyBlocks(normalized))
    }

    @Test fun tableInFencedCodeStaysLiteralAndNoOuterPipesAreRequired() {
        val source = "说明\n字段 | 值\n--- | ---\n数量 | 12"
        assertEquals("说明\n\n字段 | 值\n--- | ---\n数量 | 12", normalizeReplyBlocks(source))
        for (fence in listOf("```", "~~~~")) {
            val literal = "${fence}md\n$source\n$fence"
            assertEquals(literal, normalizeReplyBlocks(literal))
        }
    }
}
