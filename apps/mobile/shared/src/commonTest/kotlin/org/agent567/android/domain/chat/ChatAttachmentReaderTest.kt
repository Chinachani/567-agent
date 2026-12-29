package org.agent567.android.domain.chat

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.agent567.android.core.model.ChatContentPart
import org.agent567.android.domain.session.PendingFileAttachment

class ChatAttachmentReaderTest {
    @Test
    fun officeOriginalsUseStandardMediaTypesAndKeepFallbackFiles() = runTest {
        val formats = mapOf(
            "DOCX" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "doc" to "application/msword",
            "xls" to "application/vnd.ms-excel",
            "ppt" to "application/vnd.ms-powerpoint",
            "odt" to "application/vnd.oasis.opendocument.text",
            "ods" to "application/vnd.oasis.opendocument.spreadsheet",
            "odp" to "application/vnd.oasis.opendocument.presentation",
        )
        val documents = formats.keys.map { extension ->
            PendingFileAttachment(extension, "报告.$extension", "application/octet-stream", byteArrayOf(0, 1, 2))
        }
        for (native in listOf(true, null)) {
            val prepared = prepareAttachments(documents, direct = true, preferOfficeOriginal = native)
            assertEquals(formats.values.toList(), prepared.parts.map { (it as ChatContentPart.File).mimeType })
            assertTrue(prepared.parts.all { (it as ChatContentPart.File).base64Data == "AAEC" })
        }
        assertFailsWith<UnsupportedOfficeDocument> {
            prepareAttachments(documents, direct = true, preferOfficeOriginal = false)
        }
        val text = PendingFileAttachment("text", "笔记.txt", "text/plain", "正文".encodeToByteArray())
        val byMime = text.copy(id = "mime", fileName = "清单", mimeType = "Application/MSWord; charset=utf-8")
        val mixed = prepareAttachments(listOf(text, byMime), direct = true, preferOfficeOriginal = true)
        assertTrue("正文" in (mixed.parts.first() as ChatContentPart.Text).text)
        assertEquals("application/msword", (mixed.parts.last() as ChatContentPart.File).mimeType)
        assertTrue(prepareAttachments(documents, direct = false, preferOfficeOriginal = true).parts.isEmpty())
    }

    @Test
    fun sharesTheWindowAcrossFilesAndOffersFullTextWithoutTools() = runTest {
        val body = "甲".repeat(800)
        val first = PendingFileAttachment("first", "稿件.txt", "text/plain", body.encodeToByteArray())
        val second = first.copy(id = "second", bytes = (body + "末尾").encodeToByteArray())
        val reader = ChatAttachmentReader(3600)
        val documents = listOf(first, second)
        val prepared = prepareAttachments(documents, direct = true, reader)
        val parts = prepared.parts.filterIsInstance<ChatContentPart.Text>()
        assertTrue(body in parts.first().text)
        assertTrue(ATTACHMENT_TOOL in parts.last().text)
        assertFalse("末尾" in parts.last().text)
        val plain = prepareAttachments(documents, direct = true)
        assertTrue("末尾" in (plain.parts.last() as ChatContentPart.Text).text)
        val forwarded = ChatAttachmentReader(3600)
        prepareAttachments(documents, direct = false, forwarded)
        assertFalse(forwarded.hasDocuments)
    }

    @Test
    fun paginatesOneLongLineAndLimitsLiteralMatches() = runTest {
        val reader = ChatAttachmentReader(4096)
        val body = "a".repeat(1023) + "😊\r\n订单[1] " + "abc".repeat(1500) + "末尾"
        reader.describeIfLarge(body, "1234567890abcdef", false)
        suspend fun read(offset: Int, query: String? = null) = reader.read(buildJsonObject {
            put("id", "1234567890abcdef")
            put("offset", offset)
            if (query != null) put("query", query)
        })
        val first = read(0)
        assertTrue("offset=1023" in first)
        assertEquals(first, first.encodeToByteArray().decodeToString())
        assertTrue("😊\n订单" in read(1023))
        assertTrue("第 2 行" in read(0, "[1]"))
        assertTrue("末尾" in read(0, "末尾"))
        assertTrue("未找到" in read(0, ".*"))
        val matches = read(0, "abc")
        assertTrue(matches.length <= 1100 && "继续搜索" in matches)
        val tail = read(body.length - 6, "abc")
        assertTrue("第 2 行" in tail && "继续搜索" !in tail)
        assertTrue("核对" in read(1024))
    }

    @Test
    fun rejectsPathsInvalidArgumentsAndUnselectedDocuments() = runTest {
        val reader = ChatAttachmentReader(4096)
        val id = "1234567890abcdef"
        assertNull(reader.describeIfLarge("小文件", "small", false))
        assertFalse(reader.hasDocuments)
        reader.describeIfLarge("private".repeat(1200), id, false)
        val invalid = listOf(
            buildJsonObject { put("id", "../other") },
            buildJsonObject { put("id", "small") },
            buildJsonObject {
                put("id", id)
                put("path", "/tmp/file")
            },
            buildJsonObject {
                put("id", id)
                put("offset", -1)
            },
            buildJsonObject {
                put("id", id)
                put("line", 2)
            },
            buildJsonObject {
                put("id", id)
                put("line", "1")
            },
            buildJsonObject {
                put("id", id)
                put("line", 1)
                put("offset", 0)
            },
            buildJsonObject {
                put("id", id)
                put("query", " ")
            },
        )
        for (args in invalid) {
            val result = reader.read(args)
            assertTrue(result.isNotBlank() && "private" !in result)
        }
    }
}
