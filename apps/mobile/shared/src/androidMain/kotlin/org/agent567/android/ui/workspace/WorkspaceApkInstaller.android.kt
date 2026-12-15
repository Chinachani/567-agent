package org.agent567.android.ui.workspace

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.WorkspaceApk
import org.agent567.android.domain.workspace.WorkspaceApkSource

class WorkspaceApkProvider : FileProvider()

internal fun Context.canInstallWorkspaceApk(): Boolean =
    Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls()

internal fun Context.workspaceInstallSettings() =
    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName"))

@Suppress("DEPRECATION")
internal fun workspaceInstallIntent(context: Context, file: File): Intent {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.workspace-apk", file)
    return Intent(Intent.ACTION_INSTALL_PACKAGE)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        .putExtra(Intent.EXTRA_RETURN_RESULT, true)
}

@Suppress("DEPRECATION")
internal fun verifyWorkspaceApk(context: Context, file: File, applicationId: String) {
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val archive = context.packageManager.getPackageArchiveInfo(file.absolutePath, flags)
        ?: error("无法解析 APK 或验证签名，请重新构建")
    val signers = if (Build.VERSION.SDK_INT >= 28) archive.signingInfo?.apkContentsSigners else archive.signatures
    check(!signers.isNullOrEmpty() && signers.all { it.toByteArray().isNotEmpty() }) { "APK 缺少有效签名，请重新构建" }
    check(archive.packageName == applicationId) { "APK 包名与当前项目的 applicationId 不一致，请重新构建" }
    check(applicationId != context.packageName && applicationId !in setOf("com.api567.agent", "com.api567.agent.debug", "com.api567.agent.test")) {
        "请通过 567 Agent 的应用更新入口安装更新"
    }
}

internal fun cleanWorkspaceApks(directory: File, now: Long = System.currentTimeMillis()) {
    val cutoff = now - 24 * 60 * 60 * 1000L
    directory.listFiles()?.forEach { file ->
        if (file.name.startsWith("debug-") && file.extension == "apk" && file.lastModified() < cutoff) file.delete()
    }
}

internal suspend fun prepareWorkspaceApk(
    context: Context,
    source: WorkspaceApkSource,
    treeUri: String,
    project: LocalWorkspaceProject,
    apk: WorkspaceApk,
    launch: (Intent, File) -> Unit,
) = withContext(Dispatchers.IO) {
    val directory = File(context.cacheDir, "workspace-apk")
    check(directory.isDirectory || directory.mkdirs()) { "无法创建安装缓存，请检查存储空间" }
    val file = File.createTempFile("debug-", ".apk", directory)
    var handedOff = false
    try {
        val applicationId = file.outputStream().use { source.copyApk(treeUri, project, apk, it) }
        currentCoroutineContext().ensureActive()
        verifyWorkspaceApk(context, file, applicationId)
        check(source.findApk(treeUri, project) == apk) { "项目或 APK 已变化，请刷新后重试" }
        val intent = workspaceInstallIntent(context, file)
        withContext(Dispatchers.Main.immediate) {
            check(context.canInstallWorkspaceApk()) { "安装来源权限已变化，请重新点击「安装 APK」" }
            launch(intent, file)
            handedOff = true
        }
    } finally {
        if (!handedOff) file.delete()
    }
}
