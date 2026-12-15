package org.agent567.android.domain.workspace

import android.content.Context
import kotlin.time.Clock

internal class AndroidTermuxInstallHistory(context: Context) : TermuxInstallHistory {
    private val preferences = context.getSharedPreferences("termux-install", Context.MODE_PRIVATE)

    override fun lastInstall(): TermuxInstallation? = synchronized(preferences) {
        val runId = preferences.getString("run", null) ?: return null
        if (runCatching { requireValidExecutionRunId(runId) }.isFailure) return null
        val tool = preferences.getString("tool", null) ?: return null
        val summary = preferences.getString("result", null)
        TermuxInstallation(
            tree = preferences.getString("tree", null) ?: return null,
            project = preferences.getString("project", null) ?: return null,
            request = TermuxExecutionRequest(
                runId,
                preferences.getString("workdir", null) ?: return null,
                preferences.getString("command", null) ?: return null,
            ),
            progress = TermuxInstallProgress(
                runId, tool, summary ?: "正在核对安装结果", finished = summary != null,
                exitCode = preferences.getInt("exit", -1).takeIf { it >= 0 },
            ),
            changedAt = preferences.getLong("started", 0L),
        )
    }

    fun begin(tree: String, project: String, tool: String, request: TermuxExecutionRequest) = synchronized(preferences) {
        check(!preferences.contains("run") || preferences.contains("result")) {
            "已有安装任务，请在工作台「运行」核对进度，勿重复提交。"
        }
        val saved = preferences.edit().clear()
            .putString("run", request.runId)
            .putString("tree", tree)
            .putString("project", project)
            .putString("tool", tool)
            .putString("workdir", request.workdir)
            .putString("command", request.command)
            .putLong("started", Clock.System.now().toEpochMilliseconds())
            .commit()
        if (!saved) {
            clearInstall(request.runId)
            error("无法保存安装任务，请检查设备存储空间。")
        }
    }

    fun receipt(projectId: String, runId: String): String? = synchronized(preferences) {
        if (preferences.getString("run", null) == runId && preferences.getString("project", null) == projectId)
            preferences.getString("result", null) else null
    }

    override fun finishInstall(runId: String, summary: String, exitCode: Int?) = synchronized(preferences) {
        if (preferences.getString("run", null) == runId) {
            preferences.edit().putString("result", summary).putInt("exit", exitCode ?: -1).apply()
        }
    }

    override fun clearInstall(runId: String) = synchronized(preferences) {
        if (preferences.getString("run", null) == runId) preferences.edit().clear().apply()
    }
}
