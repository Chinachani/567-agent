package org.agent567.android.domain.workspace

private val aptStatus = Regex("""^(dlstatus|pmstatus):([^:]*):(?:[a-z][a-z0-9-]*:)?([^:]*):(.*)$""")
private val aptPercent = Regex("""[0-9]{1,3}(?:\.[0-9]+)?""")
private val packageName = Regex("""[a-z0-9][a-z0-9+.-]{0,79}""")
private val packageAction = Regex("""^(Preparing to unpack|Unpacking|Setting up|Processing triggers for) ([a-z0-9+.-]+)""")

internal fun termuxInstallProgress(
    runId: String,
    tool: String,
    log: String?,
    exitCode: Int?,
    receipt: String?,
    elapsedMs: Long,
): TermuxInstallProgress {
    val result = when (exitCode) {
        0 -> "安装完成"
        100 -> if ("Could not get lock" in log.orEmpty() || "dpkg frontend lock" in log.orEmpty())
            "包管理器正忙，请等待原任务结束后检测工具" else "安装失败（退出码 100）"
        null -> receipt
        else -> "安装失败（退出码 $exitCode）"
    }
    if (result != null) return TermuxInstallProgress(runId, tool, result, finished = true, exitCode = exitCode)

    val line = log.orEmpty().takeLast(4096).lineSequence().lastOrNull { it.isNotBlank() }?.trim().orEmpty()
    val status = aptStatus.matchEntire(line)
    val action = packageAction.find(line)
    val stage = when {
        status != null -> {
            val (_, type, name, _, message) = status.groupValues
            val phase = when {
                type == "dlstatus" -> "下载"
                message.startsWith("Unpacking") -> "解包"
                message.startsWith("Configuring") -> "配置"
                else -> "安装"
            }
            if (name.matches(packageName) && name.any { it.isLetter() } && name != "dpkg-exec") "$phase $name" else phase
        }
        action != null -> {
            val phase = when (action.groupValues[1]) {
                "Setting up" -> "配置"
                "Processing triggers for" -> "处理触发器"
                else -> "解包"
            }
            "$phase ${action.groupValues[2].take(80)}"
        }
        line.startsWith("Get:") || line.startsWith("Downloading") -> "下载软件包"
        line.startsWith("Reading package lists") || line.startsWith("Building dependency") -> "检查软件包依赖"
        line.startsWith("Checking availability") || line.startsWith("Testing the available") -> "检查镜像"
        line.isEmpty() -> if (elapsedMs >= 18_000L) "尚未收到日志或回执" else "等待 Termux 输出"
        else -> "等待安装结果"
    }
    val percent = status?.groupValues?.get(3)?.takeIf { it.matches(aptPercent) }
        ?.toDoubleOrNull()?.takeIf { it in 0.0..100.0 }?.toInt()
    val stale = if (line.isEmpty()) elapsedMs >= 60_000L else elapsedMs >= 300_000L
    return TermuxInstallProgress(runId, tool, stage, percent, needsCheck = stale)
}
