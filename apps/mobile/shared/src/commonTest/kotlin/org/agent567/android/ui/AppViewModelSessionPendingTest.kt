package org.agent567.android.ui

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.agent567.android.app.StartupPage
import org.agent567.android.app.AppContainer
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.auth.SettingsTokenStore
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.domain.workspace.InMemoryLocalWorkspaceRepository
import org.agent567.android.domain.workspace.LocalWorkspaceRepository
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.WorkspaceEditorFile
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.domain.workspace.TermuxBridge
import org.agent567.android.domain.workspace.TermuxEnvironment
import org.agent567.android.domain.workspace.TermuxExecutionRequest
import org.agent567.android.domain.workspace.TermuxFallbackPlan
import org.agent567.android.core.model.ChatRole
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.ToolTrace
import org.agent567.android.domain.session.MessageImage
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.ui.chat.formatDraftHandoffText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.agent567.android.ui.navigation.AppRoute
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.navigation.MainTab
import org.agent567.android.ui.navigation.tab

/**
 * 驱动真实 [AppViewModel.openChat]：切换会话必须清空 pending 图片，防止串会话发送。
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AppViewModelSessionPendingTest : AppViewModelTestFixture() {

    private fun navigationContainer() = AppContainer(
        preferences = AppPreferences(MapSettings()).withTestLogin(),
        tokenStore = InMemoryTokenStore(),
        sessionStore = SettingsSessionStore(MapSettings(), dispatcher),
        localWorkspace = InMemoryLocalWorkspaceRepository(),
    )

    @Test fun previewAndOversizedPasteCannotOverwriteProjectFiles() = runTest(dispatcher) {
        val container = navigationContainer()
        val files = container.localWorkspace
        val project = files.createProject("预览", WorkspaceTemplate.Blank)
        val longLine = "文".repeat(1_135_818)
        files.writeFile(project.id, "large.txt", longLine)
        files.writeFile(project.id, "small.txt", "小文件")
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        advanceUntilIdle()
        vm.openWorkspace()
        vm.selectWorkspaceFile("large.txt")
        advanceUntilIdle()
        val previousFile = vm.state.value
        vm.setWorkspaceFileContent("片段")
        vm.saveWorkspaceFile()
        advanceUntilIdle()
        assertTrue(files.readFile(project.id, "large.txt") == longLine)
        vm.selectWorkspaceFile("small.txt")
        advanceUntilIdle()
        vm.setWorkspaceFileContent("过期输入", previousFile)
        assertEquals("小文件", vm.state.value.workspaceEditor?.text)
        vm.setWorkspaceFileContent("\n".repeat(2048))
        assertEquals("小文件", vm.state.value.workspaceEditor?.text)
        assertTrue(vm.state.value.workspaceError.orEmpty().contains("2,048"))
        vm.setWorkspaceFileContent(longLine)
        assertTrue(vm.state.value.workspaceError != null)
        vm.saveWorkspaceFile()
        advanceUntilIdle()
        assertEquals("小文件", files.readFile(project.id, "small.txt"))
        vm.setWorkspaceFileContent("正常编辑")
        vm.saveWorkspaceFile()
        advanceUntilIdle()
        assertEquals("正常编辑", files.readFile(project.id, "small.txt"))
    }

    @Test fun lateFileReadsAndProjectCreationCannotReplaceTheCurrentSelection() = runTest(dispatcher) {
        val files = InMemoryLocalWorkspaceRepository()
        val first = files.createProject("首页", WorkspaceTemplate.Blank)
        val second = files.createProject("接口", WorkspaceTemplate.Node)
        files.writeFile(first.id, "slow.txt", "旧文件")
        val read = CompletableDeferred<Unit>()
        val create = CompletableDeferred<Unit>()
        val repository = object : LocalWorkspaceRepository by files {
            override suspend fun readForEditor(projectId: String, path: String): WorkspaceEditorFile? {
                if (path == "slow.txt") read.await()
                return files.readForEditor(projectId, path)
            }

            override suspend fun createProject(name: String, template: WorkspaceTemplate): LocalWorkspaceProject {
                create.await()
                return files.createProject(name, template)
            }
        }
        val sessions = SettingsSessionStore(MapSettings(), dispatcher)
        val chat = sessions.createSession("接口测试", workspaceProjectId = second.id)
        val vm = createViewModel(AppContainer(
            preferences = AppPreferences(MapSettings()).withTestLogin(),
            tokenStore = InMemoryTokenStore(), sessionStore = sessions, localWorkspace = repository,
        ))
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        vm.openProjectWorkspace(first.id)
        advanceUntilIdle()
        vm.selectWorkspaceFile("slow.txt")
        runCurrent()
        assertEquals(null, vm.state.value.workspaceEditor)
        vm.saveWorkspaceFile()
        vm.selectWorkspaceFile("AGENTS.md")
        runCurrent()
        vm.setWorkspaceFileContent("最新草稿")
        read.complete(Unit)
        advanceUntilIdle()
        assertEquals("AGENTS.md", vm.state.value.workspaceFilePath)
        assertEquals("最新草稿", vm.state.value.workspaceEditor?.text)
        assertEquals("旧文件", files.readFile(first.id, "slow.txt"))
        vm.createWorkspaceProject("延迟创建", WorkspaceTemplate.Blank)
        runCurrent()
        vm.handleSystemBack()
        vm.openChat(chat.id)
        runCurrent()
        create.complete(Unit)
        advanceUntilIdle()
        assertEquals(second.id, sessions.getSession(chat.id)?.workspaceProjectId)
        assertEquals(second.id, vm.state.value.workspaceProjectId)
        assertTrue(vm.state.value.workspaceProjects.any { it.name == "延迟创建" })
    }

    @Test fun modelGroupsReturnToTheDrawerOriginAndSurviveCancelledLogin() = runTest(dispatcher) {
        val vm = createViewModel(navigationContainer())
        advanceUntilIdle()
        vm.openModelGroups()
        assertEquals(AppRoute.ModelGroups, vm.state.value.route)
        assertTrue(vm.state.value.canNavigateBack)
        vm.loginForGroupSelection()
        vm.handleSystemBack()
        assertEquals(AppRoute.ModelGroups, vm.state.value.route)
        vm.handleSystemBack()
        assertEquals(AppRoute.NewChat, vm.state.value.route)
        vm.selectMainTab(MainTab.Programming)
        vm.openModelGroups()
        vm.navigateBackFromSecondary()
        assertEquals(AppRoute.Programming, vm.state.value.route)
    }

    @Test fun toolReplayRowsStayInHistoryButOutOfTheChatAndDraftHandoff() = runTest(dispatcher) {
        val container = navigationContainer()
        val vm = createViewModel(container)
        advanceUntilIdle()
        val store = container.sessionStore
        val id = store.createSession(title = "编程").id
        val trace = ToolTrace("completed", "call1", "workspace_list_files", result = "[{}]")
        val user = LocalMessage("q", id, ChatRole.User, "查询项目", MessageStatus.Complete, 1L)
        val reply = LocalMessage("a", id, ChatRole.Assistant, "已查询。", MessageStatus.Complete, 2L, toolEvents = listOf(trace))
        val tool = LocalMessage("tool-call1", id, ChatRole.Tool, "[{}]", MessageStatus.Complete, 3L, toolCallId = "call1")
        store.replaceMessages(id, listOf(user, reply, tool))
        vm.openChat(id)
        advanceUntilIdle()
        assertEquals(listOf(user, reply), vm.state.value.messages)
        store.upsertMessage(tool.copy(id = "old", content = "<!doctype html>", toolCallId = null))
        advanceUntilIdle()
        assertEquals(listOf(user, reply), vm.state.value.messages)
        assertEquals("call1", store.getMessages(id)[2].toChatMessage().toolCallId)
        assertEquals("已查询。", formatDraftHandoffText(store.getMessages(id), listOf("a", "tool-call1", "old")))
    }

    @Test fun ordinaryAndAssistantChatsStartUnboundAndKeepOnlyTheirOwnExplicitSelection() = runTest(dispatcher) {
        val container = navigationContainer()
        val files = container.localWorkspace
        val first = files.createProject("网页", WorkspaceTemplate.Html)
        val second = files.createProject("工具", WorkspaceTemplate.Blank)
        val store = container.sessionStore
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        vm.openProjectWorkspace(first.id)
        advanceUntilIdle()
        vm.handleSystemBack()
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        val assistant = requireNotNull(vm.state.value.currentSessionId)
        assertEquals(null, vm.state.value.workspaceProjectId)
        assertEquals(null, store.getSession(assistant)?.workspaceProjectId)
        vm.selectWorkspaceProject(second.id)
        advanceUntilIdle()
        assertEquals(second.id, store.getSession(assistant)?.workspaceProjectId)
        assertEquals(first.id, container.preferences.workspaceProjectId.value)

        vm.startNewPhoneChat()
        advanceUntilIdle()
        val ordinary = requireNotNull(vm.state.value.currentSessionId)
        assertEquals(null, vm.state.value.workspaceProjectId)
        assertEquals(null, store.getSession(ordinary)?.workspaceProjectId)
        vm.onDraftChange("保留在当前会话")
        vm.selectWorkspaceProject(first.id)
        advanceUntilIdle()
        assertTrue(vm.listComposerFiles(first.id).isNotEmpty())
        vm.selectWorkspaceProject(null)
        advanceUntilIdle()
        vm.refreshWorkspace()
        advanceUntilIdle()
        assertEquals(null, store.getSession(ordinary)?.workspaceProjectId)
        assertEquals(true, store.getSession(ordinary)?.workspaceBindingInitialized)
        assertEquals(null, vm.state.value.workspaceProjectId)
        assertTrue(vm.listComposerFiles(first.id).isEmpty())
        assertEquals("保留在当前会话", vm.state.value.draft)
        assertEquals(listOf(ordinary), vm.sessionListItems().map { it.id })
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(assistant, vm.state.value.currentSessionId)
        assertEquals(second.id, vm.state.value.workspaceProjectId)
    }

    @Test fun rapidUnbindWinsOverAPendingSelectionAndCreatingFromChatKeepsTheWorkspaceDefault() = runTest(dispatcher) {
        val files = InMemoryLocalWorkspaceRepository()
        val first = files.createProject("默认项目", WorkspaceTemplate.Html)
        val second = files.createProject("另一个项目", WorkspaceTemplate.Node)
        val store = SettingsSessionStore(MapSettings(), dispatcher)
        val slowWrite = CompletableDeferred<Unit>()
        val delayed = object : SessionStore by store {
            override suspend fun bindWorkspaceProject(sessionId: String, projectId: String?) {
                if (projectId == second.id) slowWrite.await()
                store.bindWorkspaceProject(sessionId, projectId)
            }
        }
        val prefs = AppPreferences(MapSettings()).apply {
            welcomed = true
            setWorkspaceProjectId(first.id)
        }
        val vm = createViewModel(AppContainer(
            preferences = prefs.withTestLogin(), tokenStore = InMemoryTokenStore(), sessionStore = delayed, localWorkspace = files,
        ))
        advanceUntilIdle()
        val chat = store.createSession("普通会话", workspaceProjectId = first.id)
        vm.openChat(chat.id)
        vm.selectWorkspaceProject(second.id)
        runCurrent()
        vm.selectWorkspaceProject(null)
        runCurrent()
        slowWrite.complete(Unit)
        advanceUntilIdle()
        assertEquals(null, vm.state.value.workspaceProjectId)
        assertEquals(null, store.getSession(chat.id)?.workspaceProjectId)

        vm.openWorkspace()
        advanceUntilIdle()
        vm.createWorkspaceProject("对话项目", WorkspaceTemplate.Blank)
        vm.createWorkspaceProject("对话项目", WorkspaceTemplate.Blank)
        advanceUntilIdle()
        val created = files.projects.value.single { it.name == "对话项目" }
        assertEquals(3, files.projects.value.size)
        vm.handleSystemBack()
        assertEquals(created.id, vm.state.value.workspaceProjectId)
        assertEquals(created.id, store.getSession(chat.id)?.workspaceProjectId)
        assertEquals(first.id, prefs.workspaceProjectId.value)
    }

    @Test fun programmingCreatesInTheRequestedProjectAndManagesOnlyThatChat() = runTest(dispatcher) {
        val container = navigationContainer()
        val files = container.localWorkspace
        val default = files.createProject("首页", WorkspaceTemplate.Html)
        val target = files.createProject("接口", WorkspaceTemplate.Node)
        val store = container.sessionStore
        val existing = store.createSession(title = "已有会话", workspaceProjectId = default.id)
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        assertEquals(default.id, vm.state.value.workspaceProjectId)

        vm.newProjectChat(target.id)
        advanceUntilIdle()
        val id = requireNotNull(vm.state.value.currentSessionId)
        assertTrue(id != existing.id)
        val chat = vm.state.value.route as AppRoute.Chat
        assertEquals(id, chat.sessionId)
        assertEquals(ChatSurface.Cloud, chat.surface)
        assertFalse(chat.isAssistant)
        assertEquals(target.id, vm.state.value.workspaceProjectId)
        assertEquals(target.id, store.getSession(id)?.workspaceProjectId)
        files.writeFile(target.id, "资料/使用 说明.md", "仅限接口项目")
        assertTrue("资料/使用 说明.md" in vm.listComposerFiles(target.id))
        assertTrue(vm.listComposerFiles(default.id).isEmpty())
        vm.onDraftChange("保留接口草稿")
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(AppRoute.Programming, vm.state.value.route)
        assertEquals(
            mapOf(existing.id to default.id, id to target.id),
            vm.sessionListItems().associate { it.id to it.workspaceProjectId },
        )

        vm.renameSession(id, "  接口联调  ")
        advanceUntilIdle()
        val renamed = vm.sessionListItems().single { it.id == id }
        assertEquals("接口联调", renamed.title)
        assertEquals(target.id, renamed.workspaceProjectId)
        vm.openSessionItem(renamed)
        advanceUntilIdle()
        assertEquals(AppRoute.Chat(id, title = renamed.title), vm.state.value.route)
        assertEquals("保留接口草稿", vm.state.value.draft)
        vm.navigateBackFromSecondary()
        assertEquals(AppRoute.Programming, vm.state.value.route)
        vm.deleteSession(id)
        advanceUntilIdle()
        assertEquals(null, store.getSession(id))
        assertEquals(existing.id, vm.sessionListItems().single().id)
        assertEquals(existing.title, store.getSession(existing.id)?.title)
        assertEquals(AppRoute.Programming, vm.state.value.route)
        assertFalse(vm.state.value.canNavigateBack)
    }

    @Test fun programmingFolderAndWorkspaceChangesLeaveBackgroundChatBoundToItsProject() = runTest(dispatcher) {
        val container = navigationContainer()
        val files = container.localWorkspace
        val original = files.createProject("原项目", WorkspaceTemplate.Html)
        val folder = files.createProject("浏览项目", WorkspaceTemplate.Node)
        val other = files.createProject("另一个项目", WorkspaceTemplate.Blank)
        files.writeFile(folder.id, "only-here.txt", "浏览内容")
        val store = container.sessionStore
        val background = store.createSession(title = "后台会话", workspaceProjectId = original.id)
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.openChat(background.id)
        advanceUntilIdle()
        vm.onDraftChange("原项目草稿")
        vm.selectMainTab(MainTab.Programming)
        vm.openProjectWorkspace(folder.id)
        advanceUntilIdle()
        assertEquals(AppRoute.Workspace, vm.state.value.route)
        assertEquals(folder.id, vm.state.value.workspaceProjectId)
        assertTrue(vm.state.value.workspaceFiles.any { it.path == "only-here.txt" })
        assertEquals(original.id, store.getSession(background.id)?.workspaceProjectId)

        vm.selectWorkspaceProject(other.id)
        advanceUntilIdle()
        assertEquals(other.id, vm.state.value.workspaceProjectId)
        assertEquals(original.id, store.getSession(background.id)?.workspaceProjectId)
        vm.createWorkspaceProject("新文件夹", WorkspaceTemplate.H5)
        advanceUntilIdle()
        val created = files.projects.value.single { it.name == "新文件夹" }
        assertEquals(created.id, vm.state.value.workspaceProjectId)
        assertEquals(original.id, store.getSession(background.id)?.workspaceProjectId)
        vm.handleSystemBack()
        assertEquals(AppRoute.Programming, vm.state.value.route)
        val item = vm.sessionListItems().single()
        assertEquals(original.id, item.workspaceProjectId)
        vm.openSessionItem(item)
        advanceUntilIdle()
        assertEquals(background.id, vm.state.value.currentSessionId)
        assertEquals(original.id, vm.state.value.workspaceProjectId)
        assertEquals("原项目草稿", vm.state.value.draft)
    }

    @Test fun programmingIgnoresMissingProjectsAndCallbacksAfterLeavingTheTab() = runTest(dispatcher) {
        val container = navigationContainer()
        val project = container.localWorkspace.createProject("项目", WorkspaceTemplate.Blank)
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        vm.openProjectWorkspace("removed")
        vm.newProjectChat("removed")
        advanceUntilIdle()
        assertEquals(AppRoute.Programming, vm.state.value.route)
        assertEquals(project.id, vm.state.value.workspaceProjectId)
        assertTrue(container.sessionStore.sessions.value.isEmpty())

        // Leave before the dispatcher runs the pending creation.
        vm.newProjectChat(project.id)
        vm.openNewPhoneDraft()
        advanceUntilIdle()
        assertEquals(AppRoute.NewChat, vm.state.value.route)
        assertTrue(container.sessionStore.sessions.value.isEmpty())

        vm.openProjectWorkspace(project.id)
        vm.newProjectChat(project.id)
        advanceUntilIdle()
        assertEquals(AppRoute.NewChat, vm.state.value.route)
        assertTrue(container.sessionStore.sessions.value.isEmpty())
    }

    @Test fun runCommandsFollowProjectsAcrossCreationSelectionAndRestart() = runTest(dispatcher) {
        val files = InMemoryLocalWorkspaceRepository()
        files.attachExternalRoot("content://test/tree/apps")
        val android = files.createProject("日历", WorkspaceTemplate.Android)
        val node = files.createProject("服务", WorkspaceTemplate.Node)
        val otherNode = files.createProject("接口", WorkspaceTemplate.Node)
        val php = files.createProject("网站", WorkspaceTemplate.Php)
        val settings = MapSettings()
        val submissions = mutableListOf<Pair<String, String>>()
        val bridge = object : TermuxBridge {
            override suspend fun inspect(externalRootUri: String?, projectId: String?) = TermuxEnvironment(true, true, "ready")
            override suspend fun execute(externalRootUri: String, projectId: String, command: String): TermuxExecutionRequest {
                submissions.add(projectId to command)
                return TermuxExecutionRequest("run-${submissions.size}", projectId, command)
            }
            override fun resultWithoutLog(projectId: String, runId: String) = "done"
            override suspend fun prepareFallback(externalRootUri: String, projectId: String, command: String): TermuxFallbackPlan =
                error("unexpected manual execution")
        }
        fun open() = createViewModel(AppContainer(
            preferences = AppPreferences(settings).withTestLogin(),
            tokenStore = InMemoryTokenStore(), sessionStore = SettingsSessionStore(settings, dispatcher),
            localWorkspace = files, termuxBridge = bridge,
        ))
        val vm = open()
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        advanceUntilIdle()
        assertEquals(android.id, vm.state.value.workspaceProjectId)
        vm.setTermuxCommand("python -I build_apk.py")
        val previousProject = vm.state.value
        vm.selectWorkspaceProject(node.id)
        advanceUntilIdle()
        vm.setTermuxCommand("过期命令", previousProject)
        vm.runTermuxCommand(previousProject)
        advanceUntilIdle()
        assertEquals("node server.js", vm.state.value.termuxCommand)
        vm.setTermuxCommand("npm start")
        vm.setTermuxCommand("node " + "a".repeat(4000))
        assertEquals("npm start", vm.state.value.termuxCommand)
        assertTrue(vm.state.value.workspaceError.orEmpty().contains("4,000"))
        vm.flushWorkspaceCommands()
        assertTrue("npm start" in AppPreferences(settings).workspaceCommandDrafts.values)
        vm.selectWorkspaceProject(otherNode.id)
        advanceUntilIdle()
        assertEquals("node server.js", vm.state.value.termuxCommand)
        vm.setTermuxCommand("")
        vm.selectWorkspaceProject(php.id)
        advanceUntilIdle()
        assertEquals("php -S 127.0.0.1:8080 -t .", vm.state.value.termuxCommand)
        vm.createWorkspaceProject("插件", WorkspaceTemplate.Blank)
        advanceUntilIdle()
        assertEquals("git --version", vm.state.value.termuxCommand)
        vm.selectWorkspaceProject(node.id)
        advanceUntilIdle()
        assertEquals("npm start", vm.state.value.termuxCommand)
        assertTrue(submissions.isEmpty())
        vm.runTermuxCommand()
        advanceUntilIdle()
        assertEquals(listOf(node.id to "npm start"), submissions)
        vm.selectWorkspaceProject(android.id)
        advanceUntilIdle()
        assertEquals("python -I build_apk.py", vm.state.value.termuxCommand)
        assertTrue(vm.state.value.termuxOutput.text.isEmpty())
        val reopened = open()
        advanceUntilIdle()
        reopened.selectMainTab(MainTab.Programming)
        advanceUntilIdle()
        reopened.selectWorkspaceProject(node.id)
        advanceUntilIdle()
        assertEquals("npm start", reopened.state.value.termuxCommand)
        reopened.selectWorkspaceProject(otherNode.id)
        advanceUntilIdle()
        assertEquals("", reopened.state.value.termuxCommand)
        assertEquals(1, submissions.size)
    }

    @Test fun termuxRejectionAndMissingLogStopPollingWithoutResubmission() = runTest(dispatcher) {
        val files = InMemoryLocalWorkspaceRepository()
        files.attachExternalRoot("content://test/tree/external")
        files.createProject("demo", WorkspaceTemplate.Node)
        var submissions = 0
        var result: String? = "Termux 已拒绝外部调用"
        val bridge = object : TermuxBridge {
            override suspend fun inspect(externalRootUri: String?, projectId: String?) = TermuxEnvironment(true, true, "ready")
            override suspend fun execute(externalRootUri: String, projectId: String, command: String) =
                TermuxExecutionRequest("run-${++submissions}", projectId, command)
            override fun resultWithoutLog(projectId: String, runId: String) = result
            override suspend fun prepareFallback(externalRootUri: String, projectId: String, command: String): TermuxFallbackPlan =
                error("unexpected manual execution")
        }
        val vm = createViewModel(AppContainer(
            preferences = AppPreferences(MapSettings()).withTestLogin(),
            tokenStore = InMemoryTokenStore(), sessionStore = SettingsSessionStore(MapSettings(), dispatcher),
            localWorkspace = files, termuxBridge = bridge,
        ))
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        advanceUntilIdle()
        vm.runTermuxCommand()
        advanceUntilIdle()
        assertEquals(result, vm.state.value.termuxOutput.text)
        assertFalse(vm.state.value.termuxRunning)
        result = null
        val start = testScheduler.currentTime
        vm.runTermuxCommand()
        advanceUntilIdle()
        assertTrue(testScheduler.currentTime - start <= 16_000)
        assertTrue(vm.state.value.termuxOutput.text.contains("避免重复执行"))
        result = "迟到的回执"
        vm.readTermuxResult()
        advanceUntilIdle()
        assertEquals(result, vm.state.value.termuxOutput.text)
        assertEquals(2, submissions)
    }

    @Test fun manualRunReadsOnlyTheBoundResultAndNeverRequestsAutomaticExecution() = runTest(dispatcher) {
        val files = InMemoryLocalWorkspaceRepository()
        files.attachExternalRoot("content://test/tree/external")
        val project = files.createProject("Manual", WorkspaceTemplate.Node)
        val next = files.createProject("Next", WorkspaceTemplate.Html)
        val repository = object : LocalWorkspaceRepository by files {
            override suspend fun readExecutionLog(projectId: String, runId: String): String {
                assertEquals(project.id, projectId)
                assertEquals("manual-1", runId)
                return "version\n__567_EXIT__=0\n"
            }
        }
        val bridge = object : TermuxBridge {
            override suspend fun inspect(externalRootUri: String?, projectId: String?) =
                TermuxEnvironment(true, false, "需要授权", permissionRequired = true)
            override suspend fun execute(externalRootUri: String, projectId: String, command: String): TermuxExecutionRequest =
                error("unexpected automatic execution")
            override suspend fun prepareFallback(externalRootUri: String, projectId: String, command: String) =
                TermuxFallbackPlan(TermuxExecutionRequest("manual-1", projectId, command), "manual $command")
        }
        val vm = createViewModel(AppContainer(
            preferences = AppPreferences(MapSettings()).withTestLogin(),
            tokenStore = InMemoryTokenStore(), sessionStore = SettingsSessionStore(MapSettings(), dispatcher),
            localWorkspace = repository, termuxBridge = bridge,
        ))
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        advanceUntilIdle()
        vm.setTermuxCommand("node --version")
        vm.prepareTermuxFallback()
        advanceUntilIdle()
        assertEquals("manual node --version", vm.state.value.termuxFallbackCommand)
        vm.readTermuxResult()
        vm.inspectTermux()
        advanceUntilIdle()
        assertEquals("执行完成\nversion", vm.state.value.termuxOutput.text)
        vm.selectWorkspaceProject(next.id)
        advanceUntilIdle()
        vm.readTermuxResult()
        advanceUntilIdle()
        assertTrue(vm.state.value.termuxFallbackCommand.isEmpty())
        assertTrue(vm.state.value.termuxOutput.text.isEmpty())
    }

    @Test fun assistantIsAPhoneChatAndRetainsUnsentInputAcrossTabs() = runTest(dispatcher) {
        val container = navigationContainer()
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        val assistantId = requireNotNull(vm.state.value.currentSessionId)
        assertEquals(MainTab.Assistant, vm.state.value.route.tab)
        vm.onDraftChange("帮我做一个相册")
        vm.addPendingImages(listOf(MessageImage("photo", "image/png", base64Data = "abc")))
        vm.selectMainTab(MainTab.Programming)
        vm.openNewPhoneDraft()
        vm.selectMainTab(MainTab.Assistant)
        assertEquals("帮我做一个相册", vm.state.value.draft)
        assertEquals("photo", vm.state.value.pendingImages.single().id)
        assertEquals(assistantId, container.sessionStore.sessions.value.single().id)
        assertTrue(vm.sessionListItems().isEmpty())
        vm.sendMessage()
        assertEquals(AppRoute.ModelGroups, vm.state.value.route)
        vm.handleSystemBack()
        assertEquals("帮我做一个相册", vm.state.value.draft)
        assertEquals(MainTab.Assistant, vm.state.value.route.tab)
        assertFalse(vm.state.value.canNavigateBack)
    }

    @Test fun drawerAndNestedPagesPopInOrderWithoutExitingTheApp() = runTest(dispatcher) {
        val vm = createViewModel(navigationContainer())
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        vm.openProfile()
        vm.openSettings()
        vm.openDataSettings()
        vm.openAbout()
        for (page in listOf(AppRoute.SettingsData, AppRoute.Settings, AppRoute.Me, AppRoute.Programming)) {
            assertTrue(vm.state.value.canNavigateBack)
            vm.handleSystemBack()
            assertEquals(page, vm.state.value.route)
        }
        assertFalse(vm.state.value.canNavigateBack)
        vm.openRemoteDevices()
        vm.openDeviceDetail("test")
        vm.openDeviceCapabilities("test")
        vm.navigateBackFromSecondary()
        assertEquals(AppRoute.DeviceDetail("test"), vm.state.value.route)
        vm.handleSystemBack()
        assertEquals(AppRoute.RemoteDevices, vm.state.value.route)
        vm.handleSystemBack()
        assertEquals(AppRoute.Programming, vm.state.value.route)
        vm.openProfile()
        vm.openAccount()
        vm.openLogin()
        vm.handleSystemBack()
        assertEquals(AppRoute.Account, vm.state.value.route)
        vm.handleSystemBack()
        assertEquals(AppRoute.Me, vm.state.value.route)
    }

    @Test fun historyChatAndEditorUseTheSameBackPathAndKeepTheDraft() = runTest(dispatcher) {
        val container = navigationContainer()
        val vm = createViewModel(container)
        advanceUntilIdle()
        container.preferences.authUserId = 7
        val session = container.sessionStore.createSession(title = "草稿")
        vm.openPhoneSessions()
        vm.openChat(session.id, title = session.title)
        vm.onDraftChange("保留我")
        vm.openWorkspace()
        vm.setWorkspacePreviewOpen(true)
        vm.handleSystemBack()
        assertEquals(AppRoute.Workspace, vm.state.value.route)
        assertFalse(vm.state.value.workspacePreviewOpen)
        vm.navigateBackFromSecondary()
        assertEquals(AppRoute.Chat(session.id, title = session.title), vm.state.value.route)
        assertEquals("保留我", vm.state.value.draft)
        assertEquals(null, vm.state.value.route.tab)
        vm.handleSystemBack()
        assertEquals(AppRoute.Sessions, vm.state.value.route)
        assertTrue(vm.state.value.canNavigateBack)
        vm.handleSystemBack()
        assertEquals(AppRoute.NewChat, vm.state.value.route)
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertTrue(vm.state.value.currentSessionId != session.id)
        assertEquals("", vm.state.value.draft)
        vm.startNewPhoneChat()
        advanceUntilIdle()
        val newId = requireNotNull(vm.state.value.currentSessionId)
        assertEquals(AppRoute.Chat(newId, title = "新对话"), vm.state.value.route)
        assertEquals("", vm.state.value.draft)
        vm.openChat(session.id)
        advanceUntilIdle()
        assertEquals("保留我", vm.state.value.draft)
    }

    @Test fun assistantAndHistoryKeepSeparateMessagesDraftsAndReturnDestinationsAfterRestart() = runTest(dispatcher) {
        val settings = MapSettings()
        fun createContainer() = AppContainer(
            preferences = AppPreferences(settings).apply { authUserId = 42 }.withTestLogin(),
            tokenStore = InMemoryTokenStore(),
            sessionStore = SettingsSessionStore(settings, dispatcher),
            localWorkspace = InMemoryLocalWorkspaceRepository(),
        )
        val container = createContainer()
        val store = container.sessionStore
        val history = store.createSession(title = "助理", workspaceProjectId = "history-project")
        store.upsertMessage(LocalMessage("h", history.id, ChatRole.User, "历史消息", MessageStatus.Complete, 1))
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Assistant)
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        val assistant = store.sessions.value.single { it.assistantOwnerId == 42L }
        store.upsertMessage(LocalMessage("a", assistant.id, ChatRole.User, "长期消息", MessageStatus.Complete, 2))
        vm.onDraftChange("助理草稿")
        vm.openSessionHistory()
        advanceUntilIdle()
        val item = vm.sessionListItems().single()
        assertEquals(history.id, item.id)
        vm.openSessionItem(item)
        advanceUntilIdle()
        assertEquals("历史消息", vm.state.value.messages.single().content)
        assertEquals("history-project", vm.state.value.workspaceProjectId)
        assertEquals(null, vm.state.value.route.tab)
        assertEquals("", vm.state.value.draft)
        vm.onDraftChange("历史草稿")
        vm.handleSystemBack()
        assertEquals(AppRoute.Sessions, vm.state.value.route)
        assertFalse(vm.state.value.canNavigateBack)
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertEquals(MainTab.Assistant, vm.state.value.route.tab)
        assertEquals("长期消息", vm.state.value.messages.single().content)
        assertEquals("助理草稿", vm.state.value.draft)
        assertEquals(assistant.workspaceProjectId, vm.state.value.workspaceProjectId)
        vm.startNewPhoneChat()
        advanceUntilIdle()
        assertEquals(null, vm.state.value.route.tab)
        assertTrue(vm.state.value.messages.isEmpty())
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(assistant.id, vm.state.value.currentSessionId)
        assertEquals(listOf(history.id), vm.sessionListItems().map { it.id })
        vm.openSessionItem(item)
        advanceUntilIdle()
        assertEquals("历史草稿", vm.state.value.draft)
        assertEquals(history.id, container.preferences.lastSessionId)

        val reopened = createViewModel(createContainer())
        advanceUntilIdle()
        reopened.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertEquals(assistant.id, reopened.state.value.currentSessionId)
        assertEquals("长期消息", reopened.state.value.messages.single().content)
        assertEquals("助理草稿", reopened.state.value.draft)
        assertEquals(listOf(history.id), reopened.sessionListItems().map { it.id })
    }

    @Test fun separatePhoneDraftSurvivesReturningToAssistantAndRestarting() = runTest(dispatcher) {
        val settings = MapSettings()
        fun reopen() = createViewModel(AppContainer(
            preferences = AppPreferences(settings).withTestLogin().apply { authUserId = 7 },
            tokenStore = InMemoryTokenStore(),
            sessionStore = SettingsSessionStore(settings, dispatcher),
        ))
        val vm = reopen()
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        vm.onDraftChange("助理草稿")
        vm.startNewPhoneChat()
        advanceUntilIdle()
        val newId = requireNotNull(vm.state.value.currentSessionId)
        vm.onDraftChange("另一个话题")
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals("助理草稿", vm.state.value.draft)

        val restarted = reopen()
        advanceUntilIdle()
        val item = restarted.sessionListItems().single()
        assertEquals(newId, item.id)
        restarted.openSessionItem(item)
        advanceUntilIdle()
        assertEquals("另一个话题", restarted.state.value.draft)
        restarted.handleSystemBack()
        restarted.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertEquals("助理草稿", restarted.state.value.draft)
    }

    @Test fun changingTabsDuringFirstAssistantOpenNeverRedirectsOrExposesAnotherAccount() = runTest(dispatcher) {
        val container = navigationContainer()
        val vm = createViewModel(container)
        advanceUntilIdle()
        container.preferences.authUserId = 123
        vm.selectMainTab(MainTab.Assistant)
        vm.selectMainTab(MainTab.Programming)
        advanceUntilIdle()
        assertEquals(AppRoute.Programming, vm.state.value.route)
        val first = container.sessionStore.sessions.value.single()
        container.sessionStore.upsertMessage(LocalMessage("a", first.id, ChatRole.User, "另一个账号", MessageStatus.Complete, 2))
        container.preferences.authUserId = 456
        vm.openChat(first.id)
        assertEquals(AppRoute.Programming, vm.state.value.route)
        vm.openSharedText("不应送入其他账号", first.id)
        advanceUntilIdle()
        assertTrue(vm.state.value.sharedContentError != null)
        assertFalse(container.sessionStore.hasDraft(first.id))
        vm.dismissSharedText()
        vm.refreshTaskCenter()
        advanceUntilIdle()
        assertTrue(vm.taskResults.value.none { it.sessionId == first.id })
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertTrue(vm.state.value.currentSessionId != first.id)
        assertTrue(vm.sessionListItems().isEmpty())
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(setOf(123L, 456L), container.sessionStore.sessions.value.map { it.assistantOwnerId }.toSet())
    }

    @Test
    fun openChatClearsPendingImagesWhenSwitchingSessions() =
        runTest(dispatcher) {
            val container =
                AppContainer(
                    preferences = AppPreferences(MapSettings()).withTestLogin(),
                    tokenStore = InMemoryTokenStore(),
                    sessionStore = SettingsSessionStore(MapSettings(), dispatcher),
                )
            val vm = createViewModel(container)
            advanceUntilIdle()
            assertTrue(vm.state.value.bootstrapped)

            val s1 = container.sessionStore.createSession(title = "one")
            val s2 = container.sessionStore.createSession(title = "two")
            vm.openChat(s1.id)
            advanceUntilIdle()
            assertEquals(s1.id, vm.state.value.currentSessionId)

            val img =
                MessageImage(
                    id = "p1",
                    mimeType = "image/png",
                    fileName = "x.png",
                    base64Data = "abc",
                )
            vm.addPendingImages(listOf(img))
            assertEquals(1, vm.state.value.pendingImages.size)

            vm.openChat(s2.id)
            advanceUntilIdle()
            assertEquals(s2.id, vm.state.value.currentSessionId)
            assertTrue(
                vm.state.value.pendingImages.isEmpty(),
                "pending images must not leak into another session",
            )
        }

    @Test
    fun openChatNullClearsPendingImages() =
        runTest(dispatcher) {
            val container =
                AppContainer(
                    preferences = AppPreferences(MapSettings()).withTestLogin(),
                    tokenStore = InMemoryTokenStore(),
                    sessionStore = SettingsSessionStore(MapSettings(), dispatcher),
                )
            val vm = createViewModel(container)
            advanceUntilIdle()
            assertTrue(vm.state.value.bootstrapped)

            val s1 = container.sessionStore.createSession()
            vm.openChat(s1.id)
            advanceUntilIdle()
            assertEquals(s1.id, vm.state.value.currentSessionId)
            vm.addPendingImages(
                listOf(
                    MessageImage(id = "p2", mimeType = "image/jpeg", base64Data = "xyz"),
                ),
            )
            assertEquals(1, vm.state.value.pendingImages.size)

            vm.openChat(null)
            advanceUntilIdle()
            assertEquals(null, vm.state.value.currentSessionId)
            assertTrue(vm.state.value.pendingImages.isEmpty())
        }

    @Test
    fun projectBindingFollowsEachConversationAndSurvivesStoreRecreation() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val preferences = AppPreferences(settings)
            val workspace = InMemoryLocalWorkspaceRepository()
            val projectA = workspace.createProject("A", WorkspaceTemplate.Html)
            val projectB = workspace.createProject("B", WorkspaceTemplate.H5)
            preferences.setWorkspaceProjectId(projectA.id)
            val store = SettingsSessionStore(settings, dispatcher)
            val sessionA = store.createSession(title = "Conversation A", workspaceProjectId = projectA.id)
            val sessionB = store.createSession(title = "Conversation B", workspaceProjectId = projectB.id)
            val container = AppContainer(
                preferences = preferences.withTestLogin(),
                tokenStore = InMemoryTokenStore(),
                sessionStore = store,
                localWorkspace = workspace,
            )
            val vm = createViewModel(container)
            advanceUntilIdle()

            vm.openChat(sessionA.id)
            advanceUntilIdle()
            assertEquals(projectA.id, vm.state.value.workspaceProjectId)

            vm.selectWorkspaceProject(projectB.id)
            advanceUntilIdle()
            assertEquals(projectB.id, store.getSession(sessionA.id)?.workspaceProjectId)

            vm.openChat(sessionB.id)
            advanceUntilIdle()
            assertEquals(projectB.id, vm.state.value.workspaceProjectId)
            vm.selectWorkspaceProject(projectA.id)
            advanceUntilIdle()
            assertEquals(projectA.id, store.getSession(sessionB.id)?.workspaceProjectId)

            vm.openChat(sessionA.id)
            advanceUntilIdle()
            assertEquals(projectB.id, vm.state.value.workspaceProjectId)
            val reopenedStore = SettingsSessionStore(settings, dispatcher)
            assertEquals(projectB.id, reopenedStore.getSession(sessionA.id)?.workspaceProjectId)
            assertEquals(projectA.id, reopenedStore.getSession(sessionB.id)?.workspaceProjectId)

            vm.deleteWorkspaceProject(projectB.id)
            advanceUntilIdle()
            assertEquals(null, store.getSession(sessionA.id)?.workspaceProjectId)
            assertEquals(true, store.getSession(sessionA.id)?.workspaceBindingInitialized)
            vm.openChat(sessionA.id)
            advanceUntilIdle()
            assertEquals(null, vm.state.value.workspaceProjectId)
        }

    @Test
    fun changingTheDefaultProjectDoesNotBindAnExplicitlyUnboundConversation() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val preferences = AppPreferences(settings)
            val workspace = InMemoryLocalWorkspaceRepository()
            val defaultProject = workspace.createProject("default", WorkspaceTemplate.Html)
            val replacementDefault = workspace.createProject("replacement", WorkspaceTemplate.H5)
            preferences.setWorkspaceProjectId(defaultProject.id)
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(title = "Unbound conversation", workspaceProjectId = null)
            val vm = createViewModel(
                AppContainer(
                    preferences = preferences.withTestLogin(),
                    tokenStore = InMemoryTokenStore(),
                    sessionStore = store,
                    localWorkspace = workspace,
                ),
            )
            advanceUntilIdle()

            vm.openChat(session.id)
            advanceUntilIdle()
            assertEquals(null, vm.state.value.workspaceProjectId)

            preferences.setWorkspaceProjectId(replacementDefault.id)
            advanceUntilIdle()

            assertEquals(null, vm.state.value.workspaceProjectId)
            assertEquals(null, store.getSession(session.id)?.workspaceProjectId)
            assertTrue(vm.listComposerFiles(replacementDefault.id).isEmpty())
        }

    @Test
    fun workspaceReadinessWaitsForAnInFlightProjectScan() =
        runTest(dispatcher) {
            val scanStarted = CompletableDeferred<Unit>()
            val finishScan = CompletableDeferred<Unit>()
            val workspace = InMemoryLocalWorkspaceRepository()
            val delayedWorkspace = object : LocalWorkspaceRepository by workspace {
                override suspend fun refresh() {
                    scanStarted.complete(Unit)
                    finishScan.await()
                    workspace.refresh()
                }
            }
            val vm = createViewModel(
                AppContainer(
                    preferences = AppPreferences(MapSettings()).withTestLogin(),
                    tokenStore = InMemoryTokenStore(),
                    sessionStore = SettingsSessionStore(MapSettings(), dispatcher),
                    localWorkspace = delayedWorkspace,
                ),
            )
            runCurrent()
            scanStarted.await()

            val readiness = async { vm.ensureWorkspaceLoaded() }
            runCurrent()
            assertFalse(readiness.isCompleted)

            finishScan.complete(Unit)
            advanceUntilIdle()

            assertTrue(readiness.await())
            assertTrue(vm.state.value.workspaceLoaded)
        }

    @Test
    fun clearLocalSessionsDeletesStoredSessionsAndCurrentState() =
        runTest(dispatcher) {
            val container =
                AppContainer(
                    preferences = AppPreferences(MapSettings()).withTestLogin(),
                    tokenStore = InMemoryTokenStore(),
                    sessionStore = SettingsSessionStore(MapSettings(), dispatcher),
                )
            val vm = createViewModel(container)
            advanceUntilIdle()

            val session = container.sessionStore.createSession(title = "to clear")
            vm.openChat(session.id)
            advanceUntilIdle()
            vm.onDraftChange("本地草稿")
            vm.clearLocalSessions()
            advanceUntilIdle()

            assertTrue(container.sessionStore.sessions.value.isEmpty())
            assertEquals(null, vm.state.value.currentSessionId)
            assertEquals("", vm.state.value.draft)
        }

    @Test
    fun renameAndDeleteSessionPersistThroughViewModel() =
        runTest(dispatcher) {
            val container =
                AppContainer(
                    preferences = AppPreferences(MapSettings()).withTestLogin(),
                    tokenStore = InMemoryTokenStore(),
                    sessionStore = SettingsSessionStore(MapSettings(), dispatcher),
                )
            val vm = createViewModel(container)
            advanceUntilIdle()

            val session = container.sessionStore.createSession(title = "旧标题")
            vm.openChat(session.id)
            advanceUntilIdle()
            vm.renameSession(session.id, " 新标题 ")
            advanceUntilIdle()
            assertEquals("新标题", container.sessionStore.getSession(session.id)?.title)

            vm.deleteSession(session.id)
            advanceUntilIdle()
            assertEquals(null, container.sessionStore.getSession(session.id))
            assertEquals(null, vm.state.value.currentSessionId)
        }

    @Test
    fun bootstrapWithPersistedTokenPreservesLoggedInWorkspace() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val preferences = AppPreferences(settings)
            val tokenStore = org.agent567.android.core.auth.SettingsTokenStore(settings)
            tokenStore.save("test_token_persisted", "test_token_persisted")
            preferences.authUsername = "persisted_user"
            preferences.authQuota = 6250000L

            val container =
                AppContainer(
                    preferences = preferences,
                    tokenStore = tokenStore,
                    sessionStore = SettingsSessionStore(settings, dispatcher),
                )
            val vm = createViewModel(container)
            advanceUntilIdle()

            assertTrue(vm.state.value.bootstrapped)
            assertTrue(vm.state.value.mainAccessGranted)
            assertTrue(vm.state.value.route == AppRoute.NewChat)
            assertEquals("persisted_user", vm.state.value.user?.nickname)
            assertEquals(6250000L, vm.state.value.user?.quota)
        }

    @Test fun coldStartGoesStraightToSelectedAssistantAndKeepsAccountsSeparate() = runTest(dispatcher) {
        val settings = MapSettings()
        val prefs = AppPreferences(settings).apply {
            welcomed = true
            authUserId = 42
            setStartupPage(StartupPage.Assistant)
        }
        val store = SettingsSessionStore(settings, dispatcher)
        val selected = store.createSession(title = "写作", assistantOwnerId = 42)
        store.createSession(title = "出行", assistantOwnerId = 42, createAdditionalAssistant = true)
        store.selectAssistant(42, selected.id)
        store.upsertMessage(LocalMessage("a", selected.id, ChatRole.User, "待续", MessageStatus.Complete, 1))
        prefs.lastSessionId = store.createSession(title = "普通对话").id
        fun restart() = createViewModel(AppContainer(
            preferences = AppPreferences(settings).withTestLogin(),
            tokenStore = InMemoryTokenStore(),
            sessionStore = SettingsSessionStore(settings, dispatcher),
        ))
        val vm = restart()
        advanceUntilIdle()
        assertEquals(AppRoute.Chat(selected.id, title = "写作", isAssistant = true), vm.state.value.route)
        assertEquals("待续", vm.state.value.messages.single().content)
        assertTrue(vm.state.value.backStack.isEmpty())
        prefs.authUserId = 99
        val other = restart()
        advanceUntilIdle()
        assertEquals(MainTab.Assistant, other.state.value.route.tab)
        assertTrue(other.state.value.messages.isEmpty())
        val again = restart()
        advanceUntilIdle()
        assertEquals(other.state.value.currentSessionId, again.state.value.currentSessionId)
        assertEquals(1, SettingsSessionStore(settings, dispatcher).sessions.value.count { it.assistantOwnerId == 99L })
    }

    @Test fun entryDraftSurvivesTabsAndRestartWithoutAnEmptyConversationOrImplicitBinding() = runTest(dispatcher) {
        val container = navigationContainer()
        val project = container.localWorkspace.createProject("旅行", WorkspaceTemplate.Html)
        container.preferences.authUserId = 11
        val vm = createViewModel(container)
        advanceUntilIdle()
        assertEquals(AppRoute.NewChat, vm.state.value.route)
        assertFalse(vm.state.value.canNavigateBack)
        assertEquals(null, vm.state.value.workspaceProjectId)
        vm.onDraftChange("做一张地图")
        vm.selectMainTab(MainTab.Sessions)
        assertEquals(AppRoute.Sessions, vm.state.value.route)
        vm.selectMainTab(MainTab.Programming)
        assertEquals(project.id, vm.state.value.workspaceProjectId)
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertEquals("", vm.state.value.draft)
        vm.onDraftChange("只给助理")
        vm.openNewPhoneDraft()
        advanceUntilIdle()
        assertEquals("做一张地图", vm.state.value.draft)
        assertEquals(null, vm.state.value.workspaceProjectId)
        assertTrue(vm.sessionListItems().isEmpty())
        val restart = createViewModel(container)
        advanceUntilIdle()
        assertEquals("做一张地图", restart.state.value.draft)
        container.preferences.authUserId = 12
        val other = createViewModel(container)
        advanceUntilIdle()
        assertEquals("", other.state.value.draft)
        assertEquals(1, container.sessionStore.sessions.value.size)
    }

    @Test fun entryDraftRemembersOnlyItsExplicitProjectAndNeverCrossesAccounts() = runTest(dispatcher) {
        val container = navigationContainer()
        container.preferences.authUserId = 44
        val project = container.localWorkspace.createProject("地图", WorkspaceTemplate.Html)
        val other = container.localWorkspace.createProject("照片", WorkspaceTemplate.Blank)
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.onDraftChange("选择地图项目")
        vm.selectWorkspaceProject(project.id)
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Programming)
        vm.openProjectWorkspace(other.id)
        advanceUntilIdle()
        vm.handleSystemBack()
        vm.openSessionHistory()
        vm.startFromSessionList()
        advanceUntilIdle()
        assertEquals(AppRoute.NewChat, vm.state.value.route)
        assertEquals(project.id, vm.state.value.workspaceProjectId)
        val restarted = createViewModel(container)
        advanceUntilIdle()
        assertEquals(project.id, restarted.state.value.workspaceProjectId)
        restarted.selectWorkspaceProject(null)
        advanceUntilIdle()
        restarted.openSettings()
        restarted.refreshWorkspace()
        advanceUntilIdle()
        restarted.handleSystemBack()
        assertEquals(null, restarted.state.value.workspaceProjectId)
        container.preferences.authUserId = 45
        restarted.openNewPhoneDraft()
        advanceUntilIdle()
        assertEquals("", restarted.state.value.draft)
        assertEquals(null, restarted.state.value.workspaceProjectId)
        restarted.onDraftChange("另一个用户")
        advanceUntilIdle()
        container.preferences.authUserId = 44
        restarted.openNewPhoneDraft()
        advanceUntilIdle()
        assertEquals("选择地图项目", restarted.state.value.draft)
        assertEquals(null, restarted.state.value.workspaceProjectId)
        restarted.openSessionHistory()
        restarted.setSessionFilter(1)
        restarted.startFromSessionList()
        assertTrue(restarted.state.value.route is AppRoute.NewConversation)
        assertEquals(0, restarted.state.value.newConversationChannelIndex)
        assertTrue(container.sessionStore.sessions.value.isEmpty())
    }

    @Test fun assistantDoesNotReplaceTheLastOrdinaryChatAndDevicesCanBeTheStartPage() = runTest(dispatcher) {
        val container = navigationContainer()
        val ordinary = container.sessionStore.createSession(title = "想法")
        container.sessionStore.upsertMessage(LocalMessage("question", ordinary.id, ChatRole.User, "你好", MessageStatus.Complete, 1))
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.openChat(ordinary.id)
        vm.selectMainTab(MainTab.Assistant)
        advanceUntilIdle()
        assertEquals(ordinary.id, container.preferences.lastSessionId)
        container.preferences.setStartupPage(StartupPage.LastSession)
        val restart = createViewModel(container)
        advanceUntilIdle()
        assertEquals(ordinary.id, restart.state.value.currentSessionId)
        assertEquals(MainTab.Sessions, restart.state.value.route.tab)
        container.preferences.lastSessionId = vm.state.value.currentSessionId
        val legacy = createViewModel(container)
        advanceUntilIdle()
        assertEquals(AppRoute.NewChat, legacy.state.value.route)
        container.preferences.setStartupPage(StartupPage.Devices)
        val devices = createViewModel(container)
        advanceUntilIdle()
        assertEquals(AppRoute.RemoteDevices, devices.state.value.route)
        assertFalse(devices.state.value.canNavigateBack)
        devices.openDeviceDetail("computer")
        devices.handleSystemBack()
        assertEquals(MainTab.Devices, devices.state.value.route.tab)
    }

    @Test fun startupRequiresLoginEvenForPreviousGuestsAndAppliesChangesOnlyAfterRestart() = runTest(dispatcher) {
        val container = navigationContainer()
        val prefs = container.preferences
        prefs.authToken = null
        prefs.welcomed = true
        prefs.authUsername = "cached-name"
        prefs.setStartupPage(StartupPage.Assistant)
        val first = createViewModel(container)
        advanceUntilIdle()
        assertEquals(AppRoute.Login, first.state.value.route)
        assertFalse(first.state.value.mainAccessGranted)
        assertEquals(null, first.state.value.user)
        first.selectMainTab(MainTab.Assistant)
        first.openRemoteDevices()
        first.newChat()
        first.createWorkspaceProject("blocked", WorkspaceTemplate.Blank)
        assertFalse(first.ensureWorkspaceLoaded())
        assertTrue(container.localWorkspace.projects.value.isEmpty())
        first.openSharedText("test")
        first.handleSystemBack()
        advanceUntilIdle()
        assertEquals(AppRoute.Login, first.state.value.route)
        assertEquals(null, first.state.value.sharedContentToPlace)
        assertTrue(container.sessionStore.sessions.value.isEmpty())
        prefs.withTestLogin()
        prefs.setStartupPage(StartupPage.Sessions)
        val sessions = createViewModel(container)
        advanceUntilIdle()
        sessions.setStartupPage(StartupPage.Programming)
        advanceUntilIdle()
        assertEquals(StartupPage.Programming, sessions.state.value.startupPage)
        assertEquals(AppRoute.Sessions, sessions.state.value.route)
        val programming = createViewModel(container)
        advanceUntilIdle()
        assertEquals(AppRoute.Programming, programming.state.value.route)
        assertTrue(container.sessionStore.sessions.value.isEmpty())
    }

    @Test fun startupSkipsMissingOfflineAndOtherOwnersConversations() = runTest(dispatcher) {
        val container = navigationContainer()
        val prefs = container.preferences
        prefs.setStartupPage(StartupPage.LastSession)
        val other = container.sessionStore.createSession(assistantOwnerId = 99)
        val desktop = container.sessionStore.createSession(
            origin = org.agent567.android.domain.session.ConversationOrigin.Desktop,
            remoteDeviceId = "offline-device",
            remoteSessionId = "desktop-session",
        )
        for (id in listOf(other.id, desktop.id, "missing")) {
            prefs.lastSessionId = id
            val vm = createViewModel(container)
            advanceUntilIdle()
            assertEquals(AppRoute.NewChat, vm.state.value.route)
            assertEquals(null, vm.state.value.currentSessionId)
        }
    }

    @Test
    fun bootstrapRestoresLastSessionRouteOnlyWhenPreferenceIsEnabled() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val preferences = AppPreferences(settings)
            preferences.setStartupPage(StartupPage.LastSession)
            val tokenStore = SettingsTokenStore(settings)
            tokenStore.save("restore_test_token", "restore_test_token")
            val sessionStore = SettingsSessionStore(settings, dispatcher)
            val session = sessionStore.createSession(title = "Resume me")
            preferences.lastSessionId = session.id

            val vm = createViewModel(
                AppContainer(
                    preferences = preferences,
                    tokenStore = tokenStore,
                    sessionStore = sessionStore,
                ),
            )
            advanceUntilIdle()

            assertEquals(AppRoute.Chat(session.id, ChatSurface.Cloud, "Resume me", isEntry = true), vm.state.value.route)
            assertEquals(session.id, vm.state.value.currentSessionId)
        }
    @Test
    fun restoresDraftAndAttachmentsAfterRecreationWithoutLeakingBetweenSessions() = runTest(dispatcher) {
        val settings = MapSettings()
        val preferences = AppPreferences(settings)
        val files = object : org.agent567.android.domain.session.MessageImageFileStore {
            val data = mutableMapOf<String, ByteArray>()
            override fun writeBytes(key: String, bytes: ByteArray): Boolean { data[key] = bytes.copyOf(); return true }
            override fun writeBase64(key: String, base64Data: String): Boolean = false
            override fun readBytes(key: String): ByteArray? = data[key]?.copyOf()
            override fun delete(key: String) { data.remove(key) }
        }
        val store = SettingsSessionStore(settings, dispatcher, files)
        val a = store.createSession(title = "A")
        val b = store.createSession(title = "B")
        val vm = createViewModel(AppContainer(preferences = preferences.withTestLogin(), tokenStore = InMemoryTokenStore(), sessionStore = store))
        advanceUntilIdle()
        preferences.authUserId = 7
        vm.openChat(a.id)
        vm.onDraftChange("survive process restart")
        vm.addPendingImages(listOf(MessageImage("img", "image/png", pendingBytes = byteArrayOf(1, 2, 3))))
        vm.addPendingDocument(org.agent567.android.domain.session.PendingFileAttachment("file", "notes.txt", "text/plain", byteArrayOf(4, 5)))
        advanceUntilIdle()
        vm.openChat(b.id)
        advanceUntilIdle()
        assertEquals("", vm.state.value.draft)
        assertTrue(vm.state.value.pendingImages.isEmpty())
        vm.onDraftChange("B draft")
        advanceUntilIdle()
        val reopened = createViewModel(AppContainer(preferences = preferences.withTestLogin(), tokenStore = InMemoryTokenStore(), sessionStore = SettingsSessionStore(settings, dispatcher, files)))
        advanceUntilIdle()
        preferences.authUserId = 7
        reopened.openChat(a.id)
        advanceUntilIdle()
        assertEquals("survive process restart", reopened.state.value.draft)
        assertTrue(reopened.state.value.pendingImages.single().pendingBytes!!.contentEquals(byteArrayOf(1, 2, 3)))
        assertTrue(reopened.state.value.pendingFiles.single().bytes.contentEquals(byteArrayOf(4, 5)))
        reopened.openChat(b.id)
        reopened.onDraftChange("new typing wins over late restore")
        advanceUntilIdle()
        assertEquals("new typing wins over late restore", reopened.state.value.draft)
    }
    @Test
    fun switchingSessionNeverDisplaysThePreviousSessionsReply() = runTest(dispatcher) {
        val store = SettingsSessionStore(MapSettings(), dispatcher)
        val a = store.createSession(title = "A")
        val b = store.createSession(title = "B")
        store.upsertMessage(org.agent567.android.domain.session.LocalMessage("reply-a", a.id, org.agent567.android.core.model.ChatRole.Assistant, "Reply A", org.agent567.android.domain.session.MessageStatus.Complete, 1))
        val vm = createViewModel(AppContainer(preferences = AppPreferences(MapSettings()).withTestLogin(), tokenStore = InMemoryTokenStore(), sessionStore = store))
        advanceUntilIdle()
        vm.openChat(a.id)
        advanceUntilIdle()
        assertEquals("Reply A", vm.state.value.messages.single().content)
        vm.openChat(b.id)
        assertTrue(vm.state.value.messages.none { it.sessionId != b.id })
        advanceUntilIdle()
        assertTrue(vm.state.value.messages.isEmpty())
    }

}
