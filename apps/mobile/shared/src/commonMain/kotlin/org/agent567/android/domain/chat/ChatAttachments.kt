package org.agent567.android.domain.chat

import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.agent567.android.core.model.ChatContentPart
import org.agent567.android.core.model.ChatRole
import org.agent567.android.data.session.sha256MigrationArchive
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MAX_DOCUMENT_BYTES
import org.agent567.android.domain.session.MessageFileAttachment
import org.agent567.android.domain.session.PendingFileAttachment
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.domain.session.decodeAttachmentText
import org.agent567.android.domain.workspace.WorkspaceFileKind
import org.agent567.android.domain.workspace.workspaceFileKind

// Direct requests are assembled in memory, unlike the chunked desktop transfer.
internal const val MAX_DIRECT_FILE_BYTES = MAX_DOCUMENT_BYTES

internal class UnsupportedOfficeDocument : IllegalArgumentException()

internal data class PreparedAttachments(
    val files: List<MessageFileAttachment>,
    val parts: List<ChatContentPart>,
)

internal suspend fun prepareAttachments(
    documents: List<PendingFileAttachment>,
    direct: Boolean,
    reader: ChatAttachmentReader? = null,
    preferOfficeOriginal: Boolean? = null,
): PreparedAttachments {
    if (documents.isEmpty()) return PreparedAttachments(emptyList(), emptyList())
    return withContext(Dispatchers.Default) {
        val parts = mutableListOf<ChatContentPart>()
        val files = documents.map { document ->
            val file = MessageFileAttachment(
                id = document.id,
                fileName = document.fileName,
                mimeType = document.mimeType,
                sizeBytes = document.bytes.size.toLong(),
                sha256 = sha256MigrationArchive(document.bytes),
                readScope = document.readScope,
            )
            if (!direct) return@map file
            val content = file.contentParts(document.bytes, reader, preferOfficeOriginal)
            parts += content
            val tokens = content.filterIsInstance<ChatContentPart.Text>().sumOf { MobileContextManager.estimateText(it.text) }
            file.copy(pendingBytes = document.bytes, textTokens = tokens)
        }
        PreparedAttachments(files, parts)
    }
}

private val mimePattern = Regex("[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+")
private val officeMimeTypes = mapOf(
    "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "doc" to "application/msword",
    "xls" to "application/vnd.ms-excel",
    "ppt" to "application/vnd.ms-powerpoint",
    "odt" to "application/vnd.oasis.opendocument.text",
    "ods" to "application/vnd.oasis.opendocument.spreadsheet",
    "odp" to "application/vnd.oasis.opendocument.presentation",
)

@OptIn(ExperimentalEncodingApi::class)
private fun MessageFileAttachment.contentParts(
    bytes: ByteArray,
    reader: ChatAttachmentReader?,
    preferOfficeOriginal: Boolean?,
): List<ChatContentPart> {
    val name = fileName.substringAfterLast('/').substringAfterLast('\\')
        .filterNot(Char::isISOControl).take(255).ifBlank { "attachment" }
    val scope = readScope.trim().take(300)
    val header = buildString {
        append("\n\n[文件] ").appendLine(name)
        if (scope.isNotEmpty()) append("[阅读要求] ").appendLine(scope)
    }
    val declared = mimeType.substringBefore(';').trim().takeIf(mimePattern::matches) ?: "application/octet-stream"
    val officeMime = officeMimeTypes[name.substringAfterLast('.', "").lowercase()]
        ?: declared.lowercase().takeIf { it in officeMimeTypes.values }
    // Android document providers often return application/octet-stream even for source files.
    val text = if (preferOfficeOriginal == true && officeMime != null) null else decodeAttachmentText(bytes, name)
    if (text != null) {
        // An original sent with a reading instruction accounted for just its header, not a shortened body.
        val originalTokens = if (scope.isEmpty()) 0L else MobileContextManager.estimateText(header)
        val wasShortened = storageKey != null && textTokens > originalTokens && MobileContextManager.estimateText(text) > textTokens
        val summary = if (reader != null) {
            reader.describeIfLarge(text, sha256 ?: sha256MigrationArchive(bytes), wasShortened)
        } else if (wasShortened) {
            "[历史长附件，需切换到支持工具的模型读取]"
        } else null
        val body = buildString {
            append(header)
            if (workspaceFileKind(name) == WorkspaceFileKind.Office) appendLine("[文档提取文字]")
            if (summary != null) {
                appendLine(summary)
            } else {
                appendLine("[文件正文开始]")
                append(text)
                append("\n[文件正文结束]\n")
            }
        }
        return listOf(ChatContentPart.Text(body, fromAttachment = true))
    }
    val pdf = declared.equals("application/octet-stream", true) && bytes.size >= 5 && bytes.decodeToString(0, 5) == "%PDF-"
    // Preserve the binary fallback on older routes, but honor an explicit refusal of Office files.
    if (!pdf && officeMime != null && preferOfficeOriginal == false) {
        if (storageKey == null) throw UnsupportedOfficeDocument()
        return listOf(ChatContentPart.Text("\n[历史附件，仅文件名] $name", fromAttachment = true))
    }
    val type = if (pdf) "application/pdf" else officeMime ?: declared
    return buildList {
        if (scope.isNotEmpty()) {
            add(ChatContentPart.Text(header, fromAttachment = true))
        }
        add(ChatContentPart.File(name, type, Base64.encode(bytes)))
    }
}

/** Resolve only selected user turns. Reserve the current input first, then prefer recent originals. */
internal suspend fun resolveChatAttachments(
    store: SessionStore,
    messages: List<LocalMessage>,
    prompt: LocalMessage,
    currentParts: List<ChatContentPart>,
    reader: ChatAttachmentReader? = null,
    preferOfficeOriginal: Boolean? = null,
): Map<String, List<ChatContentPart>> = withContext(Dispatchers.Default) {
    val parts = mutableMapOf(prompt.id to currentParts)
    var remaining = MAX_DIRECT_FILE_BYTES - prompt.files.sumOf { it.sizeBytes }
    for (message in messages.asReversed()) {
        if (message.role != ChatRole.User || message.sessionId != prompt.sessionId || message.id == prompt.id) continue
        if (message.files.isEmpty()) continue
        parts[message.id] = message.files.flatMap { file ->
            val bytes = if (file.storageKey != null && file.sizeBytes in 1..remaining) store.readMessageFileBytes(file) else null
            if (bytes == null) {
                listOf(ChatContentPart.Text("\n[历史附件，仅文件名] ${file.fileName.take(255)}", fromAttachment = true))
            } else {
                remaining -= bytes.size
                file.contentParts(bytes, reader, preferOfficeOriginal)
            }
        }
    }
    parts
}
