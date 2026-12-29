package org.agent567.android.ui.updates

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.Manifest
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.provider.DocumentsContract
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.agent567.android.core.api.AppUpdateCheckResult
import org.agent567.android.core.updates.RELEASE_PACKAGE
import org.agent567.android.ui.i18n.Str

@Composable
actual fun rememberUpdateDownloadActions(source: String, customPrefix: String): UpdateDownloadActions {
    val context = LocalContext.current.applicationContext
    val currentSource = rememberUpdatedState(source)
    val currentPrefix = rememberUpdatedState(customPrefix)
    val actions = remember(context) {
        AndroidUpdateDownloadActions(context) {
            Intent(context, UpdateDownloadService::class.java)
                .putExtra(UpdateDownloadService.SOURCE, currentSource.value)
                .putExtra(UpdateDownloadService.CUSTOM_PREFIX, currentPrefix.value)
        }
    }
    val saveLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/vnd.android.package-archive"),
    ) { uri -> actions.saveTo(uri) }
    // A denied notification permission does not prohibit a user-started foreground download.
    val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    return remember(actions, notificationPermission, saveLauncher) { object : UpdateDownloadActions {
        override val state = actions.state
        override fun pause() = actions.pause()
        override fun resume() = actions.resume()
        override fun install() = actions.install()
        override fun save() = actions.chooseDestination { saveLauncher.launch(it) }

        override fun start(update: AppUpdateCheckResult) {
            if (state.value.hasDownloadFor(update.latestVersion)) return
            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
            actions.start(update)
        }
    } }
}

internal class AndroidUpdateDownloadActions(private val context: Context, private val serviceIntent: () -> Intent) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val state = AndroidUpdateDownloadStore.state
    private var starting = false
    private var pauseRequested = false
    private var installing = false
    init { AndroidUpdateDownloadStore.initialize(context) }

    fun start(update: AppUpdateCheckResult) {
        if (starting || installing || state.value.hasDownloadFor(update.latestVersion)) return
        val asset = update.releasePackage() ?: return
        val spec = ApkDownloadSpec(asset.url, update.latestVersion, asset.name, requireNotNull(asset.size), requireNotNull(asset.sha256))
        val previous = state.value
        starting = true
        pauseRequested = false
        AndroidUpdateDownloadStore.update(UpdateDownloadState(UpdateDownloadPhase.Downloading, spec.version, totalBytes = spec.expectedBytes))
        scope.launch {
            try {
                withContext(Dispatchers.IO) { AndroidUpdateDownloadStore.save(context, spec) }
                if (pauseRequested) AndroidUpdateDownloadStore.update(state.value.copy(phase = UpdateDownloadPhase.Paused))
                else startService()
            } catch (_: Exception) {
                AndroidUpdateDownloadStore.update(previous)
                if (previous.phase == UpdateDownloadPhase.Idle) AndroidUpdateDownloadStore.fail(Str.updateDownloadStartFailed)
            } finally { starting = false }
        }
    }

    fun pause() {
        if (state.value.phase != UpdateDownloadPhase.Downloading) return
        if (starting) {
            pauseRequested = true
            AndroidUpdateDownloadStore.update(state.value.copy(phase = UpdateDownloadPhase.Pausing))
            return
        }
        AndroidUpdateDownloadStore.update(state.value.copy(phase = UpdateDownloadPhase.Pausing))
        runCatching { context.startService(Intent(context, UpdateDownloadService::class.java).setAction(UpdateDownloadService.ACTION_PAUSE)) }
            .onFailure { AndroidUpdateDownloadStore.fail(Str.updateDownloadStartFailed) }
    }

    fun resume() {
        if (starting || state.value.phase !in setOf(UpdateDownloadPhase.Paused, UpdateDownloadPhase.Error)) return
        if (AndroidUpdateDownloadStore.spec == null) return
        startService()
    }

    private fun startService() {
        try {
            AndroidUpdateDownloadStore.update(state.value.copy(phase = UpdateDownloadPhase.Downloading, error = null))
            ContextCompat.startForegroundService(context, serviceIntent())
        } catch (_: Exception) { AndroidUpdateDownloadStore.fail(Str.updateDownloadStartFailed) }
    }

    fun install() {
        if (context.packageName != RELEASE_PACKAGE || state.value.saveOnly) return
        if (installing || state.value.phase != UpdateDownloadPhase.Ready) return
        if (Build.VERSION.SDK_INT >= 26 && !context.packageManager.canRequestPackageInstalls()) {
            runCatching {
                context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }.onFailure { AndroidUpdateDownloadStore.fail(Str.updateDownloadInstallFailed) }
            return
        }
        val spec = AndroidUpdateDownloadStore.spec ?: return
        installing = true
        scope.launch {
            try {
                val file = withContext(Dispatchers.IO) { verifiedPackage(spec) }
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
                context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
            } catch (_: Exception) { AndroidUpdateDownloadStore.fail(Str.updateDownloadInstallFailed) }
            finally { installing = false }
        }
    }

    fun chooseDestination(launch: (String) -> Unit) {
        val current = state.value
        if (!current.saveOnly || current.saving || current.phase != UpdateDownloadPhase.Ready) return
        val spec = AndroidUpdateDownloadStore.spec ?: return
        AndroidUpdateDownloadStore.update(current.copy(saving = true, saveMessage = null))
        try {
            launch(spec.fileName)
        } catch (_: Exception) {
            AndroidUpdateDownloadStore.update(current.copy(saveMessage = Str.updateSaveFailed))
        }
    }

    fun saveTo(uri: Uri?) {
        val current = state.value
        if (!current.saving || !current.saveOnly || current.phase != UpdateDownloadPhase.Ready) return
        if (uri == null) {
            AndroidUpdateDownloadStore.update(current.copy(saving = false))
            return
        }
        val spec = requireNotNull(AndroidUpdateDownloadStore.spec)
        scope.launch {
            val message = withContext(Dispatchers.IO) {
                val resolver = context.contentResolver
                try {
                    val file = verifiedPackage(spec)
                    requireNotNull(resolver.openOutputStream(uri, "w")).use { output ->
                        file.inputStream().use { check(it.copyTo(output) == spec.expectedBytes) }
                    }
                    Str.updateSaved
                } catch (_: Exception) {
                    // CreateDocument always supplies a new file. Keep the verified private copy for retry.
                    runCatching { DocumentsContract.deleteDocument(resolver, uri) }
                    Str.updateSaveFailed
                }
            }
            AndroidUpdateDownloadStore.update(current.copy(saving = false, saveMessage = message))
        }
    }

    private fun verifiedPackage(spec: ApkDownloadSpec): File {
        val directory = AndroidUpdateDownloadStore.directory(context)
        val file = File(directory, spec.fileName)
        ResumableApkDownloader(directory).verifyFile(spec, file)
        verifyApkIdentity(context, file, spec.version)
        return file
    }
}
