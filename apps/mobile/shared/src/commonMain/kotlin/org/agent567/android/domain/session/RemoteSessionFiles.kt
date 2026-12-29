package org.agent567.android.domain.session

import kotlin.io.encoding.Base64
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable
import org.agent567.android.data.session.sha256MigrationArchive
import org.agent567.android.domain.conversation.FILE_CHUNK_BYTES
import org.agent567.android.domain.conversation.MAX_UPLOAD_BYTES

@Serializable
data class RemoteSessionFile(
    val name: String,
    val path: String,
    val isDirectory: Boolean,
    val size: Long,
    val modifiedAt: Double,
    val canSaveOriginal: Boolean = false,
)

@Serializable
data class RemoteSessionFilePage(
    val path: String,
    val entries: List<RemoteSessionFile>,
    val nextOffset: Int? = null,
)

@Serializable
data class RemoteSessionFileChunk(
    val data: String,
    val offset: Int,
    val totalSize: Int,
    val modifiedAt: Double,
    val mimeType: String,
    val originalSha256: String? = null,
)

data class RemoteSessionFileContent(val bytes: ByteArray, val mimeType: String)

class RemoteFilesUnsupportedException : IllegalStateException("Desktop file browsing is unavailable")

typealias SaveRemoteOriginal = suspend (RemoteSessionFile, suspend (ByteArray) -> Unit) -> Unit

/** The directory entry fixes the revision and size before the user selects a destination. */
internal suspend fun copyRemoteOriginal(
    file: RemoteSessionFile,
    write: suspend (ByteArray) -> Unit,
    read: suspend (offset: Int, length: Int) -> RemoteSessionFileChunk?,
) {
    require(file.canSaveOriginal && !file.isDirectory && file.modifiedAt.isFinite())
    require(file.size in 1L..MAX_UPLOAD_BYTES.toLong())
    var offset = 0
    while (offset < file.size) {
        currentCoroutineContext().ensureActive()
        val count = minOf(FILE_CHUNK_BYTES, file.size.toInt() - offset)
        val chunk = read(offset, count) ?: throw RemoteFilesUnsupportedException()
        require(chunk.offset == offset && chunk.totalSize.toLong() == file.size && chunk.modifiedAt == file.modifiedAt)
        require(chunk.data.length == ((count + 2) / 3) * 4 && chunk.originalSha256?.length == 64)
        val bytes = Base64.decode(chunk.data)
        require(bytes.size == count && sha256MigrationArchive(bytes) == chunk.originalSha256)
        currentCoroutineContext().ensureActive()
        write(bytes)
        offset += count
    }
}

/** Never joins bytes from different file versions, and never allocates beyond the negotiated limit. */
suspend fun readRemoteSessionFile(
    read: suspend (offset: Int, length: Int, modifiedAt: Double?) -> RemoteSessionFileChunk?,
): RemoteSessionFileContent {
    var result: ByteArray? = null
    var offset = 0
    var revision: Double? = null
    var mimeType: String? = null
    while (true) {
        currentCoroutineContext().ensureActive()
        val chunk = read(offset, 65536, revision) ?: throw RemoteFilesUnsupportedException()
        require(chunk.totalSize in 0..(10 * 1024 * 1024) && chunk.offset == offset)
        require(chunk.modifiedAt.isFinite() && (revision == null || revision == chunk.modifiedAt))
        require(mimeType == null || mimeType == chunk.mimeType)
        require(chunk.mimeType.length in 1..128 && chunk.data.length <= 87384)
        if (result == null) result = ByteArray(chunk.totalSize)
        require(result.size == chunk.totalSize)
        val bytes = Base64.decode(chunk.data)
        require(bytes.size <= 65536 && offset + bytes.size <= result.size)
        require(bytes.isNotEmpty() || offset == result.size)
        bytes.copyInto(result, offset)
        offset += bytes.size
        revision = chunk.modifiedAt
        mimeType = chunk.mimeType
        if (offset == result.size) return RemoteSessionFileContent(result, chunk.mimeType)
    }
}
