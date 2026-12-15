package org.agent567.android.domain.workspace

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.util.UUID

internal const val TERMUX_RUN_PERMISSION = "com.termux.permission.RUN_COMMAND"
private const val TERMUX_PACKAGE = "com.termux"
private const val RUN_COMMAND_ACTION = "com.termux.RUN_COMMAND"
private const val RUN_COMMAND_PATH = "com.termux.RUN_COMMAND_PATH"
private const val RUN_COMMAND_ARGUMENTS = "com.termux.RUN_COMMAND_ARGUMENTS"
private const val RUN_COMMAND_WORKDIR = "com.termux.RUN_COMMAND_WORKDIR"
private const val RUN_COMMAND_BACKGROUND = "com.termux.RUN_COMMAND_BACKGROUND"

internal fun termuxServiceIntent(): Intent =
    Intent(RUN_COMMAND_ACTION).setClassName(TERMUX_PACKAGE, "com.termux.app.RunCommandService")

// This runs from Termux home so a missing directory can be diagnosed before RUN_COMMAND validates it.
private const val CHECK_COMMAND =
    "cd -- \"\$1\" 2>/dev/null || { [ -r /sdcard ] && [ -x /sdcard ] && exit 72; exit 71; }; " +
        "[ -r . ] && [ -w . ] || exit 72; command -v -- \"\$2\" >/dev/null || exit 127"

private class AndroidTermuxBridge(
    private val context: Context,
    private val repository: AndroidLocalWorkspaceRepository,
    private val history: AndroidTermuxInstallHistory = AndroidTermuxInstallHistory(context),
) : TermuxBridge, TermuxInstallHistory by history {
    private suspend fun resolveWorkdir(treeUri: String, projectId: String): String? {
        val directory = repository.sharedProjectDirectory(treeUri, projectId) ?: return null
        return termuxWorkdir(treeUri, directory)
    }

    override suspend fun inspect(externalRootUri: String?, projectId: String?): TermuxEnvironment {
        if (!isInstalled()) return TermuxEnvironment(false, false, "请先安装并打开 Termux，完成首次初始化。")
        if (externalRootUri.isNullOrBlank()) {
            return TermuxEnvironment(true, false, "请先在编程页面连接可供 Termux 访问的共享目录")
        }
        if (projectId.isNullOrBlank()) {
            return TermuxEnvironment(true, false, "当前会话没有绑定手机项目，请先从聊天页选择项目")
        }
        val workdir = resolveWorkdir(externalRootUri, projectId)
        if (workdir == null) {
            return TermuxEnvironment(true, false, "请刷新项目列表，确认项目仍在手机内部共享存储的所选目录中。")
        }
        if (context.checkSelfPermission(TERMUX_RUN_PERMISSION) != PackageManager.PERMISSION_GRANTED) {
            return TermuxEnvironment(
                installed = true, usable = false, workdir = workdir, permissionRequired = true,
                message = "可以在 Termux 手动运行。若系统支持授权，也可以申请直接执行。",
            )
        }
        return TermuxEnvironment(true, true, "已获 Android 命令权限。可先检测环境，检测时不会运行你的项目命令。", workdir)
    }

    override suspend fun checkCommand(externalRootUri: String, projectId: String, command: String): TermuxFeedback {
        val environment = inspect(externalRootUri, projectId)
        if (!environment.usable) return TermuxFeedback(environment.message)
        val tool = validateTermuxCommand(command).takeWhile { !it.isWhitespace() }
        val runId = UUID.randomUUID().toString()
        // Pass the directory and executable as positional arguments. Never execute the user's command here.
        val arguments = arrayOf("-c", CHECK_COMMAND, "567-check", requireNotNull(environment.workdir), tool)
        start(projectId, runId, arguments, probeTool = tool)
        return TermuxResultReceiver.awaitProbe(runId)
    }

    override suspend fun execute(externalRootUri: String, projectId: String, command: String): TermuxExecutionRequest {
        return submit(projectId, prepareFallback(externalRootUri, projectId, command))
    }

    override suspend fun installTool(externalRootUri: String, projectId: String, tool: String): TermuxExecutionRequest =
        installTool(externalRootUri, projectId, tool, TermuxInstallSource.Current)

    override suspend fun installTool(
        externalRootUri: String,
        projectId: String,
        tool: String,
        source: TermuxInstallSource,
    ): TermuxExecutionRequest {
        val workdir = resolveWorkdir(externalRootUri, projectId) ?: error("项目目录已变化，请刷新后重试。")
        val plan = termuxInstallPlan(workdir, UUID.randomUUID().toString(), tool, source)
        return try {
            withContext(Dispatchers.IO) { history.begin(externalRootUri, projectId, tool, plan.request) }
            currentCoroutineContext().ensureActive()
            check(repository.externalRootUri.value == externalRootUri) { "项目目录已变化，请刷新后重试。" }
            submit(projectId, plan)
        } catch (error: Exception) {
            history.clearInstall(plan.request.runId)
            throw error
        }
    }

    private fun submit(projectId: String, plan: TermuxFallbackPlan): TermuxExecutionRequest {
        start(projectId, plan.request.runId, arrayOf("-lc", plan.command), workdir = plan.request.workdir)
        return plan.request
    }

    private fun start(
        projectId: String,
        runId: String,
        arguments: Array<String>,
        workdir: String? = null,
        probeTool: String? = null,
    ) {
        val callback = TermuxResultReceiver.createCallback(context, projectId, runId, probeTool)
        val intent = termuxServiceIntent().apply {
            putExtra(RUN_COMMAND_PATH, "/data/data/com.termux/files/usr/bin/bash")
            putExtra(RUN_COMMAND_ARGUMENTS, arguments)
            if (workdir != null) putExtra(RUN_COMMAND_WORKDIR, workdir)
            putExtra(RUN_COMMAND_BACKGROUND, true)
            putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", callback)
        }
        val component = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
            else context.startService(intent)
        } catch (error: RuntimeException) {
            TermuxResultReceiver.discard(runId)
            throw when (error) {
                is IllegalStateException -> IllegalStateException("系统限制了后台启动。请在前台打开 Termux 和 567 Agent 后重试，或使用手动运行。", error)
                is SecurityException -> SecurityException("系统拒绝启动 Termux，请检查 Android 命令权限或使用手动运行。", error)
                else -> error
            }
        }
        if (component == null) {
            TermuxResultReceiver.discard(runId)
            error("未找到 Termux 命令服务，请使用手动运行。")
        }
    }

    override fun resultWithoutLog(projectId: String, runId: String): String? =
        history.receipt(projectId, runId) ?: TermuxResultReceiver.resultWithoutLog(projectId, runId)

    override suspend fun prepareFallback(externalRootUri: String, projectId: String, command: String): TermuxFallbackPlan {
        val normalized = validateTermuxCommand(command)
        val workdir = resolveWorkdir(externalRootUri, projectId)
            ?: error("当前 SAF 目录无法映射到 Termux 共享存储")
        val runId = UUID.randomUUID().toString()
        val request = TermuxExecutionRequest(runId, workdir, normalized)
        val script = buildTermuxFallbackCommand(workdir, runId, normalized)
        return TermuxFallbackPlan(request, script)
    }

    private fun isInstalled(): Boolean = runCatching {
        context.packageManager.getApplicationInfo(TERMUX_PACKAGE, 0)
        true
    }.getOrDefault(false)

}

internal fun termuxWorkdir(treeUri: String, directoryName: String): String? {
    if (!treeUri.startsWith("content://") || directoryName.isBlank() || '/' in directoryName) return null
    val parsedUri = Uri.parse(treeUri)
    if (parsedUri.authority != "com.android.externalstorage.documents") return null
    // getTreeDocumentId already decodes the URI. A literal %2F in a folder name must stay literal.
    val documentId = runCatching { DocumentsContract.getTreeDocumentId(parsedUri) }.getOrNull() ?: return null
    if (!documentId.startsWith("primary:")) return null
    val relative = documentId.removePrefix("primary:").split('/').filter(String::isNotEmpty) + directoryName
    if (relative.any { it == "." || it == ".." || it.any { char -> char in "\\\u0000\n\r" } }) return null
    // Android maps /sdcard to the current user's primary storage even without Termux's optional ~/storage links.
    return relative.joinToString("/", prefix = "/sdcard/")
}

actual fun createPlatformTermuxBridge(repository: LocalWorkspaceRepository): TermuxBridge {
    val context = LocalWorkspaceFileSystem.context() ?: return UnavailableTermuxBridge()
    if (repository !is AndroidLocalWorkspaceRepository) return UnavailableTermuxBridge()
    return AndroidTermuxBridge(context, repository)
}
