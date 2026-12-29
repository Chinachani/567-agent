package org.agent567.android.ui.updates

import androidx.compose.runtime.Composable
import kotlinx.coroutines.flow.StateFlow
import org.agent567.android.core.api.AppUpdateCheckResult
import org.agent567.android.core.updates.officialApkUrl
import org.agent567.android.core.updates.ReleaseApkAsset

enum class UpdateDownloadPhase { Idle, Downloading, Pausing, Paused, Verifying, Ready, Error }

data class UpdateDownloadState(
    val phase: UpdateDownloadPhase = UpdateDownloadPhase.Idle,
    val version: String = "",
    val downloadedBytes: Long = 0,
    val totalBytes: Long = 0,
    val error: String? = null,
    val bytesPerSecond: Long = 0,
    val saveOnly: Boolean = false,
    val saving: Boolean = false,
    val saveMessage: String? = null,
)

internal fun AppUpdateCheckResult.releasePackage(): ReleaseApkAsset? {
    if (!hasUpdate || error != null || apkName == null || apkUrl == null) return null
    if (apkUrl != officialApkUrl(latestVersion, apkName)) return null
    if (apkSize == null || apkSize !in 1..1024L * 1024 * 1024) return null
    if (apkSha256 == null || !apkSha256.matches(Regex("[0-9a-fA-F]{64}"))) return null
    return ReleaseApkAsset(apkUrl, apkName, apkSize, apkSha256)
}

internal fun UpdateDownloadState.hasDownloadFor(version: String): Boolean =
    saving || phase == UpdateDownloadPhase.Downloading || phase == UpdateDownloadPhase.Pausing ||
        phase == UpdateDownloadPhase.Verifying ||
        (this.version == version && (phase == UpdateDownloadPhase.Paused || phase == UpdateDownloadPhase.Ready))

interface UpdateDownloadActions {
    val state: StateFlow<UpdateDownloadState>
    fun start(update: AppUpdateCheckResult)
    fun pause()
    fun resume()
    fun install()
    fun save()
}

@Composable
expect fun rememberUpdateDownloadActions(source: String, customPrefix: String): UpdateDownloadActions
