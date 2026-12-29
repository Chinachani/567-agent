package org.agent567.android.ui.media

import android.provider.DocumentsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.agent567.android.domain.session.RemoteSessionFile
import org.agent567.android.domain.session.SaveRemoteOriginal
import org.agent567.android.ui.i18n.Str

@Composable
internal actual fun rememberRemoteOriginalSaver(
    file: RemoteSessionFile,
    download: SaveRemoteOriginal,
    onResult: (String?) -> Unit,
): RemoteOriginalSaver {
    val resolver = LocalContext.current.applicationContext.contentResolver
    val scope = rememberCoroutineScope()
    val result by rememberUpdatedState(onResult)
    var pending by remember { mutableStateOf<SaveRemoteOriginal?>(null) }
    var job by remember { mutableStateOf<Job?>(null) }
    var progress by remember { mutableStateOf<Float?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val transfer = pending
        pending = null
        if (uri == null || transfer == null) return@rememberLauncherForActivityResult
        progress = 0f
        result(null)
        job = scope.launch {
            var complete = false
            try {
                withContext(Dispatchers.IO) {
                    val output = resolver.openOutputStream(uri, "w") ?: error(Str.downloadFailed)
                    output.use {
                        var written = 0L
                        transfer(file) { bytes ->
                            output.write(bytes)
                            written += bytes.size
                            progress = written.toFloat() / file.size
                        }
                        check(written == file.size)
                    }
                    complete = true
                }
                result(Str.downloadComplete)
            } catch (cancelled: CancellationException) {
                result(Str.downloadCancelled)
                throw cancelled
            } catch (_: Exception) {
                result(Str.downloadFailed)
            } finally {
                // ACTION_CREATE_DOCUMENT creates a new document, never an existing file selected for editing.
                if (!complete) withContext(NonCancellable + Dispatchers.IO) {
                    runCatching { DocumentsContract.deleteDocument(resolver, uri) }
                }
                progress = null
                job = null
            }
        }
    }
    return RemoteOriginalSaver(
        progress = progress,
        start = {
            if (pending == null && job == null) {
                pending = download
                launcher.launch(file.name.substringAfterLast('/').substringAfterLast('\\'))
            }
        },
        cancel = { job?.cancel() },
    )
}
