package org.agent567.android.domain.workspace

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.agent567.android.core.model.ChatToolCall
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val TEST_RUN = "550e8400-e29b-41d4-a716-446655440000"
private const val TEST_TREE = "content://tree"

class TermuxInstallRecoveryTest {
    private class Bridge : TermuxBridge by UnavailableTermuxBridge(), TermuxInstallHistory {
        var saved: TermuxInstallation? = null
        var submissions = 0

        override suspend fun inspect(externalRootUri: String?, projectId: String?) = TermuxEnvironment(true, true, "ready")

        override suspend fun installTool(
            externalRootUri: String,
            projectId: String,
            tool: String,
            source: TermuxInstallSource,
        ) = installTool(externalRootUri, projectId, tool)

        override suspend fun installTool(externalRootUri: String, projectId: String, tool: String): TermuxExecutionRequest {
            val runId = TEST_RUN.dropLast(4) + submissions.toString(16).padStart(4, '0')
            submissions++
            val request = TermuxExecutionRequest(runId, "/sdcard/demo", "install:$tool")
            saved = TermuxInstallation(externalRootUri, projectId, request, TermuxInstallProgress(runId, tool))
            return request
        }

        override fun lastInstall() = saved

        override fun finishInstall(runId: String, summary: String, exitCode: Int?) {
            val task = saved?.takeIf { it.request.runId == runId } ?: return
            saved = task.copy(progress = TermuxInstallProgress(runId, task.progress.tool, summary, finished = true, exitCode = exitCode))
        }

        override fun clearInstall(runId: String) {
            if (saved?.request?.runId == runId) saved = null
        }

        override fun resultWithoutLog(projectId: String, runId: String) =
            saved?.takeIf { it.project == projectId && it.request.runId == runId && it.progress.finished }?.progress?.stage
    }

    @Test
    fun onlyAptReportsProvidePhasePercentagesAndOnlyExitOrReceiptFinishes() {
        fun parse(log: String, elapsed: Long = 0L) = termuxInstallProgress(TEST_RUN, "git", log, null, null, elapsed)
        assertEquals("git · 下载 42%", parse("dlstatus:1:42.9999:Retrieving file 1 of 2").label)
        assertEquals("git · 配置 libc++ 80%", parse("pmstatus:libc++:aarch64:80.0000:Configuring libc++").label)
        assertFalse(parse("pmstatus:git:100:Installed git").finished)
        assertNull(parse("dlstatus:1:101:bad").percent)
        assertNull(parse("pmstatus:git:NaN:bad").percent)
        assertNull(parse("Reading database ... 95%").percent)
        assertNull(parse("dlstatus:1:99:download\r\nUnpacking git (2.0)").percent)
        assertTrue(parse("Unpacking git (2.0)", 300_000L).needsCheck)
        assertTrue(parse("", 60_000L).needsCheck)
    }

    @Test
    fun cancelledChatLeavesAnObservableRunAndRestartReusesTheSameInstallation() = runTest {
        val base = InMemoryLocalWorkspaceRepository()
        base.attachExternalRoot(TEST_TREE)
        val project = base.createProject("demo", WorkspaceTemplate.Node)
        val other = base.createProject("other", WorkspaceTemplate.Node)
        var log = "dlstatus:1:35.0:Retrieving file 1 of 3"
        val repository = object : LocalWorkspaceRepository by base {
            override suspend fun readExecutionLog(projectId: String, runId: String): String {
                assertEquals(project.id, projectId)
                assertEquals(TEST_RUN, runId)
                return log
            }
        }
        val bridge = Bridge()
        var approvals = 0
        fun tools(tracker: TermuxInstallTracker, id: String = project.id) = LocalWorkspaceToolExecutor(
            repository, id, false, true, bridge, TEST_TREE,
            confirmInstall = { approvals++; true }, installations = tracker,
        )
        val call = ChatToolCall("install", "workspace_install_tool", """{"tool":"node"}""")
        val tracker = TermuxInstallTracker(bridge)
        val progress = CompletableDeferred<String>()
        val chat = async {
            tools(tracker).execute(call) { if ("35%" in it.result) progress.complete(it.result) }
        }
        assertTrue(TEST_RUN in progress.await())
        chat.cancelAndJoin()
        val watcher = backgroundScope.launch { tracker.monitor(repository, bridge) }
        log = "pmstatus:nodejs:60.0:Configuring nodejs"
        tracker.installation.first { it?.progress?.percent == 60 }
        watcher.cancelAndJoin()
        val restored = TermuxInstallTracker(bridge)
        assertTrue("勿重复提交" in tools(restored, other.id).execute(call).result)
        log = "installed\n__567_EXIT__=0\n"
        assertTrue("finished" in tools(restored).execute(call).result)
        val reopened = TermuxInstallTracker(bridge)
        reopened.refresh(repository, bridge)
        assertEquals("nodejs · 安装完成", reopened.installation.value?.progress?.label)
        val read = ChatToolCall("read", "workspace_read_execution_log", """{"run_id":"$TEST_RUN"}""")
        assertTrue("installed" in tools(reopened).execute(read).result)
        assertEquals(1, bridge.submissions)
        assertEquals(1, approvals)
        reopened.dismiss(TEST_RUN)
        assertNull(TermuxInstallTracker(bridge).installation.value)
    }

    @Test
    fun reinstallAfterSuccessRequiresFreshApprovalAndBlocksConcurrentSubmissions() = runTest {
        val base = InMemoryLocalWorkspaceRepository()
        base.attachExternalRoot(TEST_TREE)
        val project = base.createProject("demo", WorkspaceTemplate.Node)
        val bridge = Bridge()
        val repository = object : LocalWorkspaceRepository by base {
            override suspend fun readExecutionLog(projectId: String, runId: String): String {
                assertEquals(bridge.saved?.request?.runId, runId)
                return "installed\n__567_EXIT__=0\n"
            }
        }
        fun tools(tracker: TermuxInstallTracker, approve: suspend () -> Boolean) = LocalWorkspaceToolExecutor(
            repository, project.id, false, true, bridge, TEST_TREE,
            confirmInstall = { approve() }, installations = tracker,
        )
        val install = ChatToolCall("install", "workspace_install_tool", """{"tool":"node"}""")
        val tracker = TermuxInstallTracker(bridge)
        assertTrue(TEST_RUN in tools(tracker) { true }.execute(install).result)
        assertEquals(0, tracker.installation.value?.progress?.exitCode)
        val reinstall = ChatToolCall("reinstall", "workspace_install_tool", """{"tool":"nodejs"}""")
        assertTrue("未获确认" in tools(tracker) { false }.execute(reinstall).result)
        assertEquals(1, bridge.submissions)
        assertEquals(TEST_RUN, bridge.saved?.request?.runId)

        val restored = TermuxInstallTracker(bridge)
        val prompted = CompletableDeferred<Unit>()
        val decision = CompletableDeferred<Boolean>()
        val pending = async {
            tools(restored) {
                prompted.complete(Unit)
                decision.await()
            }.execute(reinstall)
        }
        prompted.await()
        val concurrent = tools(restored) { error("重复请求不应再次弹出确认") }.execute(reinstall)
        assertTrue("勿重复提交" in concurrent.result)
        assertEquals(1, bridge.submissions)
        decision.complete(true)
        val result = pending.await().result
        val newRun = requireNotNull(bridge.saved).request.runId
        assertTrue(newRun != TEST_RUN && newRun in result)
        assertEquals(2, bridge.submissions)
        assertEquals(0, restored.installation.value?.progress?.exitCode)
    }

    @Test
    fun receiptRecoversWithoutReadingAReplacementTreeOrReplayingTheCommand() = runTest {
        val bridge = Bridge()
        bridge.installTool(TEST_TREE, "demo", "git")
        val tracker = TermuxInstallTracker(bridge)
        val base = InMemoryLocalWorkspaceRepository()
        base.attachExternalRoot("content://other")
        val repository = object : LocalWorkspaceRepository by base {
            override suspend fun readExecutionLog(projectId: String, runId: String): String = throw AssertionError("wrong tree")
        }
        tracker.refresh(repository, bridge)
        tracker.dismiss(TEST_RUN)
        assertFalse(requireNotNull(tracker.installation.value).progress.finished)
        bridge.finishInstall(TEST_RUN, "Termux 已拒绝外部调用", null)
        tracker.refresh(repository, bridge)
        assertTrue(requireNotNull(tracker.installation.value).progress.finished)
        assertEquals("Termux 已拒绝外部调用", TermuxInstallTracker(bridge).installation.value?.progress?.stage)
        assertEquals(1, bridge.submissions)
    }
}
