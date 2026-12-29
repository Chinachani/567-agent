package org.agent567.android.ui.updates

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.agent567.android.ui.i18n.Str

@Composable
fun UpdateDownloadPanel(
    state: UpdateDownloadState,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onInstall: () -> Unit,
    modifier: Modifier = Modifier,
    onSave: () -> Unit = {},
) {
    if (state.phase == UpdateDownloadPhase.Idle) return
    val numericStyle = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum")
    Column(modifier.fillMaxWidth().padding(bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("${Str.updateDownloadChannel} ${state.version}", style = MaterialTheme.typography.titleSmall)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(Str.updateDownloadProgress(state.downloadedBytes, state.totalBytes), style = numericStyle, modifier = Modifier.weight(1f))
            if (state.phase == UpdateDownloadPhase.Downloading && state.bytesPerSecond > 0) {
                Text(Str.updateDownloadSpeed(state.bytesPerSecond), style = numericStyle)
            }
        }
        if (state.phase == UpdateDownloadPhase.Downloading) {
            LinearProgressIndicator(
                progress = { if (state.totalBytes > 0) (state.downloadedBytes.toFloat() / state.totalBytes).coerceIn(0f, 1f) else 0f },
                modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)),
                strokeCap = StrokeCap.Butt, gapSize = 0.dp, drawStopIndicator = {},
            )
        }
        Text(when (state.phase) {
            UpdateDownloadPhase.Ready -> when {
                state.saving -> Str.updateSaving
                state.saveOnly -> state.saveMessage ?: Str.updateSaveReady
                else -> Str.updateDownloadReady
            }
            UpdateDownloadPhase.Paused -> Str.updateDownloadPaused
            UpdateDownloadPhase.Pausing -> Str.updateDownloadPausing
            UpdateDownloadPhase.Error -> state.error ?: Str.updateDownloadFailed
            UpdateDownloadPhase.Verifying -> Str.updateDownloadVerifying
            else -> if (state.saveOnly) Str.updateReleaseSaveHint else Str.updateDownloadInstallHint
        }, style = MaterialTheme.typography.bodySmall)
        when (state.phase) {
            UpdateDownloadPhase.Downloading -> TextButton(onClick = onPause, modifier = Modifier.heightIn(min = 48.dp)) { Text(Str.updateDownloadPause) }
            UpdateDownloadPhase.Paused, UpdateDownloadPhase.Error -> TextButton(onClick = onResume, modifier = Modifier.heightIn(min = 48.dp)) { Text(Str.updateDownloadResume) }
            UpdateDownloadPhase.Ready -> Button(
                onClick = if (state.saveOnly) onSave else onInstall,
                enabled = !state.saving,
                modifier = Modifier.heightIn(min = 48.dp),
            ) { Text(if (state.saveOnly) Str.updateSaveApk else Str.updateDownloadInstall) }
            else -> Unit
        }
    }
}
