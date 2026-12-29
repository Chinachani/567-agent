package org.agent567.android.ui.media

import androidx.compose.runtime.Composable
import org.agent567.android.domain.session.RemoteSessionFile
import org.agent567.android.domain.session.SaveRemoteOriginal

internal class RemoteOriginalSaver(
    val progress: Float?,
    val start: () -> Unit,
    val cancel: () -> Unit,
)

@Composable
internal expect fun rememberRemoteOriginalSaver(
    file: RemoteSessionFile,
    download: SaveRemoteOriginal,
    onResult: (String?) -> Unit,
): RemoteOriginalSaver
