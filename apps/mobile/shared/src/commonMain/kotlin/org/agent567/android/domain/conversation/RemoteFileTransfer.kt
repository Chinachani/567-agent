package org.agent567.android.domain.conversation

import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID
import kotlin.io.encoding.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import org.agent567.android.data.session.sha256MigrationArchive
import org.agent567.android.domain.remote.connection.RemoteConnection
import org.agent567.android.domain.remote.protocol.RemoteRequestMethod
import org.agent567.android.ui.i18n.Str

internal const val PROMPT_ATTACHMENT_MAX_BYTES = 12 * 1024 * 1024
internal const val FILE_CHUNK_BYTES = 192 * 1024
internal const val MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
private const val REQUEST_TIMEOUT_MS = 15_000L

/** A granted document is opened only while its transfer is running. */
class RemoteUploadSource(
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Int,
    internal val open: () -> InputStream,
) {
    companion object {
        fun fromBytes(name: String, mimeType: String, bytes: ByteArray) =
            RemoteUploadSource(name, mimeType, bytes.size) { bytes.inputStream() }
    }
}

private suspend fun InputStream.readBlock(buffer: ByteArray, size: Int, last: Boolean) {
    var offset = 0
    while (offset < size) {
        currentCoroutineContext().ensureActive()
        val read = read(buffer, offset, size - offset)
        if (read <= 0) throw RemoteConversationException(Str.uploadChanged)
        offset += read
    }
    if (last && read() != -1) throw RemoteConversationException(Str.uploadChanged)
}

private fun JsonObject?.number(key: String) = (this?.get(key) as? JsonPrimitive)?.intOrNull

private fun JsonObject?.confirmedPath(size: Int): String {
    val path = (this?.get("path") as? JsonPrimitive)?.content.orEmpty()
    val prefix = ".567agent/remote-attachments/"
    val name = path.removePrefix(prefix)
    if (number("sizeBytes") != size || !path.startsWith(prefix) || name.isBlank() || name.length > 256 ||
        name == "." || name == ".." || name.any { it == '/' || it == '\\' || it.code < 32 }
    ) throw RemoteConversationException(Str.uploadUnconfirmed)
    return path
}

private fun extension(method: String, payload: JsonObject) = buildJsonObject {
    put("extensionMethod", method)
    put("payload", payload)
}

internal suspend fun RemoteConnection.sendAttachment(
    sessionId: String?,
    file: RemoteUploadSource,
    standalone: Boolean,
    onProgress: (Int, Int) -> Unit = { _, _ -> },
    checkTarget: suspend () -> Unit = {},
): String {
    val size = file.sizeBytes
    val streaming = standalone && size > PROMPT_ATTACHMENT_MAX_BYTES
    if (size !in 1..MAX_UPLOAD_BYTES || (!standalone && size > PROMPT_ATTACHMENT_MAX_BYTES)) {
        throw RemoteConversationException(Str.uploadInvalidSize)
    }
    if (streaming && !supportsPeerMethod("session.file.transfer.start")) {
        throw RemoteConversationException(Str.uploadLargeUnsupported)
    }
    if (!supportsPeerMethod("session.attachment.transfer.start")) {
        throw RemoteConversationException("请更新电脑端后再发送附件")
    }
    val transferId = "mobile-attachment-" + UUID.randomUUID()
    val id = buildJsonObject { put("transferId", transferId) }
    suspend fun send(method: RemoteRequestMethod, payload: JsonObject): JsonObject? {
        currentCoroutineContext().ensureActive()
        checkTarget()
        return request(method, payload, sessionId, REQUEST_TIMEOUT_MS) as? JsonObject
    }
    onProgress(0, size)
    // Legacy receivers require the digest at start. Large transfers send it at finish instead.
    val buffer = ByteArray(if (streaming) FILE_CHUNK_BYTES else size)
    val hash = MessageDigest.getInstance("SHA-256")
    var started = false
    var input: InputStream? = null
    try {
        val metadata = withContext(Dispatchers.IO) {
            val stream = file.open()
            input = stream
            if (!streaming) stream.readBlock(buffer, size, last = true)
            buildJsonObject {
                put("transferId", transferId)
                put("fileName", file.fileName)
                put("totalBytes", size)
                if (!streaming) {
                    if (standalone) put("purpose", "file")
                    put("mimeType", file.mimeType)
                    put("sha256", sha256MigrationArchive(buffer))
                }
            }
        }
        started = true
        val start = if (streaming) {
            send(RemoteRequestMethod.SessionContext, extension("session.file.transfer.start", metadata))
        } else {
            send(RemoteRequestMethod.SessionAttachmentTransferStart, metadata)
        }
        if (streaming && ((start?.get("accepted") as? JsonPrimitive)?.booleanOrNull != true || start.number("nextChunkIndex") != 0)) {
            throw RemoteConversationException(Str.uploadLargeUnsupported)
        }
        var offset = 0
        var index = 0
        while (offset < size) {
            val count = minOf(FILE_CHUNK_BYTES, size - offset)
            val encoded = withContext(Dispatchers.IO) {
                if (streaming) {
                    checkNotNull(input).readBlock(buffer, count, last = offset + count == size)
                    hash.update(buffer, 0, count)
                }
                val from = if (streaming) 0 else offset
                Base64.encode(buffer, from, from + count)
            }
            val ack = send(RemoteRequestMethod.SessionAttachmentTransferChunk, buildJsonObject {
                put("transferId", transferId)
                put("index", index)
                put("dataBase64", encoded)
            })
            index += 1
            if ((streaming || ack?.containsKey("nextChunkIndex") == true) && ack.number("nextChunkIndex") != index) {
                throw RemoteConversationException(Str.uploadOutOfOrder)
            }
            checkTarget()
            offset += count
            onProgress(offset, size)
        }
        if (standalone) {
            val finish = buildJsonObject {
                put("transferId", transferId)
                if (streaming) put("sha256", hash.digest().joinToString("") { "%02x".format(it) })
            }
            val receipt = send(RemoteRequestMethod.SessionContext, extension("session.file.transfer.finish", finish))
            checkTarget()
            return receipt.confirmedPath(size)
        }
        val receipt = send(RemoteRequestMethod.SessionAttachmentTransferFinish, id)
        return (receipt?.get("attachmentId") as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
            ?: throw RemoteConversationException("电脑端没有确认收到附件，请重新发送")
    } catch (error: Throwable) {
        if (started) withContext(NonCancellable) {
            runCatching { request(RemoteRequestMethod.SessionAttachmentTransferCancel, id, sessionId, 1_000L) }
        }
        throw error
    } finally {
        withContext(NonCancellable + Dispatchers.IO) {
            buffer.fill(0)
            runCatching { input?.close() }
        }
    }
}
