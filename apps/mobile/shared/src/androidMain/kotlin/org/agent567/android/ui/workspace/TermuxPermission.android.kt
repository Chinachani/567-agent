package org.agent567.android.ui.workspace

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import org.agent567.android.domain.workspace.TERMUX_RUN_PERMISSION

@Composable
internal actual fun rememberTermuxPermissionRequest(onResult: (Boolean) -> Unit): () -> Unit {
    val request = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission(), onResult)
    return {
        try {
            request.launch(TERMUX_RUN_PERMISSION)
        } catch (_: RuntimeException) {
            // Some Android permission controllers do not support custom permissions.
            onResult(false)
        }
    }
}
