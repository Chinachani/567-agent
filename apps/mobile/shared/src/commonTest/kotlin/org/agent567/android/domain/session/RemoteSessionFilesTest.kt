package org.agent567.android.domain.session

import kotlin.io.encoding.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.coroutines.test.runTest
import org.agent567.android.data.session.sha256MigrationArchive
import org.agent567.android.domain.conversation.FILE_CHUNK_BYTES

class RemoteSessionFilesTest {
    private val file = RemoteSessionFile("demo.bin", "demo.bin", false, FILE_CHUNK_BYTES + 3L, 1.25, true)

    private fun chunk(offset: Int, count: Int): RemoteSessionFileChunk {
        val bytes = ByteArray(count) { 1 }
        return RemoteSessionFileChunk(
            Base64.encode(bytes), offset, file.size.toInt(), file.modifiedAt,
            "application/octet-stream", sha256MigrationArchive(bytes),
        )
    }

    @Test
    fun savesVerifiedBlocksInOrderIncludingAShortLastBlock() = runTest {
        val writes = mutableListOf<Int>()
        copyRemoteOriginal(file, { writes.add(it.size) }) { offset, length -> chunk(offset, length) }
        assertEquals(listOf(FILE_CHUNK_BYTES, 3), writes)
    }

    @Test
    fun rejectsTruncatedChangedAndUnconfirmedDataBeforeWriting() = runTest {
        val original = chunk(0, FILE_CHUNK_BYTES)
        listOf(
            original.copy(offset = 1),
            original.copy(modifiedAt = 1.26),
            original.copy(totalSize = 1),
            original.copy(originalSha256 = null),
            original.copy(originalSha256 = "0".repeat(64)),
            original.copy(data = "YQ=="),
        ).forEach { invalid ->
            assertFailsWith<IllegalArgumentException> {
                copyRemoteOriginal(file, { error("Invalid chunk written") }) { _, _ -> invalid }
            }
        }
        assertFailsWith<IllegalArgumentException> {
            copyRemoteOriginal(file.copy(size = 1024L * 1024 * 1024 + 1), {}) { _, _ -> error("Unexpected read") }
        }
    }
}
