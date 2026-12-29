package org.agent567.android.ui.workspace

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.CancellationException
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.agent567.android.core.model.ChatContentPart
import org.agent567.android.domain.chat.prepareAttachments
import org.agent567.android.domain.session.PendingFileAttachment
import org.agent567.android.domain.workspace.OfficePreviewError
import org.agent567.android.domain.workspace.readOfficePreview

class OfficePreviewTest {
    private class TrackedInput(bytes: ByteArray) : ByteArrayInputStream(bytes) {
        var closed = false
        override fun close() {
            closed = true
            super.close()
        }
    }

    private fun archive(vararg entries: Pair<String, String>): ByteArray {
        val bytes = ByteArrayOutputStream()
        ZipOutputStream(bytes).use { zip ->
            for ((path, xml) in entries) {
                zip.putNextEntry(ZipEntry(path))
                zip.write(xml.toByteArray())
                zip.closeEntry()
            }
        }
        return bytes.toByteArray()
    }

    private fun preview(extension: String, vararg entries: Pair<String, String>) =
        readOfficePreview(extension) { archive(*entries).inputStream() }

    private fun openDocument(body: String) = "content.xml" to """
        <office:document-content xmlns:office="urn:office" xmlns:text="urn:text"
                xmlns:table="urn:table" xmlns:draw="urn:draw">
            <office:body>$body</office:body>
        </office:document-content>
    """.trimIndent()

    @Test
    fun directChatReadsDocumentTextAndKeepsOriginalsForAllSixFormats() = runBlocking {
        val formats = mapOf(
            "DOCX" to ("word/document.xml" to "<document><p><t>正文</t></p></document>"),
            "xlsx" to ("xl/worksheets/sheet1.xml" to "<worksheet><sheetData><row><c t=\"inlineStr\"><is><t>正文</t></is></c></row></sheetData></worksheet>"),
            "pptx" to ("ppt/slides/slide1.xml" to "<sld><p><t>正文</t></p></sld>"),
            "odt" to openDocument("<office:text><text:p>正文</text:p></office:text>"),
            "ods" to openDocument("<office:spreadsheet><table:table><table:table-row><table:table-cell><text:p>正文</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet>"),
            "odp" to openDocument("<office:presentation><draw:page><text:p>正文</text:p></draw:page></office:presentation>"),
        )
        val documents = formats.map { (extension, entry) ->
            PendingFileAttachment(extension, "文档.$extension", "application/octet-stream", archive(entry), "检查内容")
        }
        val prepared = prepareAttachments(documents, direct = true)
        assertEquals(documents.size, prepared.parts.size)
        documents.forEachIndexed { index, document ->
            val part = prepared.parts[index] as ChatContentPart.Text
            assertTrue("[文档提取文字]" in part.text)
            assertTrue(part.fromAttachment && "\n正文\n" in part.text && "检查内容" in part.text && document.fileName in part.text)
            assertSame(document.bytes, prepared.files[index].pendingBytes)
            assertTrue(prepared.files[index].textTokens > 0)
        }
        val forwarded = prepareAttachments(documents, direct = false)
        assertTrue(forwarded.parts.isEmpty())
        assertEquals(prepared.files.map { it.sha256 }, forwarded.files.map { it.sha256 })
    }

    @Test
    fun directChatPreservesUnreadableOrImageOnlyDocumentsAsFiles() = runBlocking {
        val cases = listOf(
            "bad.docx" to archive("word/document.xml" to "<document><p></document>"),
            "blank.pptx" to archive("ppt/slides/slide1.xml" to "<sld/>"),
            "image.xlsx" to archive("xl/worksheets/sheet1.xml" to "<worksheet><sheetData/></worksheet>"),
            "large.docx" to archive("word/document.xml" to "<document><p><t>${"甲".repeat(600_000)}</t></p></document>"),
        )
        for ((name, bytes) in cases) {
            val document = PendingFileAttachment(name, name, "application/octet-stream", bytes)
            val prepared = prepareAttachments(listOf(document), direct = true)
            assertTrue(prepared.parts.single() is ChatContentPart.File, name)
            assertSame(bytes, prepared.files.single().pendingBytes)
        }
    }

    @Test fun docxPreservesRunsTablesAndPageBreaksAndClosesInput() {
        val document = """
            <w:document xmlns:w="urn:word"><w:body>
                <w:p><w:r><w:t>你</w:t></w:r><w:r><w:t>好 &amp; 欢迎</w:t><w:tab/><w:t>😊</w:t></w:r></w:p>
                <w:tbl><w:tr>
                    <w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc>
                    <w:tc><w:p><w:r><w:t>乙</w:t></w:r></w:p></w:tc>
                </w:tr></w:tbl>
                <w:p><w:r><w:t>正文</w:t><w:br w:type="page"/><w:t>续页</w:t></w:r></w:p>
            </w:body></w:document>
        """.trimIndent()
        val bytes = archive("word/document.xml" to document, "word/media/image1.jpg" to "忽略")
        val stream = TrackedInput(bytes)
        assertEquals("你好 & 欢迎\t😊\n甲\t乙\n正文\n【分页】\n续页", readOfficePreview("docx") { stream })
        assertTrue(stream.closed)
    }

    @Test fun xlsxUsesWorkbookOrderSharedRunsAndSparseCoordinates() {
        val result = preview(
            "xlsx",
            "xl/worksheets/sheet1.xml" to "<worksheet><sheetData><row><c><v>4</v></c></row></sheetData></worksheet>",
            "xl/worksheets/sheet2.xml" to """
                <worksheet><sheetData>
                    <row r="1">
                        <c r="A1" t="s"><v>1</v></c>
                        <c r="C1" t="inlineStr"><is><r><t>单</t></r><r><t>价</t></r></is></c>
                    </row>
                    <row r="3"><c r="B3"><f>2*3</f><v>6</v></c><c r="C3" t="s"><v>0</v></c></row>
                </sheetData></worksheet>
            """.trimIndent(),
            "xl/sharedStrings.xml" to """
                <sst><si><t>元</t></si><si><r><t>苹</t></r><r><t>果</t></r><rPh><t>注音</t></rPh></si></sst>
            """.trimIndent(),
            "xl/workbook.xml" to """
                <workbook xmlns:r="urn:relations"><sheets>
                    <sheet name="报价" r:id="second"/><sheet name="统计" r:id="first"/>
                </sheets></workbook>
            """.trimIndent(),
            "xl/_rels/workbook.xml.rels" to """
                <Relationships>
                    <Relationship Id="first" Target="/xl/worksheets/sheet1.xml"/>
                    <Relationship Id="second" Target="worksheets/sheet2.xml"/>
                </Relationships>
            """.trimIndent(),
        )
        assertEquals("【工作表 1 · 报价】\n苹果\t\t单价\n\n\t6\t元\n【工作表 2 · 统计】\n4", result)
    }

    @Test fun pptxUsesPresentationOrderAndFallsBackToNumericOrder() {
        fun slide(text: String) =
            """<p:sld xmlns:p="urn:slide" xmlns:a="urn:drawing"><a:p><a:r><a:t>$text</a:t></a:r></a:p></p:sld>"""
        val tenth = "ppt/slides/slide10.xml" to slide("十")
        val second = "ppt/slides/slide2.xml" to slide("二")
        assertEquals("【第 1 页】\n二\n【第 2 页】\n十", preview("pptx", tenth, second))
        val ordered = preview(
            "pptx", second, tenth,
            "ppt/presentation.xml" to """
                <presentation xmlns:r="urn:relations"><sldIdLst>
                    <sldId id="256" r:id="a"/><sldId id="257" r:id="b"/>
                </sldIdLst></presentation>
            """.trimIndent(),
            "ppt/_rels/presentation.xml.rels" to """
                <Relationships>
                    <Relationship Id="a" Target="slides/slide10.xml"/>
                    <Relationship Id="b" Target="slides/slide2.xml"/>
                </Relationships>
            """.trimIndent(),
        )
        assertEquals("【第 1 页】\n十\n【第 2 页】\n二", ordered)
    }

    @Test fun odtPreservesHeadingsWhitespaceAndInlineText() {
        val document = openDocument("""
            <office:text>
                <text:h>标题</text:h>
                <text:p>甲<text:s text:c="2"/><text:span>乙</text:span><text:tab/>丙<text:line-break/>丁</text:p>
            </office:text>
        """.trimIndent())
        assertEquals("标题\n甲  乙\t丙\n丁", preview("odt", document))
    }

    @Test fun odsPreservesRepeatedRowsEmptyColumnsAndCachedNumbers() {
        val document = openDocument("""
            <office:spreadsheet><table:table table:name="库存">
                <table:table-row table:number-rows-repeated="2">
                    <table:table-cell><text:p>数量</text:p></table:table-cell>
                    <table:table-cell table:number-columns-repeated="2"/>
                    <table:table-cell office:value="12"/>
                </table:table-row>
            </table:table></office:spreadsheet>
        """.trimIndent())
        assertEquals("【工作表 1 · 库存】\n数量\t\t\t12\n数量\t\t\t12", preview("ods", document))
    }

    @Test fun odpKeepsSlideBoundaries() {
        val document = openDocument("""
            <office:presentation>
                <draw:page><text:p>开始</text:p></draw:page>
                <draw:page><text:p>结束</text:p></draw:page>
            </office:presentation>
        """.trimIndent())
        assertEquals("【第 1 页】\n开始\n【第 2 页】\n结束", preview("odp", document))
    }

    @Test fun damagedArchivesAndInvalidXmlReportChineseErrorsAndCloseInput() {
        val complete = archive("word/document.xml" to "<document/>")
        val cases = listOf(
            "无效文件".toByteArray(),
            complete.copyOf(complete.size - 1),
            archive("other.xml" to "<document/>"),
            archive("word/document.xml" to "<document><p></document>"),
            archive("word/document.xml" to "<unexpected/>"),
        )
        for (bytes in cases) {
            val stream = TrackedInput(bytes)
            val error = assertFailsWith<OfficePreviewError> { readOfficePreview("docx") { stream } }
            assertTrue(error.message.orEmpty().contains("文档"))
            assertTrue(stream.closed)
        }
    }

    @Test fun preservesReadFailureCauseAndPropagatesCancellation() {
        val failure = IOException("open failed")
        val error = assertFailsWith<OfficePreviewError> { readOfficePreview("docx") { throw failure } }
        assertSame(failure, error.cause)
        assertTrue(error.message.orEmpty().contains("读取失败"))
        val cancelled = CancellationException()
        assertSame(cancelled, assertFailsWith<CancellationException> { readOfficePreview("docx") { throw cancelled } })
    }

    @Test fun rejectsDtdAndExternalSlideTargets() {
        val declaration = """<!DOCTYPE document [<!ENTITY hidden SYSTEM "file:///unavailable">]>"""
        val xml = "$declaration<document><p><t>&hidden;</t></p></document>"
        val error = assertFailsWith<OfficePreviewError> { preview("docx", "word/document.xml" to xml) }
        assertTrue(error.message.orEmpty().contains("声明"))
        val external = assertFailsWith<OfficePreviewError> {
            preview(
                "pptx",
                "ppt/presentation.xml" to """<presentation xmlns:r="urn:relations"><sldId r:id="a"/></presentation>""",
                "ppt/_rels/presentation.xml.rels" to """
                    <Relationships><Relationship Id="a" Target="slides/slide1.xml" TargetMode="External"/></Relationships>
                """.trimIndent(),
                "ppt/slides/slide1.xml" to "<sld/>",
            )
        }
        assertTrue(external.message.orEmpty().contains("外部"))
    }

    @Test fun rejectsInvalidSharedStringReferencesAndOutOfRangeCoordinates() {
        for (cell in listOf("""<c t="s"><v>42</v></c>""", """<c r="XFE1"><v>1</v></c>""")) {
            val error = assertFailsWith<OfficePreviewError> {
                preview("xlsx", "xl/worksheets/sheet1.xml" to "<worksheet><sheetData><row>$cell</row></sheetData></worksheet>")
            }
            assertTrue(error.message.orEmpty().contains("表格"))
        }
    }

    @Test fun rejectsRepeatedPageTargetsAcrossDistinctRelationships() {
        val error = assertFailsWith<OfficePreviewError> {
            preview(
                "xlsx",
                "xl/workbook.xml" to """
                    <workbook xmlns:r="urn:relations"><sheets><sheet r:id="a"/><sheet r:id="b"/></sheets></workbook>
                """.trimIndent(),
                "xl/_rels/workbook.xml.rels" to """
                    <Relationships>
                        <Relationship Id="a" Target="worksheets/sheet1.xml"/>
                        <Relationship Id="b" Target="/xl/worksheets/sheet1.xml"/>
                    </Relationships>
                """.trimIndent(),
                "xl/worksheets/sheet1.xml" to "<worksheet/>",
            )
        }
        assertTrue(error.message.orEmpty().contains("重复页面"))
    }

    @Test fun oversizedTextAndRepeatCountsAreExplicitlyTruncated() {
        val content = "甲" + "😊".repeat(70_000)
        val longText = preview("docx", "word/document.xml" to "<document><p><t>$content</t></p></document>")
        val repeated = preview("ods", openDocument("""
            <office:spreadsheet><table:table>
                <table:table-row table:number-rows-repeated="2147483647">
                    <table:table-cell><text:p>甲</text:p></table:table-cell>
                </table:table-row>
            </table:table></office:spreadsheet>
        """.trimIndent()))
        val wide = preview("ods", openDocument("""
            <office:spreadsheet><table:table><table:table-row>
                <table:table-cell table:number-columns-repeated="2147483647"><text:p>值</text:p></table:table-cell>
                <table:table-cell><text:p>超出</text:p></table:table-cell>
            </table:table-row></table:table></office:spreadsheet>
        """.trimIndent()))
        for (result in listOf(longText, repeated, wide)) {
            assertTrue(result.length <= 128 * 1024)
            assertTrue(result.endsWith("（预览已截断）"))
            assertEquals(result, result.toByteArray().decodeToString())
        }
    }

    @Test fun rejectsExcessiveXmlSizeDepthAndEntryCount() {
        val path = "word/document.xml"
        val tooLarge = assertFailsWith<OfficePreviewError> {
            preview("docx", path to "<document>${" ".repeat(4 * 1024 * 1024)}</document>")
        }
        assertTrue(tooLarge.message.orEmpty().contains("XML"))
        val tooDeep = assertFailsWith<OfficePreviewError> {
            preview("docx", path to "<document>${"<p>".repeat(100)}${"</p>".repeat(100)}</document>")
        }
        assertTrue(tooDeep.message.orEmpty().contains("结构"))
        val tooMany = assertFailsWith<OfficePreviewError> {
            preview("docx", path to "<document/>", *Array(2048) { "media/$it" to "" })
        }
        assertTrue(tooMany.message.orEmpty().contains("条目"))
    }

    @Test fun countsUnselectedExpandedDataAndTrailingArchiveBytes() {
        val bytes = ByteArrayOutputStream()
        ZipOutputStream(bytes).use { zip ->
            zip.putNextEntry(ZipEntry("word/document.xml"))
            zip.write("<document/>".toByteArray())
            zip.putNextEntry(ZipEntry("word/media/image.jpg"))
            val block = ByteArray(64 * 1024)
            repeat(48 * 16) { zip.write(block) }
        }
        val expanded = assertFailsWith<OfficePreviewError> {
            readOfficePreview("docx") { bytes.toByteArray().inputStream() }
        }
        assertTrue(expanded.message.orEmpty().contains("展开"))
        val document = archive("word/document.xml" to "<document/>")
        val padding = object : InputStream() {
            var remaining = 25 * 1024 * 1024
            override fun read(): Int = if (remaining-- > 0) 0 else -1
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                if (remaining <= 0) return -1
                val count = minOf(length, remaining)
                buffer.fill(0, offset, offset + count)
                remaining -= count
                return count
            }
        }
        val compressed = assertFailsWith<OfficePreviewError> {
            readOfficePreview("docx") { java.io.SequenceInputStream(document.inputStream(), padding) }
        }
        assertTrue(compressed.message.orEmpty().contains("压缩包超过"))
        assertTrue(padding.remaining > 0)
    }
}
