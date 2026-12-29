package org.agent567.android.ui.media

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.agent567.android.domain.conversation.MAX_UPLOAD_BYTES
import org.agent567.android.domain.conversation.RemoteUploadSource
import org.agent567.android.ui.i18n.Str

private val validUploadMime = Regex("[a-z0-9][a-z0-9.+-]{0,126}/[a-z0-9][a-z0-9.+-]{0,126}")

private fun ContentResolver.describeUpload(uri: Uri): RemoteUploadSource {
    require(uri.scheme == ContentResolver.SCHEME_CONTENT)
    val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
    val (rawName, reportedSize) = query(uri, columns, null, null, null)?.use { cursor ->
        require(cursor.moveToFirst())
        val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
        val name = if (nameColumn >= 0) cursor.getString(nameColumn) else null
        val size = if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) cursor.getLong(sizeColumn) else null
        name to size
    } ?: error(Str.uploadReadFailed)
    val size = reportedSize?.takeIf { it >= 0 } ?: openAssetFileDescriptor(uri, "r")?.use { it.length }
    require(size != null && size >= 0)
    if (size !in 1L..MAX_UPLOAD_BYTES.toLong()) error(Str.uploadInvalidSize)
    val name = rawName.orEmpty().replace(Regex("[/\\\\\\p{Cntrl}]"), "_").trim().take(255).ifBlank { "attachment" }
    val mime = getType(uri)?.substringBefore(';')?.trim()?.lowercase()
        ?.takeIf(validUploadMime::matches) ?: "application/octet-stream"
    return RemoteUploadSource(name, mime, size.toInt()) { openInputStream(uri) ?: error(Str.uploadReadFailed) }
}

@Composable
internal actual fun rememberUploadPicker(
    onPicked: (List<RemoteUploadSource>) -> Unit,
    onRejected: (String) -> Unit,
): () -> Unit {
    val resolver = LocalContext.current.applicationContext.contentResolver
    val scope = rememberCoroutineScope()
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        val distinct = uris.distinct()
        if (distinct.isEmpty()) return@rememberLauncherForActivityResult
        if (distinct.size > MAX_MESSAGE_FILE_COUNT) {
            onRejected(Str.uploadSelectionLimit)
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            try {
                val files = withContext(Dispatchers.IO) { distinct.map { resolver.describeUpload(it) } }
                if (files.sumOf { it.sizeBytes.toLong() } > MAX_UPLOAD_BYTES) onRejected(Str.uploadSelectionLimit)
                else onPicked(files)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                onRejected(if (error.message == Str.uploadInvalidSize) Str.uploadInvalidSize else Str.uploadReadFailed)
            }
        }
    }
    return remember(launcher) { { launcher.launch(arrayOf("*/*")) } }
}
