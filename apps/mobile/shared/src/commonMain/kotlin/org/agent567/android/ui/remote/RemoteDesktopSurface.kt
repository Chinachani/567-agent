package org.agent567.android.ui.remote

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

@Composable
internal expect fun rememberResetRemoteOverlayPositions(): () -> Unit

@Composable
expect fun RemoteDesktopSurface(
    target: String,
    deviceId: String,
    modifier: Modifier = Modifier,
    onExit: () -> Unit = {},
    onStateChange: (RemotePreviewPhase) -> Unit = {},
)
