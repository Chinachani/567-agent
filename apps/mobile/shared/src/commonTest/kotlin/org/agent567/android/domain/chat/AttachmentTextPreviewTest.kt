package org.agent567.android.domain.chat

import kotlin.test.*
import org.agent567.android.domain.session.attachmentTextPreview

class AttachmentTextPreviewTest {
    @Test
    fun acceptsBothUtf16ByteOrdersAndRejectsIncompleteCharactersInWholeFiles() {
        assertEquals("中", attachmentTextPreview(byteArrayOf(-2, -1, 0x4e, 0x2d)))
        assertEquals("中", attachmentTextPreview(byteArrayOf(-1, -2, 0x2d, 0x4e)))
        assertNull(attachmentTextPreview(byteArrayOf(-1, -2, 0x2d)))
        assertNull(attachmentTextPreview(byteArrayOf(-2, -1, 0xd8.toByte(), 0x00)))
        assertNull(attachmentTextPreview(byteArrayOf(-2, -1, 0xdc.toByte(), 0x00)))
    }

    @Test
    fun legacyChineseFallbackRequiresTextAndPreservesInvalidOrBinaryAttachments() {
        val chinese = byteArrayOf(0xd6.toByte(), 0xd0.toByte(), 0xce.toByte(), 0xc4.toByte())
        assertEquals("中文", attachmentTextPreview(chinese, "LOG.TXT"))
        val fourByteCharacter = byteArrayOf(0x95.toByte(), 0x32, 0x82.toByte(), 0x36)
        assertEquals("中文𠀀", attachmentTextPreview(chinese + fourByteCharacter, "log.csv"))
        assertNull(attachmentTextPreview(chinese, "opaque.bin"))
        assertNull(attachmentTextPreview(chinese + 0x81.toByte(), "broken.csv"))
        assertNull(attachmentTextPreview("\uFEFF".encodeToByteArray() + chinese, "utf8.txt"))
        assertNull(attachmentTextPreview("PK\u0003\u0004".encodeToByteArray() + chinese, "fake.txt"))
        val prefix = "a".repeat(32765)
        assertEquals(prefix + "中", attachmentTextPreview(prefix.encodeToByteArray() + chinese, "log.csv"))
    }

    @Test fun keepsTextCsvMarkdownAndBomEncodingReadable() {
        for (text in listOf("# 报告\n正文", "编号,名称\n00042,中文", "\uFEFFhello")) {
            assertEquals(text.removePrefix("\uFEFF"), attachmentTextPreview(text.encodeToByteArray()))
        }
        val text = "文档内容\n00042"
        val utf16 = byteArrayOf(0xff.toByte(), 0xfe.toByte()) + text.flatMap { listOf(it.code.toByte(), (it.code shr 8).toByte()) }.toByteArray()
        assertEquals(text, attachmentTextPreview(utf16))
    }
    @Test fun rejectsBinaryDocumentsEvenWhenTheirFirstBytesAreValidText() {
        for (bytes in listOf("%PDF-1.4\nplaintext stream".encodeToByteArray(), "PK\u0003\u0004...".encodeToByteArray(), "{\\rtf1 body}".encodeToByteArray(), byteArrayOf(0, 1, 2), byteArrayOf(0xff.toByte()))) {
            assertNull(attachmentTextPreview(bytes))
        }
    }
    @Test fun boundsLongPreviewsWithoutBreakingTheLastUtf8Character() {
        val text = "a".repeat(32767) + "中文"
        assertEquals("a".repeat(32767), attachmentTextPreview(text.encodeToByteArray()))
        assertEquals("", attachmentTextPreview(byteArrayOf()))
    }
}
