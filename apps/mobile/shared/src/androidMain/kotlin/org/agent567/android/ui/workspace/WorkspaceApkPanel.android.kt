package org.agent567.android.ui.workspace

import android.app.Activity
import android.content.ActivityNotFoundException
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.io.File
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.LocalWorkspaceRepository
import org.agent567.android.domain.workspace.MAX_WORKSPACE_APK_BYTES
import org.agent567.android.domain.workspace.WorkspaceApk
import org.agent567.android.domain.workspace.WorkspaceApkSource

@Composable
internal actual fun WorkspaceApkPanel(
    repository: LocalWorkspaceRepository,
    treeUri: String,
    project: LocalWorkspaceProject,
    build: ApkBuildState,
    loading: Boolean,
) {
    val context = LocalContext.current
    WorkspaceApkControls(repository as? WorkspaceApkSource, treeUri, project, build, loading, context::canInstallWorkspaceApk)
}

@Composable
internal fun WorkspaceApkControls(
    source: WorkspaceApkSource?,
    treeUri: String,
    project: LocalWorkspaceProject,
    build: ApkBuildState,
    loading: Boolean,
    canInstall: () -> Boolean,
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val state by lifecycle.currentStateFlow.collectAsState()
    var pendingFile by remember { mutableStateOf<File?>(null) }
    var openingSettings by remember { mutableStateOf(false) }
    var notice by remember(build) { mutableStateOf<String?>(null) }
    var refresh by remember { mutableIntStateOf(0) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        notice = when {
            openingSettings -> if (canInstall()) "已允许此来源，请核对文件后再次点击「安装 APK」。"
                else "尚未允许此来源安装应用，可再次点击「安装 APK」前往设置。"
            result.resultCode == Activity.RESULT_OK -> "系统已确认安装完成。"
            else -> "安装已取消或未完成，可重新点击「安装 APK」。"
        }
        pendingFile?.delete()
        pendingFile = null
        openingSettings = false
        refresh++
    }
    val active = state == Lifecycle.State.RESUMED && !loading && build != ApkBuildState.Running
    key(active, build, refresh) {
        val scope = rememberCoroutineScope()
        var apk by remember { mutableStateOf<WorkspaceApk?>(null) }
        var checking by remember { mutableStateOf(true) }
        var preparing by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf<String?>(null) }
        if (active) LaunchedEffect(Unit) {
            try {
                withContext(Dispatchers.IO) { cleanWorkspaceApks(File(context.cacheDir, "workspace-apk")) }
                apk = source?.findApk(treeUri, project)
                if (apk == null) notice = null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                error = failure.apkMessage()
            } finally {
                checking = false
            }
        }
        val detected = apk
        val tooLarge = detected != null && detected.sizeBytes > MAX_WORKSPACE_APK_BYTES
        val busy = preparing || openingSettings || pendingFile != null
        val summary = when {
            build == ApkBuildState.Running -> "命令执行中，结束后将重新检查 APK。"
            checking -> "正在检查调试 APK…"
            detected != null -> {
                val size = if (detected.sizeBytes > 0) Formatter.formatFileSize(context, detected.sizeBytes) else "大小未知"
                val time = if (detected.modifiedAt > 0) DateFormat.getDateTimeInstance().format(Date(detected.modifiedAt)) else "未知"
                "$size · 修改时间 $time"
            }
            else -> "未找到调试 APK，构建后可刷新。"
        }
        Text(summary, style = MaterialTheme.typography.bodyMedium)
        val warning = when (build) {
            ApkBuildState.Failed -> "本次构建失败，已有 APK 可能是旧包。请重新构建或核对修改时间。"
            ApkBuildState.Unknown -> "本次构建结果未知，已有 APK 可能是旧包。请读取运行结果并核对修改时间。"
            else -> null
        }
        warning?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (tooLarge) Text("调试 APK 超过 256 MiB。", color = MaterialTheme.colorScheme.error)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        notice?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
        FilledTonalButton(
            enabled = active && !busy && detected != null && !tooLarge,
            modifier = Modifier.fillMaxWidth(),
            onClick = {
                if (!preparing && !openingSettings && pendingFile == null && detected != null && source != null) {
                    preparing = true
                    notice = null
                    scope.launch {
                        try {
                            if (!canInstall()) {
                                openingSettings = true
                                launcher.launch(context.workspaceInstallSettings())
                            } else {
                                prepareWorkspaceApk(context, source, treeUri, project, detected) { intent, file ->
                                    check(lifecycle.currentState == Lifecycle.State.RESUMED) { "请返回运行页重新确认安装" }
                                    launcher.launch(intent)
                                    pendingFile = file
                                }
                            }
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (failure: Exception) {
                            openingSettings = false
                            notice = failure.apkMessage()
                            refresh++
                        } finally {
                            preparing = false
                        }
                    }
                }
            },
        ) { Text(if (preparing) "正在准备 APK…" else "安装 APK") }
        if (preparing && !openingSettings && pendingFile == null) {
            TextButton(
                onClick = {
                    scope.cancel()
                    notice = "已取消准备安装。"
                    refresh++
                },
                modifier = Modifier.fillMaxWidth(),
            ) { Text("取消准备") }
        } else {
            TextButton(
                enabled = active && !checking && !busy,
                onClick = { notice = null; refresh++ },
                modifier = Modifier.fillMaxWidth(),
            ) { Text("刷新 APK") }
        }
    }
}

private fun Exception.apkMessage(): String = when (this) {
    is ActivityNotFoundException -> "无法打开系统安装器或安装来源设置，请检查系统设置。"
    is SecurityException -> "请检查共享目录和安装来源授权，再刷新重试。"
    is IllegalStateException, is IllegalArgumentException -> message ?: "请刷新 APK 后重试。"
    else -> "读取 APK 失败，请检查共享目录和可用空间后重试。"
}
