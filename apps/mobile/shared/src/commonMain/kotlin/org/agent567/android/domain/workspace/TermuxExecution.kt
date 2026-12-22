package org.agent567.android.domain.workspace

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.time.Clock

const val DEFAULT_TERMUX_COMMAND = "git --version"
internal const val TERMUX_STORAGE_COMMAND = "termux-setup-storage"
internal const val TERMUX_EXTERNAL_APPS_SETUP_HINT =
    "请在 Termux 中执行下方配置命令，完成后返回这里重新检查。"

internal fun defaultTermuxCommand(template: WorkspaceTemplate, files: List<LocalWorkspaceFile>): String =
    when {
        template == WorkspaceTemplate.Node && files.any { it.path == "server.js" } -> "node server.js"
        template == WorkspaceTemplate.Php -> "php -S 127.0.0.1:8080 -t ."
        template == WorkspaceTemplate.Android && files.any { it.path == APK_BUILD_SCRIPT } -> APK_BUILD_COMMAND
        else -> DEFAULT_TERMUX_COMMAND
    }

/** The command comes from the diagnostic that produced the message, never from parsing terminal output. */
data class TermuxFeedback(
    val text: String = "",
    val copyCommand: String? = null,
    val exitCode: Int? = null,
    val installPackage: String? = null,
) {
    internal fun interactiveCommand(source: TermuxInstallSource): String? {
        val name = installPackage ?: return copyCommand
        if (source == TermuxInstallSource.Current) return copyCommand
        return cernetInstallCommand(requireNotNull(termuxPackageFor(name)), managed = false)
    }
}

data class TermuxEnvironment(
    val installed: Boolean,
    val usable: Boolean,
    val message: String,
    val workdir: String? = null,
    val permissionRequired: Boolean = false,
)

data class TermuxExecutionRequest(
    val runId: String,
    val workdir: String,
    val command: String,
)

data class TermuxFallbackPlan(
    val request: TermuxExecutionRequest,
    val command: String,
)

data class TermuxInstallProgress(
    val runId: String,
    val tool: String,
    val stage: String = "等待 Termux 输出",
    val percent: Int? = null,
    val finished: Boolean = false,
    val needsCheck: Boolean = false,
    val exitCode: Int? = null,
) {
    val label: String get() = "$tool · $stage" + (percent?.let { " $it%" } ?: "")
}

internal data class TermuxInstallation(
    val tree: String,
    val project: String,
    val request: TermuxExecutionRequest,
    val progress: TermuxInstallProgress,
    val changedAt: Long = Clock.System.now().toEpochMilliseconds(),
    val logHash: Int? = null,
)

internal interface TermuxInstallHistory {
    fun lastInstall(): TermuxInstallation?
    fun finishInstall(runId: String, summary: String, exitCode: Int?)
    fun clearInstall(runId: String)
}

/** Termux owns a single package database, even when several chats are active. */
class TermuxInstallTracker(bridge: TermuxBridge? = null) {
    private val history = bridge as? TermuxInstallHistory
    private val current = MutableStateFlow(history?.lastInstall())
    internal val installation = current.asStateFlow()

    private val lock = Mutex()

    internal suspend fun startOrResume(
        tree: String,
        project: String,
        tool: String,
        bridge: TermuxBridge,
        readLog: suspend (String) -> String?,
        submit: suspend () -> TermuxExecutionRequest?,
    ): TermuxExecutionRequest? {
        // Do not queue another approval while the first chat is waiting for its user.
        if (!lock.tryLock()) return null
        try {
            val previous = current.value
            if (previous != null && !previous.progress.finished) {
                val sameProject = previous.tree == tree && previous.project == project
                if (sameProject && previous.progress.tool == tool) return previous.request
                if (!sameProject && bridge.resultWithoutLog(previous.project, previous.request.runId) == null) return null
                refresh(previous, bridge) { if (sameProject) readLog(previous.request.runId) else null }
                if (current.value?.progress?.finished != true) return null
            }
            return submit()?.also { request ->
                current.value = TermuxInstallation(tree, project, request, TermuxInstallProgress(request.runId, tool))
            }
        } finally {
            lock.unlock()
        }
    }

    internal fun update(
        tree: String,
        project: String,
        runId: String,
        log: String?,
        exitCode: Int?,
        receipt: String?,
    ): TermuxInstallProgress? {
        val task = current.value ?: return null
        if (task.tree != tree || task.project != project || task.request.runId != runId) return null
        if (task.progress.finished) return task.progress
        val now = Clock.System.now().toEpochMilliseconds()
        val hash = log?.takeUnless { it.isBlank() }?.takeLast(4096)?.hashCode()
        val changedAt = if (hash != task.logHash) now else task.changedAt.coerceAtMost(now)
        val saved = if (receipt != null) history?.lastInstall()?.progress?.takeIf { it.runId == runId && it.finished } else null
        val progress = if (exitCode == null && saved != null) saved
            else termuxInstallProgress(runId, task.progress.tool, log, exitCode, receipt, now - changedAt)
        val next = task.copy(progress = progress, changedAt = changedAt, logHash = hash)
        if (current.compareAndSet(task, next) && progress.finished && progress != saved) {
            history?.finishInstall(runId, progress.stage, progress.exitCode)
        }
        return current.value?.progress?.takeIf { it.runId == runId }
    }

    private suspend fun refresh(task: TermuxInstallation, bridge: TermuxBridge, readLog: suspend () -> String?) {
        val log = try {
            readLog()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
        if (current.value != task) return
        val runId = task.request.runId
        val exitCode = log?.let { formatTermuxOutput(it, 0).first.exitCode }
        update(task.tree, task.project, runId, log, exitCode, bridge.resultWithoutLog(task.project, runId))
    }

    internal suspend fun refresh(repository: LocalWorkspaceRepository, bridge: TermuxBridge) {
        val task = current.value?.takeUnless { it.progress.finished } ?: return
        refresh(task, bridge) {
            if (repository.externalRootUri.value == task.tree) {
                repository.readExecutionLog(task.project, task.request.runId)
                    .takeIf { repository.externalRootUri.value == task.tree }
            } else null
        }
    }

    internal suspend fun monitor(repository: LocalWorkspaceRepository, bridge: TermuxBridge) {
        installation.map { it?.progress?.takeUnless { progress -> progress.finished }?.runId }
            .distinctUntilChanged().collectLatest { runId ->
                if (runId == null) return@collectLatest
                while (current.value?.progress?.runId == runId) {
                    refresh(repository, bridge)
                    delay(if (current.value?.progress?.needsCheck == true) 30_000L else 5_000L)
                }
            }
    }

    internal suspend fun dismiss(runId: String) = lock.withLock {
        val task = current.value ?: return@withLock
        if (task.request.runId == runId && (task.progress.finished || task.progress.needsCheck)) {
            history?.clearInstall(runId)
            current.value = null
        }
    }
}

interface TermuxBridge {
    suspend fun inspect(externalRootUri: String?, projectId: String?): TermuxEnvironment

    /** Explicit checks only. Foreground refresh uses inspect() without starting Termux. */
    suspend fun checkCommand(externalRootUri: String, projectId: String, command: String): TermuxFeedback =
        TermuxFeedback("当前环境无法检测 Termux 命令。")

    suspend fun execute(externalRootUri: String, projectId: String, command: String): TermuxExecutionRequest

    suspend fun installTool(externalRootUri: String, projectId: String, tool: String): TermuxExecutionRequest =
        error("当前环境无法安装 Termux 工具。")

    suspend fun installTool(
        externalRootUri: String,
        projectId: String,
        tool: String,
        source: TermuxInstallSource,
    ): TermuxExecutionRequest {
        require(source == TermuxInstallSource.Current) { "当前环境不支持指定 Termux 安装源。" }
        return installTool(externalRootUri, projectId, tool)
    }

    /** A terminal receipt when the command service responded but no project log is available. */
    fun resultWithoutLog(projectId: String, runId: String): String? = null

    suspend fun prepareFallback(externalRootUri: String, projectId: String, command: String): TermuxFallbackPlan
}

class UnavailableTermuxBridge : TermuxBridge {
    override suspend fun inspect(externalRootUri: String?, projectId: String?): TermuxEnvironment =
        TermuxEnvironment(false, false, "当前运行环境没有 Termux 执行层")

    override suspend fun execute(externalRootUri: String, projectId: String, command: String): TermuxExecutionRequest =
        error("当前运行环境没有 Termux 执行层")

    override suspend fun prepareFallback(externalRootUri: String, projectId: String, command: String): TermuxFallbackPlan =
        error("当前运行环境没有 Termux 执行层")
}

expect fun createPlatformTermuxBridge(repository: LocalWorkspaceRepository): TermuxBridge

fun validateTermuxCommand(command: String): String {
    val normalized = command.trim()
    require(normalized.isNotBlank()) { "请输入要执行的命令" }
    require(normalized.length <= 4_000) { "命令过长" }
    require(normalized.none { it in "$(){}#'\"\\;|&><`!*?" || it == '\n' || it == '\r' }) {
        "命令不能包含 Shell 控制符、通配符或换行"
    }
    val executable = Regex("^[^\\s]+(?=\\s|$)").find(normalized)?.value.orEmpty().removePrefix("./")
    require(executable in setOf("php", "node", "npm", "npx", "git", "python", "python3", "gradle", "gradlew")) {
        "手机执行层只允许 PHP、Node、npm、npx、Git、Python 和 Gradle 命令"
    }
    return normalized
}

fun buildTermuxFallbackCommand(workdir: String, runId: String, command: String): String =
    loggedTermuxCommand(workdir, runId, validateTermuxCommand(command))

private val androidBuildPackages = APK_BUILD_TOOLS.split(' ').toSet()

internal fun termuxPackageFor(tool: String): String? = when (tool) {
    "node", "nodejs" -> "nodejs"
    "npm", "npx" -> "npm"
    "python3" -> "python"
    "kotlinc" -> "kotlin"
    "zipalign" -> "aapt"
    "javac", "keytool", "openjdk-21" -> "openjdk-21"
    "git", "php", "gradle", "nodejs-lts", in androidBuildPackages -> tool
    else -> null
}

enum class TermuxInstallSource(val label: String) {
    Current("默认源（Termux 当前源）"),
    Cernet("CERNET 镜像"),
}

private const val CERNET_SOURCE = "deb https://mirrors.cernet.edu.cn/termux/apt/termux-main stable main"
private const val CERNET_RETRY = "CERNET 安装失败。请在工作台 → 设置 → Termux 安装源选择「默认源」，再重试安装或重新复制命令。"

internal fun termuxTemplateInstallCommand(source: TermuxInstallSource): String = when (source) {
    TermuxInstallSource.Current -> APK_INSTALL_TOOLS
    TermuxInstallSource.Cernet -> cernetInstallCommand(APK_BUILD_TOOLS, managed = false)
}

/** Separate from project command validation. Only the app supplies the installation command and flags. */
internal fun termuxInstallCommand(tool: String, source: TermuxInstallSource = TermuxInstallSource.Current): String {
    val packageName = requireNotNull(termuxPackageFor(tool)) { "不支持安装此工具。" }
    return when (source) {
        TermuxInstallSource.Current -> aptInstallCommand(packageName, managed = true)
        TermuxInstallSource.Cernet -> cernetInstallCommand(packageName, managed = true)
    }
}

private fun aptInstallCommand(packages: String, managed: Boolean, options: String = ""): String {
    val apt = if (managed) "3>&1 apt -o APT::Status-Fd=3$options" else "apt$options"
    val install = if (managed) {
        "DEBIAN_FRONTEND=noninteractive $apt install -y --no-remove -o DPkg::Lock::Timeout=0 -o Dpkg::Options::=--force-confold"
    } else {
        "$apt install --no-remove"
    }
    return "$apt -o APT::Update::Error-Mode=any update && $install $packages"
}

private fun cernetInstallCommand(packages: String, managed: Boolean): String {
    val options = " -o Dir::Etc::sourcelist=\"\$repo/sources.list\" -o Dir::Etc::sourceparts=-" +
        " -o Dir::State::lists=\"\$repo/lists\" -o Dir::Cache=\"\$repo/cache\""
    val install = aptInstallCommand(packages, managed, options)
    return "( ( repo=\$(mktemp -d \"\${PREFIX:?}/tmp/567agent.XXXXXXXX\") || exit \$?; " +
        "trap 'rm -rf -- \"\$repo\"' EXIT; " +
        "mkdir -p \"\$repo/lists/partial\" \"\$repo/cache/archives/partial\" && " +
        "printf '%s\\n' '$CERNET_SOURCE' > \"\$repo/sources.list\" && $install" +
        ") || { apt_exit=\$?; printf '\\n%s\\n' '$CERNET_RETRY'; exit \"\$apt_exit\"; })"
}

internal fun termuxInstallPlan(
    workdir: String,
    runId: String,
    tool: String,
    source: TermuxInstallSource = TermuxInstallSource.Current,
): TermuxFallbackPlan {
    val install = termuxInstallCommand(tool, source)
    val script = loggedTermuxCommand(workdir, runId, "(cd \"\$HOME\" && $install)")
    return TermuxFallbackPlan(TermuxExecutionRequest(runId, workdir, install), script)
}

private fun quotedTermuxDirectory(workdir: String): String {
    require(
        (workdir.startsWith("/sdcard/") || workdir.startsWith("/data/data/com.termux/files/home/storage/shared/")) &&
            workdir.split('/').none { it == "." || it == ".." } && workdir.none { it in "\u0000\n\r" },
    ) { "Termux 项目目录无效" }
    return "'${workdir.replace("'", "'\\''")}'"
}

internal fun interactiveProjectCommand(workdir: String, command: String): String =
    "(cd -- ${quotedTermuxDirectory(workdir)} && ${validateTermuxCommand(command)})"

private fun loggedTermuxCommand(workdir: String, runId: String, command: String): String {
    requireValidExecutionRunId(runId)
    val quotedWorkdir = quotedTermuxDirectory(workdir)
    val log = ".567agent/runs/$runId.log"
    // A pasted command must not change the user's current directory or close their interactive shell.
    return "(set +e; cd -- $quotedWorkdir || exit \$?; mkdir -p .567agent/runs || exit \$?; " +
        "find .567agent/runs -type f -name '*.log' -mtime +7 -delete 2>/dev/null || true; " +
        "{ $command; } > $log 2>&1; agent567_exit_code=\$?; " +
        "printf '\\n__567_EXIT__=%s\\n' \"\$agent567_exit_code\" >> $log; " +
        "printf '567 Agent · 退出码 %s，请返回运行页查看输出。\\n' \"\$agent567_exit_code\"; exit \"\$agent567_exit_code\")"
}

internal fun termuxInstallHint(tool: String): TermuxFeedback {
    val packageName = termuxPackageFor(tool) ?: return TermuxFeedback("请检查项目中的 $tool 文件和执行权限。")
    val command = "pkg install $packageName"
    return TermuxFeedback("未找到 $tool。请先在 Termux 中运行 $command，再返回这里重试。", command, installPackage = packageName)
}

private fun nodeDependencyHint(name: String): TermuxFeedback {
    val command = "pkg install $name"
    return TermuxFeedback("Node 依赖的 $name 版本过旧。可在聊天中让助理更新 $name，或在 Termux 运行 $command。", command, installPackage = name)
}

internal fun formatTermuxOutput(raw: String, limit: Int = 60_000): Pair<TermuxFeedback, Boolean> {
    val marker = Regex("(?:^|\\n)__567_EXIT__=(\\d+)\\s*$").find(raw)
        ?: return TermuxFeedback(raw.takeLast(limit)) to false
    val code = marker.groupValues[1]
    val status = if (code == "0") "执行完成" else "执行失败（退出码 $code）"
    val output = raw.substring(0, marker.range.first).trim().takeLast(limit)
    val missing = if (code == "127") Regex("(?:^|: )(git|php|node|npm|npx|python3?|gradle): command not found$")
        .find(output)?.groupValues?.get(1) else null
    val missingBuildTool = if (code != "0") Regex("(?:^|\\n)缺少 (kotlinc|javac|keytool|aapt2|d8|zipalign|apksigner|curl)，请在 Termux 运行 ")
        .find(output)?.groupValues?.get(1) else null
    val guidance = when {
        missingBuildTool != null -> termuxInstallHint(missingBuildTool)
        code == "100" && ("dpkg frontend lock" in output || "Could not get lock" in output) ->
            TermuxFeedback("Termux 正在处理另一项安装。请等待原任务完成并检查工具是否可用，避免重复安装。")
        missing != null -> termuxInstallHint(missing)
        code != "0" && output.contains("CANNOT LINK EXECUTABLE \"node\"") && output.contains("__hash_memory") ->
            nodeDependencyHint("libc++")
        code != "0" && output.contains("CANNOT LINK EXECUTABLE \"node\"") && output.contains("OSSL_PROVIDER_add_conf_parameter") ->
            nodeDependencyHint("openssl")
        else -> null
    }
    val text = listOfNotNull(status, guidance?.text, output).joinToString("\n").trimEnd()
    return TermuxFeedback(text, guidance?.copyCommand, code.toIntOrNull(), guidance?.installPackage) to true
}
