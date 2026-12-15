package org.agent567.android.domain.workspace

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/** Termux can reject RUN_COMMAND before Bash creates the SAF log. */
class TermuxResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val runId = intent.action ?: return
        val result = intent.getBundleExtra("result") ?: return
        val run = synchronized(runs) { runs[runId] }
        val feedback = result.summary(run?.probeTool) ?: return
        if (run?.probeTool == null) {
            val history = AndroidTermuxInstallHistory(context)
            val task = history.lastInstall()
            if (task?.request?.runId == runId && !task.progress.finished) {
                val summary = when (feedback.exitCode) {
                    0 -> "安装完成（Termux 回执）"
                    null -> feedback.text
                    else -> "安装失败（Termux 回执，退出码 ${feedback.exitCode}）"
                }
                history.finishInstall(runId, summary, feedback.exitCode)
            }
        }
        run?.message?.compareAndSet(null, feedback)
    }

    private fun Bundle.summary(probeTool: String?): TermuxFeedback? {
        val error = getInt("err", Activity.RESULT_OK)
        return when {
            error != Activity.RESULT_OK && getString("errmsg").orEmpty().contains("allow-external-apps") ->
                TermuxFeedback("Termux 已拒绝外部调用，命令未启动。在「直接执行」中复制配置命令，粘贴到 Termux 并回车，再返回检测。")
            error == Activity.RESULT_CANCELED -> TermuxFeedback("Termux 已取消本次运行。")
            error != Activity.RESULT_OK -> TermuxFeedback("Termux 返回错误 $error。请检测运行环境，核对存储授权和项目目录。")
            probeTool != null && containsKey("exitCode") -> when (val code = getInt("exitCode")) {
                0 -> TermuxFeedback("检测通过。Termux 可读写项目目录，已找到 $probeTool。")
                71 -> TermuxFeedback("Termux 无法访问共享存储。请在 Termux 运行 $TERMUX_STORAGE_COMMAND 并允许访问存储。", TERMUX_STORAGE_COMMAND)
                72 -> TermuxFeedback("Termux 无法读写项目目录。请检查目录是否仍然存在，并在工作台重新选择共享目录。")
                127 -> termuxInstallHint(probeTool)
                else -> TermuxFeedback("Termux 环境检测失败（退出码 $code）。")
            }
            containsKey("exitCode") -> TermuxFeedback("Termux 已退出（退出码 ${getInt("exitCode")}），未读到日志。请检查共享目录和存储授权。", exitCode = getInt("exitCode"))
            else -> null
        }
    }

    companion object {
        private class Run(val projectId: String, val probeTool: String?, val callback: PendingIntent) {
            val message = MutableStateFlow<TermuxFeedback?>(null)
        }
        private val runs = linkedMapOf<String, Run>()

        internal fun createCallback(context: Context, projectId: String, runId: String, probeTool: String? = null): PendingIntent {
            requireValidExecutionRunId(runId)
            // Termux fills the result bundle. Keep the destination and unique run identity fixed.
            val intent = Intent(context, TermuxResultReceiver::class.java).setAction(runId)
            val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val callback = PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_ONE_SHOT or mutable)
            val expired = synchronized(runs) {
                runs[runId] = Run(projectId, probeTool, callback)
                if (runs.size > 64) {
                    val installation = AndroidTermuxInstallHistory(context).lastInstall()?.request?.runId
                    runs.remove(runs.keys.first { it != installation })
                } else null
            }
            expired?.message?.compareAndSet(null, TermuxFeedback("检测已过期，请重新检测。"))
            expired?.callback?.cancel()
            return callback
        }

        internal fun discard(runId: String) {
            synchronized(runs) { runs.remove(runId) }?.callback?.cancel()
        }

        internal fun resultWithoutLog(projectId: String, runId: String): String? = synchronized(runs) {
            runs[runId]?.takeIf { it.projectId == projectId && it.probeTool == null }?.message?.value?.text
        }

        internal suspend fun awaitProbe(runId: String): TermuxFeedback {
            val run = synchronized(runs) { runs[runId] } ?: return TermuxFeedback("检测已过期，请重新检测。")
            try {
                return withTimeoutOrNull(10_000) { run.message.filterNotNull().first() }
                    ?: TermuxFeedback("未收到检测结果。请在前台打开 Termux，查看通知后再试。")
            } finally {
                discard(runId)
            }
        }
    }
}
