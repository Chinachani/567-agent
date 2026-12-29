package org.agent567.android.domain.session

import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.Charset
import org.agent567.android.domain.workspace.WorkspaceFileKind
import org.agent567.android.domain.workspace.readOfficeAttachment
import org.agent567.android.domain.workspace.workspaceFileKind

private val legacyTextExtensions = setOf(
    "txt", "log", "csv", "tsv", "md", "ini", "cfg", "properties", "json", "xml", "html", "htm",
    "c", "cc", "cpp", "h", "hpp", "java", "kt", "py", "js", "ts", "php", "sql", "bat", "ps1",
)

/** Decode on a worker thread. Raw text and extracted documents share the same display bound. */
internal fun attachmentTextPreview(bytes: ByteArray, fileName: String = ""): String? =
    decodeAttachmentText(bytes, fileName, preview = true)

// A partial decoder stops at an unfinished character without dropping any complete preceding bytes.
private fun decodeStrict(bytes: ByteArray, end: Int, charset: Charset): String? {
    val decoder = charset.newDecoder()
    val input = ByteBuffer.wrap(bytes, 0, end)
    val output = CharBuffer.allocate(end)
    val result = decoder.decode(input, output, end == bytes.size)
    if (!result.isUnderflow) return null
    output.flip()
    return output.toString()
}

private fun decodeLegacyChinese(bytes: ByteArray, fileName: String, end: Int): String? {
    if (fileName.substringAfterLast('.', "").lowercase() !in legacyTextExtensions) return null
    if (bytes.size >= 3 && bytes[0] == 0xef.toByte() && bytes[1] == 0xbb.toByte() && bytes[2] == 0xbf.toByte()) return null
    val charset = runCatching { Charset.forName("GB18030") }.getOrNull() ?: return null
    val text = decodeStrict(bytes, end, charset) ?: return null
    // GB18030 also maps arbitrary byte pairs. Require evidence of Chinese text before using this fallback.
    if (text.none { it in '\u3400'..'\u9fff' } || text.any { it in '\ue000'..'\uf8ff' }) return null
    return text
}

/** Only a preview may end in the middle of a character. A prompt must decode the complete file. */
internal fun decodeAttachmentText(bytes: ByteArray, fileName: String, preview: Boolean = false): String? {
    if (workspaceFileKind(fileName) == WorkspaceFileKind.Office) {
        if (bytes.size < 4 || bytes.decodeToString(0, 4) != "PK\u0003\u0004") return null
        val text = readOfficeAttachment(fileName.substringAfterLast('.').lowercase(), bytes, preview) ?: return null
        if (!preview || text.length <= 32768) return text
        return text.take(if (text[32767].isHighSurrogate()) 32767 else 32768)
    }
    val end = if (preview) minOf(bytes.size, 32768) else bytes.size
    val prefix = bytes.take(8).map { (it.toInt() and 255).toChar() }.joinToString("")
    if (listOf("%PDF-", "PK\u0003\u0004", "\u00d0\u00cf\u0011\u00e0", "\u0089PNG", "GIF8", "\u00ff\u00d8\u00ff", "RIFF", "{\\rtf").any(prefix::startsWith)) return null
    val little = bytes.size >= 2 && bytes[0] == 0xff.toByte() && bytes[1] == 0xfe.toByte()
    val big = bytes.size >= 2 && bytes[0] == 0xfe.toByte() && bytes[1] == 0xff.toByte()
    val text = if (little || big) {
        decodeStrict(bytes, end, Charsets.UTF_16) ?: return null
    } else {
        decodeStrict(bytes, end, Charsets.UTF_8)?.removePrefix("\uFEFF") ?: decodeLegacyChinese(bytes, fileName, end) ?: return null
    }
    if (text.any { it.code in 0..8 || it.code == 11 || it.code in 14..31 || it.code == 127 }) return null
    return text
}
