package org.agent567.android.ui.chat

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.agent567.android.domain.conversation.PROMPT_ATTACHMENT_MAX_BYTES
import org.agent567.android.domain.conversation.RemoteConversationException
import org.agent567.android.domain.conversation.RemoteUploadSource
import org.agent567.android.domain.remote.connection.RemoteRequestException
import org.agent567.android.domain.session.RemoteFilesUnsupportedException
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.media.rememberUploadPicker

private val uploadLimits = listOf(32, 128, 512, 1024)

private fun limitLabel(mib: Int) = if (mib == 1024) "1 GiB" else "$mib MiB"

/** This panel owns upload selection and cancellation. Confirmed files are never uploaded twice. */
@Composable
internal fun RemoteFileUploadPanel(
    upload: suspend (RemoteUploadSource, (Int, Int) -> Unit) -> String,
    onUsePath: (String) -> Unit,
    onUploaded: () -> Unit,
) {
    val uploader by rememberUpdatedState(upload)
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var files by remember { mutableStateOf(emptyList<RemoteUploadSource>()) }
    var paths by remember { mutableStateOf(emptyMap<Int, String>()) }
    var used by remember { mutableStateOf(emptySet<Int>()) }
    var current by remember { mutableIntStateOf(-1) }
    var progress by remember { mutableFloatStateOf(0f) }
    var job by remember { mutableStateOf<Job?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var limit by rememberSaveable { mutableIntStateOf(uploadLimits.first()) }
    var menu by remember { mutableStateOf(false) }
    val busy = job != null
    val tooLarge = files.withIndex().any { (index, file) -> index !in paths && file.sizeBytes > limit * 1024 * 1024 }
    val picker = rememberUploadPicker(
        onPicked = { picked ->
            if (!busy) {
                files = picked
                paths = emptyMap()
                used = emptySet()
                notice = null
                current = -1
                progress = 0f
            }
        },
        onRejected = { notice = it },
    )
    fun startUpload() {
        notice = null
        job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                files.forEachIndexed { index, file ->
                    if (index in paths) return@forEachIndexed
                    current = index
                    progress = 0f
                    val path = uploader(file) { done, total -> progress = done.toFloat() / total.coerceAtLeast(1) }
                    paths = paths + (index to path)
                    onUploaded()
                }
            } catch (cancelled: CancellationException) {
                notice = Str.uploadCancelled
                throw cancelled
            } catch (_: RemoteFilesUnsupportedException) {
                notice = Str.uploadUnsupported
            } catch (failure: RemoteConversationException) {
                notice = failure.message ?: Str.uploadFailed
            } catch (failure: Exception) {
                notice = when {
                    progress >= 1f -> Str.uploadUnconfirmed
                    failure is RemoteRequestException && progress == 0f &&
                        files[current].sizeBytes > PROMPT_ATTACHMENT_MAX_BYTES -> Str.uploadLargeUnsupported
                    else -> Str.uploadFailed
                }
            } finally {
                job = null
            }
        }
        job?.start()
    }
    Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(Str.uploadTitle, style = MaterialTheme.typography.titleSmall)
            Text(Str.uploadHint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(Str.uploadLimit, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                Box {
                    TextButton(onClick = { menu = true }, enabled = !busy) { Text(limitLabel(limit)) }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        uploadLimits.forEach { value ->
                            DropdownMenuItem(text = { Text(limitLabel(value)) }, onClick = {
                                limit = value
                                menu = false
                            })
                        }
                    }
                }
            }
            files.forEachIndexed { index, file ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        file.fileName, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium,
                        maxLines = 2, overflow = TextOverflow.Ellipsis,
                    )
                    Text(fileSize(file.sizeBytes.toLong()), style = MaterialTheme.typography.bodySmall)
                }
                val path = paths[index]
                when {
                    path != null -> {
                        Text("${Str.uploadComplete} · $path", style = MaterialTheme.typography.bodySmall)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(onClick = {
                                clipboard.setText(AnnotatedString(path))
                                notice = Str.uploadCopied
                            }) { Text(Str.uploadCopy) }
                            TextButton(enabled = index !in used, onClick = {
                                onUsePath(path)
                                used = used + index
                                notice = Str.uploadAdded
                            }) { Text(Str.uploadUse) }
                        }
                    }
                    busy && index == current -> {
                        LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
                        Text(if (progress >= 1f) Str.uploadSaving else "${(progress * 100).toInt()}%", style = MaterialTheme.typography.bodySmall)
                    }
                    else -> Text(Str.uploadWaiting, style = MaterialTheme.typography.bodySmall)
                }
            }
            if (tooLarge) Text(Str.uploadTooLarge, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            notice?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = picker, enabled = !busy) { Text(Str.uploadChoose) }
                if (busy) {
                    TextButton(onClick = { job?.cancel() }) { Text(Str.uploadCancel) }
                } else if (files.size > paths.size) {
                    Button(onClick = ::startUpload, enabled = !tooLarge) {
                        Text(if (current >= 0) Str.uploadRetry else Str.uploadStart)
                    }
                }
            }
        }
    }
}
