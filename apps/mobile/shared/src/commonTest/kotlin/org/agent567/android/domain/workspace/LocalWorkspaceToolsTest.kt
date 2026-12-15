package org.agent567.android.domain.workspace

import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import org.agent567.android.core.model.ChatToolCall
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class LocalWorkspaceToolsTest {
    private class RecordingBridge : TermuxBridge {
        val checks = mutableListOf<String>()
        val submissions = mutableListOf<String>()
        override suspend fun inspect(externalRootUri: String?, projectId: String?) =
            TermuxEnvironment(true, true, "ready", workdir = "/sdcard/$projectId")

        override suspend fun checkCommand(externalRootUri: String, projectId: String, command: String): TermuxFeedback {
            checks.add(command)
            return TermuxFeedback("已找到 node")
        }

        override suspend fun execute(externalRootUri: String, projectId: String, command: String): TermuxExecutionRequest {
            submissions.add(command)
            return TermuxExecutionRequest("550e8400-e29b-41d4-a716-446655440000", "/sdcard/$projectId", command)
        }

        override suspend fun installTool(externalRootUri: String, projectId: String, tool: String) =
            execute(externalRootUri, projectId, "install:$tool")

        override suspend fun prepareFallback(externalRootUri: String, projectId: String, command: String): TermuxFallbackPlan =
            error("unexpected manual command")
    }

    @Test
    fun androidProjectReportsItsDirectoryAndBuildCommandButRequiresExecutionPermission() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("倒计时", WorkspaceTemplate.Android)
        val bridge = RecordingBridge()
        val tools = LocalWorkspaceToolExecutor(repository, project.id, false, termuxBridge = bridge, externalRootUri = "content://tree")
        val info = tools.execute(ChatToolCall("info", "workspace_project_info", "{}")).result
        assertTrue("\"directoryName\":\"倒计时\"" in info)
        assertTrue(APK_BUILD_COMMAND in info && APK_OUTPUT in info)
        val run = ChatToolCall("run", "workspace_run_command", """{"command":"$APK_BUILD_COMMAND"}""")
        assertTrue("尚未允许" in tools.execute(run).result)
        assertTrue(bridge.submissions.isEmpty())
    }

    @Test
    fun modelChecksTheToolAndReceivesShortCommandOutputWithoutResubmitting() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Node)
        val bridge = RecordingBridge()
        var reads = 0
        val logs = object : LocalWorkspaceRepository by repository {
            override suspend fun readExecutionLog(projectId: String, runId: String): String? {
                assertEquals(project.id, projectId)
                return if (++reads < 2) null else "v24.23.0\n__567_EXIT__=0\n"
            }
        }
        var enabled = false
        val tools = LocalWorkspaceToolExecutor(logs, project.id, false, termuxBridge = bridge,
            externalRootUri = "content://tree", allowExecutionProvider = { enabled })
        val check = ChatToolCall("check", "workspace_check_environment", """{"command":"node --version"}""")
        tools.execute(check)
        assertTrue(bridge.checks.isEmpty())
        enabled = true
        assertTrue(tools.execute(check).result.contains("已找到 node"))
        assertEquals(listOf("node --version"), bridge.checks)
        assertTrue(bridge.submissions.isEmpty())
        val result = tools.execute(ChatToolCall("run", "workspace_run_command", check.arguments)).result
        assertTrue("v24.23.0" in result && "finished" in result && "run_id" in result)
        assertEquals(listOf("node --version"), bridge.submissions)
    }

    @Test
    fun installationRequiresExplicitConfirmationAndRechecksAccessAfterWaiting() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Node)
        val bridge = RecordingBridge()
        var root: String? = "content://tree"
        var allowed = true
        var prompts = 0
        val tools = LocalWorkspaceToolExecutor(
            repository, project.id, false, termuxBridge = bridge, externalRootUri = root,
            externalRootUriProvider = { root }, allowExecutionProvider = { allowed },
            confirmInstall = {
                assertEquals("nodejs", it)
                when (++prompts) {
                    1 -> false
                    2 -> true.also { allowed = false }
                    3 -> true.also { root = null }
                    else -> true
                }
            },
        )
        val install = ChatToolCall("setup", "workspace_install_tool", """{"tool":"node"}""")
        tools.execute(ChatToolCall("bad", "workspace_install_tool", """{"tool":"node --flag"}"""))
        assertEquals(0, prompts)
        assertTrue(tools.execute(install).result.contains("未获确认"))
        assertTrue(tools.execute(install).result.contains("未发送"))
        allowed = true
        assertTrue(tools.execute(install).result.contains("未发送"))
        assertTrue(bridge.submissions.isEmpty())
        root = "content://tree"
        val result = tools.execute(install).result
        assertTrue("submitted" in result && "run_id" in result)
        assertEquals(listOf("install:nodejs"), bridge.submissions)
    }

    @Test
    fun cancelledInstallResumesItsIdAndWaitsForExitAcrossChatsWhileServicesReturnEarly() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Node)
        val other = repository.createProject("other", WorkspaceTemplate.Node)
        val bridge = RecordingBridge()
        val tracker = TermuxInstallTracker()
        var prompts = 0
        var reads = 0
        val logs = object : LocalWorkspaceRepository by repository {
            override suspend fun readExecutionLog(projectId: String, runId: String): String {
                assertEquals(project.id, projectId)
                return if (++reads < 15) "Downloading" else "Python installed\n__567_EXIT__=0\n"
            }
        }
        fun tools(id: String) = LocalWorkspaceToolExecutor(logs, id, false, true, bridge, "content://tree",
            confirmInstall = { prompts++; true }, installations = tracker)
        val install = ChatToolCall("setup", "workspace_install_tool", """{"tool":"python"}""")
        val submitted = CompletableDeferred<String>()
        val first = async { tools(project.id).execute(install) { submitted.complete(it.result) } }
        assertTrue("550e8400" in submitted.await())
        first.cancelAndJoin()
        assertTrue("勿重复提交" in tools(other.id).execute(install).result)
        val progress = mutableListOf<String>()
        val result = tools(project.id).execute(install) { progress.add(it.result) }
        assertTrue(progress.any { "Downloading" in it })
        assertTrue("finished" in result.result && "Python installed" in result.result)
        assertEquals(listOf("install:python"), bridge.submissions)
        assertEquals(1, prompts)
        reads = 0
        val service = tools(project.id).execute(ChatToolCall("node", "workspace_run_command", """{"command":"node app.js"}"""))
        assertTrue("running" in service.result)
        assertEquals(1, reads)
    }

    @Test
    fun mobileWorkspacePromptGuidesProjectInspectionAndReflectsPermissions() {
        val bound = buildMobileWorkspaceAgentContext(
            hasBoundProject = true,
            allowWrites = false,
            allowExecution = false,
            webSearchEnabled = true,
        )
        assertTrue(bound.contains("workspace_project_info"))
        assertTrue("AGENTS.md" in bound && "workspace_read_file" in bound)
        assertTrue(bound.contains("workspace_list_files"))
        assertTrue(bound.contains("写入当前为关闭"))
        assertTrue(bound.contains("命令执行当前为关闭"))
        assertTrue(bound.contains("联网搜索当前为开启"))

        val unbound = buildMobileWorkspaceAgentContext(
            hasBoundProject = false,
            allowWrites = false,
            allowExecution = false,
            webSearchEnabled = false,
        )
        assertTrue(unbound.contains("没有绑定手机本地项目"))
        assertTrue(unbound.contains("不要声称已经查看或修改本地代码"))
        assertTrue(unbound.contains("不要调用项目文件或命令工具"))
        assertTrue(!unbound.contains("workspace_read_execution_log"))
    }

    @Test
    fun readAndWriteToolsUseTheSelectedProject() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Html)
        val tools = LocalWorkspaceToolExecutor(repository, project.id, allowWrites = true)

        val read = tools.execute(ChatToolCall("read", "workspace_read_file", "{\"path\":\"index.html\"}"))
        assertTrue(read.result.contains("<!doctype html>"))

        val write = tools.execute(ChatToolCall("write", "workspace_write_file", "{\"path\":\"notes.txt\",\"content\":\"hello\"}"))
        assertTrue(write.result.contains("已写入"))
        assertTrue(repository.listFiles(project.id).any { it.path == "notes.txt" })
    }

    @Test
    fun workspaceToolsStopUsingTheOldProjectAfterTheSessionIsRebound() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val original = repository.createProject("original", WorkspaceTemplate.Html)
        val replacement = repository.createProject("replacement", WorkspaceTemplate.H5)
        var activeProjectId = original.id
        val tools = LocalWorkspaceToolExecutor(
            repository = repository,
            projectId = original.id,
            allowWrites = true,
            projectIdProvider = { activeProjectId },
        )

        activeProjectId = replacement.id
        val result = tools.execute(ChatToolCall("write", "workspace_write_file", "{\"path\":\"notes.txt\",\"content\":\"wrong project\"}"))

        assertTrue(result.result.contains("项目已在本轮对话中更改"))
        assertTrue(repository.readFile(original.id, "notes.txt") == null)
        assertTrue(repository.readFile(replacement.id, "notes.txt") == null)
    }

    @Test
    fun persistsWebSearchResultsAsMobileToolReplies() {
        assertTrue(shouldPersistMobileToolResult("web_search"))
        assertTrue(shouldPersistMobileToolResult("workspace_read_file"))
        assertTrue(!shouldPersistMobileToolResult("other_tool"))
    }

    @Test
    fun writesRemainDisabledUntilExplicitlyEnabled() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Html)
        var allowWrites = false
        val tools = LocalWorkspaceToolExecutor(repository, project.id, allowWrites = false, allowWritesProvider = { allowWrites })

        val result = tools.execute(ChatToolCall("write", "workspace_write_file", "{\"path\":\"notes.txt\",\"content\":\"hello\"}"))

        assertTrue(result.result.contains("尚未允许"))
        assertTrue(repository.listFiles(project.id).none { it.path == "notes.txt" })

        allowWrites = true
        assertTrue(tools.execute(ChatToolCall("write-2", "workspace_write_file", "{\"path\":\"notes.txt\",\"content\":\"hello\"}")).result.contains("已写入"))
    }

    @Test
    fun searchAndSmallEditsStayInsideTheSelectedProject() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Html)
        val tools = LocalWorkspaceToolExecutor(repository, project.id, allowWrites = true)

        val search = tools.execute(ChatToolCall("search", "workspace_search", "{\"query\":\"手机\"}"))
        assertTrue(search.result.contains("index.html"))

        val edit = tools.execute(
            ChatToolCall(
                "edit",
                "workspace_edit_file",
                "{\"path\":\"index.html\",\"oldText\":\"在 567 Agent 手机上继续编辑。\",\"newText\":\"已由手机工具更新。\"}",
            ),
        )
        assertTrue(edit.result.contains("已编辑"))
        assertTrue(repository.readFile(project.id, "index.html").orEmpty().contains("已由手机工具更新。"))
    }

    @Test
    fun commandExecutionRequiresBothExplicitPermissionAndSharedDirectory() = runTest {
        val repository = InMemoryLocalWorkspaceRepository()
        val project = repository.createProject("demo", WorkspaceTemplate.Html)
        val bridge = object : TermuxBridge {
            override suspend fun inspect(externalRootUri: String?, projectId: String?): TermuxEnvironment =
                TermuxEnvironment(installed = true, usable = true, message = "ready", workdir = "/shared/$projectId")

            override suspend fun execute(externalRootUri: String, projectId: String, command: String): TermuxExecutionRequest =
                TermuxExecutionRequest("550e8400-e29b-41d4-a716-446655440000", "/shared/$projectId", command)

            override fun resultWithoutLog(projectId: String, runId: String): String? =
                if (projectId == project.id && runId == "550e8400-e29b-41d4-a716-446655440000") "外部调用被拒绝" else null

            override suspend fun prepareFallback(externalRootUri: String, projectId: String, command: String): TermuxFallbackPlan =
                error("unused")
        }
        val disabled = LocalWorkspaceToolExecutor(
            repository = repository,
            projectId = project.id,
            allowWrites = true,
            allowExecution = false,
            termuxBridge = bridge,
            externalRootUri = "content://tree",
        )
        assertTrue(disabled.execute(ChatToolCall("run", "workspace_run_command", "{\"command\":\"git status\"}")).result.contains("尚未允许"))

        val enabled = LocalWorkspaceToolExecutor(
            repository = repository,
            projectId = project.id,
            allowWrites = true,
            allowExecution = true,
            termuxBridge = bridge,
            externalRootUri = "content://tree",
        )
        val result = enabled.execute(ChatToolCall("run", "workspace_run_command", "{\"command\":\"git status\"}"))
        assertTrue(result.result.contains("550e8400-e29b-41d4-a716-446655440000"))
        assertTrue(result.result.contains("git status"))
        val receipt = enabled.execute(ChatToolCall("read", "workspace_read_execution_log",
            """{"run_id":"550e8400-e29b-41d4-a716-446655440000"}"""))
        assertTrue(receipt.result.contains("外部调用被拒绝"))
    }

    @Test
    fun ordinaryChatKeepsEnvironmentAndSearchToolsWithoutAProject() = runTest {
        val bridge = object : TermuxBridge {
            override suspend fun inspect(externalRootUri: String?, projectId: String?): TermuxEnvironment =
                TermuxEnvironment(installed = false, usable = false, message = "未安装")

            override suspend fun execute(externalRootUri: String, projectId: String, command: String): TermuxExecutionRequest =
                error("unused")

            override suspend fun prepareFallback(externalRootUri: String, projectId: String, command: String): TermuxFallbackPlan =
                error("unused")
        }
        val tools = LocalWorkspaceToolExecutor(
            repository = InMemoryLocalWorkspaceRepository(),
            projectId = null,
            allowWrites = false,
            termuxBridge = bridge,
            webSearch = { query -> "search:$query" },
        )

        val names = tools.definitions.mapNotNull { definition ->
            ((definition["function"] as? kotlinx.serialization.json.JsonObject)?.get("name") as? kotlinx.serialization.json.JsonPrimitive)?.content
        }
        assertTrue("workspace_check_environment" in names)
        assertTrue("web_search" in names)
        assertTrue("workspace_read_file" !in names)
        assertTrue(tools.execute(ChatToolCall("search", "web_search", "{\"query\":\"Kotlin\"}")).result == "search:Kotlin")
    }
}
