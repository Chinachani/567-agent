package org.agent567.android.domain.workspace

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.StringReader
import java.nio.ByteBuffer
import java.util.concurrent.CancellationException
import java.util.zip.ZipInputStream
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory

private const val MIB = 1024 * 1024
private const val MAX_ZIP_BYTES = 24 * MIB
private const val MAX_ENTRIES = 2048
private const val MAX_EXPANDED_BYTES = 48 * MIB
private const val MAX_PART_BYTES = 4 * MIB
private const val MAX_XML_BYTES = 12 * MIB
private const val MAX_TEXT = 128 * 1024
private const val MAX_ATTACHMENT_TEXT = 512 * 1024
private const val TRUNCATED = "\n\n（预览已截断）"
private val sheetPath = Regex("xl/worksheets/sheet([0-9]{1,9})\\.xml")
private val slidePath = Regex("ppt/slides/slide([0-9]{1,9})\\.xml")

internal class OfficePreviewError(message: String, cause: Throwable? = null) : IllegalArgumentException(message, cause)

internal fun readOfficePreview(extension: String, open: () -> InputStream): String =
    readOfficeText(extension, requireComplete = false, open)

internal actual fun readOfficeAttachment(extension: String, bytes: ByteArray, preview: Boolean): String? {
    return try {
        val text = readOfficeText(extension, requireComplete = !preview) { bytes.inputStream() }
        // Empty sheets and slides can contain only images. Keep the original in that case.
        text.takeIf { value ->
            value.lineSequence().any { line ->
                line.isNotBlank() && line != "【分页】" &&
                    !(line.endsWith('】') && (line.startsWith("【工作表 ") || line.startsWith("【第 ")))
            }
        }
    } catch (_: OfficePreviewError) {
        null
    }
}

private fun readOfficeText(extension: String, requireComplete: Boolean, open: () -> InputStream): String {
    try {
        val parts = open().use { readParts(it, extension) }
        val output = PreviewText(requireComplete)
        when (extension) {
            "docx" -> output.readParagraphs(parts.required("word/document.xml"), "document")
            "xlsx" -> {
                val strings = parts["xl/sharedStrings.xml"]?.sharedStrings().orEmpty()
                parts.orderedPages(sheetPath).forEachIndexed { index, page ->
                    output.append("【工作表 ${index + 1}${page.title}】\n")
                    output.readSheet(page.xml, strings)
                }
            }
            "pptx" -> parts.orderedPages(slidePath).forEachIndexed { index, page ->
                output.append("【第 ${index + 1} 页】\n")
                output.readParagraphs(page.xml, "sld")
            }
            "odt", "ods", "odp" -> output.readOpenDocument(parts.required("content.xml"), extension)
            else -> throw OfficePreviewError("暂不支持此文档格式")
        }
        return output.result()
    } catch (error: CancellationException) {
        throw error
    } catch (error: OfficePreviewError) {
        throw error
    } catch (error: Exception) {
        throw OfficePreviewError("文档读取失败，文件可能已损坏或加密", error)
    }
}

// ZipInputStream 在中央目录前停止。保留可能包含 ZIP 注释的末尾，检查被截断的归档。
private class ArchiveInput(private val source: InputStream) : InputStream() {
    private val tail = ByteArray(22 + 65535)
    private var size = 0
    private val single = ByteArray(1)

    override fun read(): Int = if (read(single, 0, 1) < 0) -1 else single[0].toInt() and 255

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        val count = source.read(buffer, offset, minOf(length, MAX_ZIP_BYTES - size + 1, tail.size))
        if (count <= 0) return count
        if (size + count > MAX_ZIP_BYTES) throw OfficePreviewError("文档压缩包超过 24 MiB 预览上限")
        val start = size % tail.size
        val first = minOf(count, tail.size - start)
        buffer.copyInto(tail, start, offset, offset + first)
        if (first < count) buffer.copyInto(tail, 0, offset + first, offset + count)
        size += count
        return count
    }

    fun checkEnd(entries: Int, buffer: ByteArray) {
        while (read(buffer) != -1) {
            // 把中央目录和注释也计入压缩包上限。
        }
        fun byte(index: Int) = tail[index % tail.size].toInt() and 255
        fun short(index: Int) = byte(index) + (byte(index + 1) shl 8)
        for (index in size - 22 downTo maxOf(0, size - tail.size)) {
            if (short(index) == 0x4b50 && short(index + 2) == 0x0605 &&
                short(index + 10) == entries && index + 22 + short(index + 20) == size
            ) return
        }
        throw OfficePreviewError("文档压缩包已损坏或不完整")
    }
}

private fun readParts(input: InputStream, extension: String): Map<String, ByteArray> {
    val parts = mutableMapOf<String, ByteArray>()
    val archive = ArchiveInput(input)
    val buffer = ByteArray(8192)
    var entries = 0
    var expanded = 0
    var xmlBytes = 0
    ZipInputStream(archive).use { zip ->
        while (true) {
            val path = zip.nextEntry?.name ?: break
            if (++entries > MAX_ENTRIES) throw OfficePreviewError("文档压缩包条目过多")
            val selected = when (extension) {
                "docx" -> path == "word/document.xml"
                "xlsx" -> path == "xl/workbook.xml" || path == "xl/_rels/workbook.xml.rels" ||
                    path == "xl/sharedStrings.xml" || sheetPath.matches(path)
                "pptx" -> path == "ppt/presentation.xml" || path == "ppt/_rels/presentation.xml.rels" ||
                    slidePath.matches(path)
                else -> path == "content.xml"
            }
            val part = if (selected) ByteArrayOutputStream() else null
            while (true) {
                val count = zip.read(buffer)
                if (count < 0) break
                expanded += count
                if (expanded > MAX_EXPANDED_BYTES) throw OfficePreviewError("文档展开后超过 48 MiB 预览上限")
                if (part != null) {
                    xmlBytes += count
                    if (part.size() + count > MAX_PART_BYTES || xmlBytes > MAX_XML_BYTES) {
                        throw OfficePreviewError("文档 XML 内容超过预览上限")
                    }
                    part.write(buffer, 0, count)
                }
            }
            if (part != null && parts.put(path, part.toByteArray()) != null) {
                throw OfficePreviewError("文档包含重复的内容文件")
            }
        }
        archive.checkEnd(entries, buffer)
    }
    return parts
}

private fun Map<String, ByteArray>.required(path: String) = this[path] ?: throw OfficePreviewError("文档缺少必要内容")

private fun ByteArray.parseXml(root: String, visit: XmlPullParser.() -> Unit) {
    val charset = when (firstOrNull()?.toInt()) {
        -1, -2 -> Charsets.UTF_16
        0 -> Charsets.UTF_16BE
        else -> if (getOrNull(1)?.toInt() == 0) Charsets.UTF_16LE else Charsets.UTF_8
    }
    val xml = charset.newDecoder().decode(ByteBuffer.wrap(this)).toString().removePrefix("\uFEFF")
    if ("<!DOCTYPE" in xml || "<!ENTITY" in xml) throw OfficePreviewError("文档包含不允许的 XML 声明")
    val parser = XmlPullParserFactory.newInstance().apply { isNamespaceAware = true }.newPullParser()
    parser.setInput(StringReader(xml))
    var found = false
    var events = 0
    while (parser.next() != XmlPullParser.END_DOCUMENT) {
        if (++events > 500_000 || parser.depth > 96 || parser.attributeCount > 256) {
            throw OfficePreviewError("文档 XML 结构超过预览上限")
        }
        if (parser.eventType == XmlPullParser.START_TAG && parser.depth == 1) {
            if (found || parser.name != root) throw OfficePreviewError("文档 XML 格式错误")
            found = true
        }
        if (parser.eventType == XmlPullParser.TEXT && parser.depth == 0 && !parser.isWhitespace) {
            throw OfficePreviewError("文档 XML 根元素外存在多余内容")
        }
        parser.visit()
    }
    if (!found || parser.depth != 0) throw OfficePreviewError("文档 XML 内容不完整")
}

private fun XmlPullParser.attr(key: String): String? {
    for (index in 0 until attributeCount) {
        if (getAttributeName(index) == key) return getAttributeValue(index)
    }
    return null
}

private class PreviewText(val requireComplete: Boolean) {
    private val text = StringBuilder()
    private val limit = if (requireComplete) MAX_ATTACHMENT_TEXT else MAX_TEXT
    var truncated = false
        private set

    fun append(value: String, count: Int = 1) {
        if (truncated || value.isEmpty()) return
        repeat(count) {
            val space = limit - text.length
            if (value.length > space) {
                if (requireComplete) throw OfficePreviewError("文档正文超过手机读取上限")
                text.append(value, 0, space)
                truncated = true
                return
            }
            text.append(value)
        }
    }

    fun removeLast(character: Char) {
        if (!truncated && text.lastOrNull() == character) text.setLength(text.length - 1)
    }

    fun result(): String {
        if (!truncated) return text.toString().trimEnd('\n')
        var end = limit - TRUNCATED.length
        if (text[end - 1].isHighSurrogate()) end--
        return text.substring(0, end) + TRUNCATED
    }
}

private fun PreviewText.readParagraphs(xml: ByteArray, root: String) {
    xml.parseXml(root) {
        when (eventType) {
            XmlPullParser.START_TAG -> when (name) {
                "t" -> append(nextText())
                "tab" -> append("\t")
                "br" -> append(if (attr("type") == "page") "\n【分页】\n" else "\n")
                "cr" -> append("\n")
                "lastRenderedPageBreak" -> append("\n【分页】\n")
            }
            XmlPullParser.END_TAG -> when (name) {
                "p" -> append("\n")
                "tc" -> {
                    removeLast('\n')
                    append("\t")
                }
                "tr" -> {
                    removeLast('\t')
                    append("\n")
                }
            }
        }
    }
}

private data class Page(val xml: ByteArray, val title: String = "")

private fun Map<String, ByteArray>.orderedPages(pattern: Regex): List<Page> {
    val workbook = pattern == sheetPath
    val folder = if (workbook) "xl" else "ppt"
    val root = if (workbook) "workbook" else "presentation"
    val document = get("$folder/$root.xml")
    val relations = get("$folder/_rels/$root.xml.rels")
    val pages = mutableListOf<Page>()
    if (document != null && relations != null) {
        val paths = mutableMapOf<String, String>()
        val used = mutableSetOf<String>()
        val pageTag = if (workbook) "sheet" else "sldId"
        relations.parseXml("Relationships") {
            if (eventType != XmlPullParser.START_TAG || name != "Relationship") return@parseXml
            val target = attr("Target") ?: return@parseXml
            val path = if (target.startsWith('/')) target.drop(1) else "$folder/${target.removePrefix("./")}"
            if ((attr("TargetMode") ?: "Internal") == "Internal" && pattern.matches(path)) {
                val id = attr("Id") ?: return@parseXml
                if (paths.put(id, path) != null || paths.size > MAX_ENTRIES) throw OfficePreviewError("文档页面关系异常")
            }
        }
        document.parseXml(root) {
            if (eventType != XmlPullParser.START_TAG || name != pageTag || depth > 3) return@parseXml
            val id = (0 until attributeCount).firstOrNull {
                getAttributeName(it) == "id" && !getAttributeNamespace(it).isNullOrEmpty()
            }?.let { getAttributeValue(it) } ?: throw OfficePreviewError("文档缺少页面引用")
            val path = paths[id] ?: throw OfficePreviewError("文档页面引用无效或指向外部资源")
            if (!used.add(path)) throw OfficePreviewError("文档包含重复页面引用")
            val title = attr("name")?.let { " · $it" }.orEmpty()
            pages.add(Page(required(path), title))
        }
    } else {
        keys.filter(pattern::matches).sortedBy { pattern.matchEntire(it)!!.groupValues[1].toInt() }
            .forEach { pages.add(Page(required(it))) }
    }
    if (pages.isEmpty()) throw OfficePreviewError("文档缺少工作表或幻灯片")
    return pages
}

private fun ByteArray.sharedStrings(): List<String> {
    val values = mutableListOf<String>()
    val value = StringBuilder()
    var phonetic = false
    parseXml("sst") {
        when (eventType) {
            XmlPullParser.START_TAG -> when (name) {
                "si" -> {
                    if (depth != 2) throw OfficePreviewError("表格共享字符串结构无效")
                    value.clear()
                }
                "rPh" -> phonetic = true
                "t" -> if (!phonetic) value.append(nextText())
            }
            XmlPullParser.END_TAG -> when (name) {
                "rPh" -> phonetic = false
                "si" -> {
                    if (values.size >= 100_000) throw OfficePreviewError("表格共享字符串过多")
                    values.add(value.toString())
                }
            }
        }
    }
    return values
}

private fun PreviewText.readSheet(xml: ByteArray, strings: List<String>) {
    var row = 0
    var column = 0
    var type: String? = null
    var phonetic = false
    xml.parseXml("worksheet") {
        if (eventType == XmlPullParser.END_TAG) {
            if (name == "rPh") phonetic = false
            if (name == "row") append("\n")
        }
        if (eventType != XmlPullParser.START_TAG) return@parseXml
        when (name) {
            "row" -> {
                val next = attr("r")?.toInt() ?: (row + 1)
                if (next <= row || next > 1_048_576) throw OfficePreviewError("表格行号无效")
                append("\n", next - row - 1)
                row = next
                column = 0
            }
            "c" -> {
                type = attr("t")
                val letters = attr("r")?.takeWhile { it in 'A'..'Z' }
                val next = if (letters == null) column + 1 else {
                    if (letters.length !in 1..3) throw OfficePreviewError("表格列号无效")
                    letters.fold(0) { position, letter -> position * 26 + (letter - 'A' + 1) }
                }
                if (next <= column || next > 16_384) throw OfficePreviewError("表格列号无效")
                append("\t", next - maxOf(1, column))
                column = next
            }
            "rPh" -> phonetic = true
            "t" -> if (type == "inlineStr" && !phonetic) append(nextText())
            "v" -> {
                val value = nextText()
                if (type == "s") {
                    val index = value.trim().toIntOrNull() ?: throw OfficePreviewError("表格共享字符串索引无效")
                    append(strings.getOrNull(index) ?: throw OfficePreviewError("表格共享字符串引用无效"))
                } else {
                    append(value)
                }
            }
        }
    }
}

private fun XmlPullParser.repetitions(key: String): Int {
    val value = attr(key) ?: return 1
    return value.toIntOrNull()?.takeIf { it > 0 } ?: throw OfficePreviewError("文档重复次数无效")
}

private fun PreviewText.readOpenDocument(xml: ByteArray, extension: String) {
    val body = when (extension) {
        "odt" -> "text"
        "ods" -> "spreadsheet"
        else -> "presentation"
    }
    var found = false
    var inBody = false
    var paragraph = false
    var page = 0
    var row = PreviewText(requireComplete)
    var cell: PreviewText? = null
    var fallback = ""
    var columns = 1
    var rows = 1
    xml.parseXml("document-content") {
        if (name == body && depth == 3) {
            inBody = eventType == XmlPullParser.START_TAG
            found = true
        }
        if (!inBody || truncated) return@parseXml
        if (row.truncated && name != "table-row") return@parseXml
        val destination = cell ?: this@readOpenDocument
        when (eventType) {
            XmlPullParser.TEXT -> if (paragraph) destination.append(text)
            XmlPullParser.START_TAG -> when (name) {
                "p", "h" -> paragraph = true
                "s" -> destination.append(" ", repetitions("c"))
                "tab" -> destination.append("\t")
                "line-break" -> destination.append("\n")
                "soft-page-break" -> destination.append("\n【分页】\n")
                "page" -> if (extension == "odp") append("【第 ${++page} 页】\n")
                "table" -> if (extension == "ods") {
                    val title = attr("name")?.let { " · $it" }.orEmpty()
                    append("【工作表 ${++page}$title】\n")
                }
                "table-row" -> {
                    row = PreviewText(requireComplete)
                    rows = repetitions("number-rows-repeated")
                }
                "table-cell", "covered-table-cell" -> {
                    cell = PreviewText(requireComplete)
                    columns = repetitions("number-columns-repeated")
                    fallback = attr("string-value") ?: attr("value") ?: attr("date-value") ?: attr("boolean-value").orEmpty()
                }
            }
            XmlPullParser.END_TAG -> when (name) {
                "p", "h" -> {
                    paragraph = false
                    destination.append("\n")
                }
                "table-cell", "covered-table-cell" -> {
                    row.append(destination.result().ifEmpty { fallback } + "\t", columns)
                    cell = null
                }
                "table-row" -> {
                    row.removeLast('\t')
                    append(row.result() + "\n", rows)
                }
            }
        }
    }
    if (!found) throw OfficePreviewError("文档缺少正文")
}
