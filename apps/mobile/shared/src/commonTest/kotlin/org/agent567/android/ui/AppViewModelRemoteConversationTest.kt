package org.agent567.android.ui

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.agent567.android.app.AppContainer
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.auth.SettingsSecretStore
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.LlmModel
import org.agent567.android.core.model.ChatQuestion
import org.agent567.android.core.model.ChatQuestionOption
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.domain.conversation.RemoteConversationGateway
import org.agent567.android.domain.conversation.RemoteConversationException
import org.agent567.android.domain.conversation.RemoteDesktopDraftAppendResult
import org.agent567.android.domain.conversation.RemoteDraftTargetType
import org.agent567.android.domain.conversation.RemoteToolboxAbility
import org.agent567.android.domain.conversation.RemoteDesktopHistoryMessage
import org.agent567.android.domain.conversation.RemoteDesktopSessionCatalog
import org.agent567.android.domain.conversation.RemoteDesktopSessionSummary
import org.agent567.android.domain.conversation.RemoteSessionModelCatalog
import org.agent567.android.domain.conversation.DesktopQuestionUpdate
import org.agent567.android.domain.device.ConnectChannel
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.remote.PairingRoute
import org.agent567.android.domain.remote.buildMobileBootstrapTarget
import org.agent567.android.domain.remote.buildMobileResumeTarget
import org.agent567.android.domain.remote.PairedDesktopCredentials
import org.agent567.android.domain.remote.parsePairingInvite
import org.agent567.android.domain.session.ConversationOrigin
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.PendingQuestion
import org.agent567.android.domain.session.PendingRemoteTurn
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.AppRoute
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.navigation.MainTab
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class AppViewModelRemoteConversationTest : AppViewModelTestFixture() {
    @Test
    fun desktopConversationStreamsWithoutCloudModelOrPhysicalDevice() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val container = container(gateway)
            val viewModel = createViewModel(container)
            advanceUntilIdle()

            assertTrue(viewModel.state.value.models.isEmpty())
            assertEquals(null, viewModel.state.value.activeImageModel)
            assertEquals("desktop-1", viewModel.state.value.devices.single().id)

            viewModel.startDesktopConversation("desktop-1")
            advanceUntilIdle()
            val sessionId = assertNotNull(viewModel.state.value.currentSessionId)
            val session = assertNotNull(container.sessionStore.getSession(sessionId))
            assertEquals(ConversationOrigin.Desktop, session.origin)
            assertEquals("desktop-1", session.remoteDeviceId)

            viewModel.onDraftChange("列出当前项目状态")
            viewModel.sendMessage()
            advanceUntilIdle()

            assertEquals(1, gateway.streamCalls.size)
            assertEquals("desktop-1", gateway.streamCalls.single().deviceId)
            assertEquals("列出当前项目状态", gateway.streamCalls.single().messages.single().textContent)
            val messages = container.sessionStore.getMessages(sessionId)
            assertEquals(ChatRole.Assistant, messages.last().role)
            assertEquals("桌面端回复", messages.last().content)
            assertEquals(MessageStatus.Complete, messages.last().status)
            assertEquals(null, viewModel.state.value.chatError)
        }

    @Test
    fun desktopQuestionIsVisibleAndRespondedWithoutLosingSession() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                streamEvents =
                    listOf(
                        ChatStreamEvent.UserInputRequired(
                            requestId = "question-1",
                            questions =
                                listOf(
                                    ChatQuestion(
                                        question = "选择执行方式",
                                        options = listOf(ChatQuestionOption("继续")),
                                    ),
                                ),
                        ),
                    )
                streamCompletion = CompletableDeferred()
            }
            val container = container(gateway)
            val viewModel = createViewModel(container)
            viewModel.taskNotifications.foreground = false
            val notices = mutableListOf<org.agent567.android.domain.notifications.TaskNotice>()
            backgroundScope.launch(kotlinx.coroutines.test.UnconfinedTestDispatcher(testScheduler)) { viewModel.taskNotifications.notices.collect { notices.add(it) } }
            advanceUntilIdle()

            viewModel.startDesktopConversation("desktop-1")
            advanceUntilIdle()
            viewModel.onDraftChange("执行任务")
            viewModel.sendMessage()
            advanceUntilIdle()

            assertEquals(1, notices.size)
            assertEquals(viewModel.state.value.currentSessionId, notices.single().sessionId)
            assertEquals(org.agent567.android.domain.notifications.TaskNoticeKind.NeedsInput, notices.single().kind)
            val pending = assertNotNull(viewModel.state.value.pendingQuestion)
            assertEquals("question-1", pending.requestId)
            viewModel.toggleQuestionOption("选择执行方式", "继续")
            viewModel.submitQuestion()
            advanceUntilIdle()

            assertEquals(
                listOf("选择执行方式" to listOf("继续")),
                gateway.respondCalls.single().answers,
            )
            assertEquals("remote-${viewModel.state.value.currentSessionId}", gateway.respondCalls.single().remoteSessionId)
            assertEquals(null, viewModel.state.value.pendingQuestion)
            assertTrue(viewModel.state.value.route is AppRoute.Chat)
            assertEquals(viewModel.state.value.currentSessionId, (viewModel.state.value.route as AppRoute.Chat).sessionId)
        }

    @Test
    fun desktopOtherAnswersSupportFreeTextAndCombineOnlyForMultipleChoice() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val container = container(gateway)
        val session = container.sessionStore.createSession(origin = ConversationOrigin.Desktop,
            remoteDeviceId = "desktop-1", remoteSessionId = "existing")
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop, deviceId = "desktop-1")
        advanceUntilIdle()
        val input = ChatStreamEvent.UserInputRequired("decide", listOf(
            ChatQuestion("平台", options = listOf(ChatQuestionOption("安卓"))),
            ChatQuestion("格式", options = listOf(ChatQuestionOption("图片")), multiSelect = true),
            ChatQuestion("备注"),
        ))
        gateway.questions.getValue(session.id).emit(DesktopQuestionUpdate(input))
        advanceUntilIdle()
        vm.toggleQuestionOption("平台", "安卓")
        vm.setCustomQuestionAnswer("平台", "平板")
        vm.toggleQuestionOption("格式", "图片")
        vm.setCustomQuestionAnswer("格式", "视频")
        vm.setCustomQuestionAnswer("备注", "  预览  ")
        vm.submitQuestion()
        advanceUntilIdle()
        assertEquals(listOf("平台" to listOf("平板"), "格式" to listOf("图片", "视频"), "备注" to listOf("预览")),
            gateway.respondCalls.single().answers)
    }

    @Test
    fun desktopOriginatedApprovalSurvivesHistoryThenResolvesOnlyOnce() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val container = container(gateway)
        val session = container.sessionStore.createSession(origin = ConversationOrigin.Desktop,
            remoteDeviceId = "desktop-1", remoteSessionId = "existing")
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop, deviceId = "desktop-1")
        advanceUntilIdle()
        val source = gateway.questions.getValue(session.id)
        val input = ChatStreamEvent.UserInputRequired("permission", listOf(ChatQuestion("读取项目？",
            options = listOf(ChatQuestionOption("deny"), ChatQuestionOption("allow_once")))), isSandboxApproval = true)
        source.emit(DesktopQuestionUpdate(input))
        advanceUntilIdle()
        assertTrue(assertNotNull(vm.state.value.pendingQuestion).isSandboxApproval)
        vm.setCustomQuestionAnswer("读取项目？", "allow_once")
        vm.toggleQuestionOption("读取项目？", "allow_always")
        vm.submitQuestion()
        advanceUntilIdle()
        assertTrue(gateway.respondCalls.isEmpty())
        vm.toggleQuestionOption("读取项目？", "allow_once")
        source.emit(DesktopQuestionUpdate(input))
        source.emit(DesktopQuestionUpdate(resolvedRequestId = "older"))
        advanceUntilIdle()
        vm.submitQuestion()
        advanceUntilIdle()
        assertEquals("existing", gateway.respondCalls.single().remoteSessionId)
        assertEquals(listOf("读取项目？" to listOf("allow_once")), gateway.respondCalls.single().answers)
        source.emit(DesktopQuestionUpdate(input))
        advanceUntilIdle()
        assertNull(vm.state.value.pendingQuestion)
        source.emit(DesktopQuestionUpdate(input.copy(requestId = "next")))
        advanceUntilIdle()
        assertEquals("next", vm.state.value.pendingQuestion?.requestId)
        source.emit(DesktopQuestionUpdate(resolvedRequestId = "next"))
        advanceUntilIdle()
        assertNull(vm.state.value.pendingQuestion)
        assertTrue(gateway.streamCalls.isEmpty())
    }

    @Test
    fun emptyHistoryCannotResolveALiveApprovalOrSuppressItsReplay() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val app = container(gateway)
        val session = app.sessionStore.createSession(origin = ConversationOrigin.Desktop,
            remoteDeviceId = "desktop-1", remoteSessionId = "remote")
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop)
        advanceUntilIdle()
        val source = gateway.questions.getValue(session.id)
        val approval = ChatStreamEvent.UserInputRequired("approve", listOf(ChatQuestion("读取文件？",
            options = listOf(ChatQuestionOption("deny"), ChatQuestionOption("allow_once")))), isSandboxApproval = true)
        source.emit(DesktopQuestionUpdate(approval))
        runCurrent()
        vm.toggleQuestionOption("读取文件？", "deny")
        source.emit(DesktopQuestionUpdate())
        source.emit(DesktopQuestionUpdate(approval))
        runCurrent()
        assertEquals(listOf("deny"), vm.state.value.pendingQuestion?.selections?.get("读取文件？"))
        vm.submitQuestion()
        advanceUntilIdle()
        assertEquals("approve", gateway.respondCalls.single().requestId)
        assertNull(vm.state.value.pendingQuestion)
    }

    @Test
    fun delayedStreamCheckpointCannotReplaceNextQuestionOrCustomAnswer() = runTest(dispatcher) {
        val input = ChatStreamEvent.UserInputRequired("first", listOf(ChatQuestion("选择", options = listOf(ChatQuestionOption("是")))))
        val gateway = FakeRemoteConversationGateway().apply {
            streamEvents = listOf(ChatStreamEvent.Snapshot("处理中", emptyList(), input, "running", null))
            streamCompletion = CompletableDeferred()
        }
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val store = SettingsSessionStore(MapSettings(), dispatcher)
        val delayed = object : SessionStore by store {
            override suspend fun checkpointStreamingMessage(message: LocalMessage) {
                if (message.pendingQuestion != null) {
                    entered.complete(Unit)
                    release.await()
                }
                store.checkpointStreamingMessage(message)
            }
        }
        val vm = createViewModel(container(gateway, store = delayed))
        advanceUntilIdle()
        vm.startDesktopConversation("desktop-1")
        advanceUntilIdle()
        val sid = assertNotNull(vm.state.value.currentSessionId)
        vm.onDraftChange("开始")
        vm.sendMessage()
        runCurrent()
        assertTrue(entered.isCompleted)
        val source = gateway.questions.getValue(sid)
        source.emit(DesktopQuestionUpdate(resolvedRequestId = "first"))
        source.emit(DesktopQuestionUpdate(input.copy(requestId = "second")))
        runCurrent()
        vm.setCustomQuestionAnswer("选择", "稍后")
        release.complete(Unit)
        advanceUntilIdle()
        assertEquals("second", vm.state.value.pendingQuestion?.requestId)
        assertEquals("稍后", vm.state.value.pendingQuestion?.customAnswers?.get("选择"))
        assertNull(store.getMessages(sid).last().pendingQuestion)
        vm.submitQuestion()
        advanceUntilIdle()
        assertEquals(listOf("选择" to listOf("稍后")), gateway.respondCalls.single().answers)
    }

    @Test
    fun receiptDuringFirstRecoveryWriteStaysResolvedAcrossRestart() = runTest(dispatcher) {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings, dispatcher)
        val session = store.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-1", remoteSessionId = "remote")
        store.updateSession(session.copy(pendingRemoteTurn = PendingRemoteTurn("t", "desktop-1", "remote", "a", 2)))
        val input = ChatStreamEvent.UserInputRequired("first", listOf(ChatQuestion("确认？", options = listOf(ChatQuestionOption("是")))))
        val gateway = FakeRemoteConversationGateway().apply {
            recoveryEvents = listOf(ChatStreamEvent.Snapshot("恢复中", emptyList(), input, "running", null))
        }
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val delayed = object : SessionStore by store {
            override suspend fun upsertMessage(message: LocalMessage) {
                if (message.pendingQuestion != null) {
                    entered.complete(Unit)
                    release.await()
                }
                store.upsertMessage(message)
            }
        }
        val vm = createViewModel(container(gateway, store = delayed))
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop)
        runCurrent()
        assertTrue(entered.isCompleted)
        vm.toggleQuestionOption("确认？", "是")
        vm.submitQuestion()
        runCurrent()
        assertEquals("first", gateway.respondCalls.single().requestId)
        assertNull(vm.state.value.pendingQuestion)
        val next = input.copy(requestId = "second")
        gateway.questions.getValue(session.id).emit(DesktopQuestionUpdate(next))
        runCurrent()
        vm.toggleQuestionOption("确认？", "是")
        release.complete(Unit)
        advanceUntilIdle()
        val pending = assertNotNull(vm.state.value.pendingQuestion)
        assertEquals("second", pending.requestId)
        assertEquals(listOf("是"), pending.selections["确认？"])
        assertNull(SettingsSessionStore(settings, dispatcher).getMessages(session.id).single().pendingQuestion)
    }

    @Test
    fun cachedApprovalIsIgnoredOnStartupAndAttachUntilLiveConfirmation() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val app = container(gateway)
        val session = app.sessionStore.createSession(origin = ConversationOrigin.Desktop,
            remoteDeviceId = "desktop-1", remoteSessionId = "remote")
        val approval = PendingQuestion(session.id, "approval", listOf(ChatQuestion("执行？",
            options = listOf(ChatQuestionOption("deny"), ChatQuestionOption("allow_once")))),
            selections = mapOf("执行？" to listOf("allow_once")), isSandboxApproval = true)
        app.sessionStore.upsertMessage(LocalMessage("a", session.id, ChatRole.Assistant, "", MessageStatus.Streaming, 1,
            pendingQuestion = approval))
        val vm = createViewModel(app)
        advanceUntilIdle()
        assertNull(vm.state.value.pendingQuestion)
        vm.openChat(session.id, ChatSurface.Desktop)
        advanceUntilIdle()
        assertNull(vm.state.value.pendingQuestion)
        gateway.questions.getValue(session.id).emit(DesktopQuestionUpdate(
            ChatStreamEvent.UserInputRequired(approval.requestId, approval.questions, isSandboxApproval = true)))
        runCurrent()
        vm.submitQuestion()
        runCurrent()
        assertTrue(assertNotNull(vm.state.value.pendingQuestion).selections.isEmpty())
        assertTrue(gateway.respondCalls.isEmpty())
    }

    @Test
    fun returningToRunningTurnRefreshesApprovalWithoutReplacingStreamingText() = runTest(dispatcher) {
        val approval = ChatStreamEvent.UserInputRequired("approval", listOf(ChatQuestion("执行？",
            options = listOf(ChatQuestionOption("deny"), ChatQuestionOption("allow_once")))), isSandboxApproval = true)
        val gateway = FakeRemoteConversationGateway().apply {
            streamEvents = listOf(ChatStreamEvent.Delta("运行中"), approval)
            streamCompletion = CompletableDeferred()
        }
        val refreshing = object : RemoteConversationGateway by gateway {
            override suspend fun readDesktopSessionHistory(localSessionId: String, remoteSessionId: String): List<RemoteDesktopHistoryMessage> {
                gateway.questions.getValue(localSessionId).emit(DesktopQuestionUpdate(approval))
                return listOf(RemoteDesktopHistoryMessage("older", ChatRole.Assistant, "旧记录", 1))
            }
        }
        val app = container(refreshing)
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.startDesktopConversation("desktop-1")
        advanceUntilIdle()
        val sid = assertNotNull(vm.state.value.currentSessionId)
        vm.onDraftChange("开始")
        vm.sendMessage()
        advanceUntilIdle()
        vm.toggleQuestionOption("执行？", "allow_once")
        assertEquals(listOf("allow_once"), vm.state.value.pendingQuestion?.selections?.get("执行？"))
        assertNull(app.sessionStore.getMessages(sid).last().pendingQuestion)
        vm.openChat(null, ChatSurface.Cloud)
        advanceUntilIdle()
        vm.openChat(sid, ChatSurface.Desktop)
        advanceUntilIdle()
        val refreshed = assertNotNull(vm.state.value.pendingQuestion)
        assertTrue(refreshed.isSandboxApproval)
        assertTrue(refreshed.selections.isEmpty())
        assertEquals("运行中", vm.state.value.messages.last().content)
        vm.toggleQuestionOption("执行？", "deny")
        vm.submitQuestion()
        advanceUntilIdle()
        assertEquals(listOf("执行？" to listOf("deny")), gateway.respondCalls.single().answers)
        assertEquals(1, gateway.streamCalls.size)
    }

    @Test
    fun reconnectBehindSecondaryPageRequiresFreshApprovalWhenReturning() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val online = gateway.devices.value
        val app = container(gateway)
        val session = app.sessionStore.createSession(origin = ConversationOrigin.Desktop,
            remoteDeviceId = "desktop-1", remoteSessionId = "remote")
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop)
        advanceUntilIdle()
        val source = gateway.questions.getValue(session.id)
        val approval = ChatStreamEvent.UserInputRequired("approval", listOf(ChatQuestion("执行？",
            options = listOf(ChatQuestionOption("deny"), ChatQuestionOption("allow_once")))), isSandboxApproval = true)
        source.emit(DesktopQuestionUpdate(approval))
        runCurrent()
        vm.toggleQuestionOption("执行？", "allow_once")
        vm.openAbout()
        gateway.devices.value = emptyList()
        runCurrent()
        assertNull(vm.state.value.pendingQuestion)
        app.sessionStore.upsertMessage(LocalMessage("a", session.id, ChatRole.Assistant, "", MessageStatus.Streaming, 1,
            pendingQuestion = PendingQuestion(session.id, approval.requestId, approval.questions, isSandboxApproval = true)))
        runCurrent()
        assertNull(vm.state.value.pendingQuestion)
        gateway.devices.value = online
        advanceUntilIdle()
        vm.navigateBackFromSecondary()
        advanceUntilIdle()
        assertNull(vm.state.value.pendingQuestion)
        source.emit(DesktopQuestionUpdate(approval))
        runCurrent()
        val fresh = assertNotNull(vm.state.value.pendingQuestion)
        assertTrue(fresh.isSandboxApproval)
        assertTrue(fresh.selections.isEmpty())
        assertTrue(gateway.respondCalls.isEmpty())
    }

    @Test
    fun recoveredSessionIdStartsObservationWithoutReopeningChat() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway().apply {
            recoveryEvents = listOf(ChatStreamEvent.Snapshot("完成", emptyList(), null, "completed", null,
                remoteSessionId = "recovered"), ChatStreamEvent.Done)
        }
        val unresolved = object : RemoteConversationGateway by gateway {
            override fun resolvedRemoteSessionId(localSessionId: String): String? = null
        }
        val app = container(unresolved)
        val session = app.sessionStore.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-1")
        app.sessionStore.updateSession(session.copy(pendingRemoteTurn = PendingRemoteTurn("t", "desktop-1", null, "a", 2)))
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop)
        advanceUntilIdle()
        assertEquals("recovered", app.sessionStore.getSession(session.id)?.remoteSessionId)
        val input = ChatStreamEvent.UserInputRequired("next", listOf(ChatQuestion("继续？")))
        gateway.questions.getValue(session.id).emit(DesktopQuestionUpdate(input))
        runCurrent()
        assertEquals("next", vm.state.value.pendingQuestion?.requestId)
    }

    @Test
    fun delayedStartupRestoreCannotOverwriteNewSessionQuestion() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val store = SettingsSessionStore(MapSettings(), dispatcher)
        val old = store.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-1")
        store.upsertMessage(LocalMessage("a", old.id, ChatRole.Assistant, "", MessageStatus.Aborted, 1,
            pendingQuestion = PendingQuestion(old.id, "old", listOf(ChatQuestion("旧题")))))
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val delayed = object : SessionStore by store {
            override suspend fun getMessages(sessionId: String): List<LocalMessage> {
                val rows = store.getMessages(sessionId)
                if (sessionId == old.id) {
                    entered.complete(Unit)
                    release.await()
                }
                return rows
            }
        }
        val vm = createViewModel(container(gateway, store = delayed))
        runCurrent()
        assertTrue(entered.isCompleted)
        val fresh = store.createSession(origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-1", remoteSessionId = "new")
        vm.openChat(fresh.id, ChatSurface.Desktop)
        runCurrent()
        gateway.questions.getValue(fresh.id).emit(DesktopQuestionUpdate(
            ChatStreamEvent.UserInputRequired("new", listOf(ChatQuestion("新题")))))
        runCurrent()
        release.complete(Unit)
        advanceUntilIdle()
        assertEquals("new", vm.state.value.pendingQuestion?.requestId)
    }

    @Test
    fun acceptedAnswerStaysResolvedWhenLocalCleanupFails() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val store = SettingsSessionStore(MapSettings(), dispatcher)
        val session = store.createSession(origin = ConversationOrigin.Desktop,
            remoteDeviceId = "desktop-1", remoteSessionId = "remote")
        var cleanupAttempted = false
        val failing = object : SessionStore by store {
            override suspend fun updatePendingQuestion(sessionId: String, requestId: String, question: PendingQuestion?) {
                if (question == null) {
                    cleanupAttempted = true
                    error("cache unavailable")
                }
                store.updatePendingQuestion(sessionId, requestId, question)
            }
        }
        val vm = createViewModel(container(gateway, store = failing))
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop)
        advanceUntilIdle()
        val input = ChatStreamEvent.UserInputRequired("once", listOf(ChatQuestion("回复")))
        val source = gateway.questions.getValue(session.id)
        source.emit(DesktopQuestionUpdate(input))
        runCurrent()
        vm.setCustomQuestionAnswer("回复", "已收到")
        vm.submitQuestion()
        advanceUntilIdle()
        assertTrue(cleanupAttempted)
        source.emit(DesktopQuestionUpdate(input))
        runCurrent()
        vm.submitQuestion()
        advanceUntilIdle()
        assertFalse(vm.state.value.isQuestionSubmitting)
        assertNull(vm.state.value.pendingQuestion)
        assertEquals(1, gateway.respondCalls.size)
    }

    @Test
    fun restoredDesktopDrawingModelCannotSendUsingAnUnselectedAlternative() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val container = container(gateway)
        val session = container.sessionStore.createSession(origin = ConversationOrigin.Desktop,
            remoteDeviceId = "desktop-1", remoteSessionId = "existing")
        gateway.modelCatalogs[session.id] = CompletableDeferred(RemoteSessionModelCatalog("proxy/alias", listOf(
            LlmModel("proxy/alias", "nano-banana-2", "同名", "代理"), LlmModel("other/chat", "chat", "同名", "其他"),
        )))
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop, deviceId = "desktop-1")
        advanceUntilIdle()
        assertEquals("other/chat", vm.state.value.desktopModels.single().id)
        assertNull(vm.state.value.desktopSelectedModelId)
        vm.onDraftChange("保留草稿")
        vm.sendMessage()
        advanceUntilIdle()
        assertEquals("保留草稿", vm.state.value.draft)
        assertTrue(vm.state.value.modelPickerOpen)
        assertTrue(gateway.streamCalls.isEmpty())
    }

    @Test
    fun desktopQuestionSubmitIsSingleFlight() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                streamEvents =
                    listOf(
                        ChatStreamEvent.UserInputRequired(
                            requestId = "question-single-flight",
                            questions = listOf(ChatQuestion("选择执行方式", options = listOf(ChatQuestionOption("继续")))),
                        ),
                    )
                streamCompletion = CompletableDeferred()
            }
            val viewModel = createViewModel(container(gateway))
            advanceUntilIdle()
            viewModel.startDesktopConversation("desktop-1")
            advanceUntilIdle()
            viewModel.onDraftChange("执行任务")
            viewModel.sendMessage()
            advanceUntilIdle()
            viewModel.toggleQuestionOption("选择执行方式", "继续")

            viewModel.submitQuestion()
            viewModel.submitQuestion()
            advanceUntilIdle()

            assertEquals(1, gateway.respondCalls.size)
        }

    @Test
    fun loadingDesktopHistoryKeepsUnsentFailedUserTurnVisible() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            gateway.desktopHistory = emptyList()
            val container = container(gateway)
            val session = container.sessionStore.createSession(
                title = "Remote session",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-existing",
            )
            container.sessionStore.upsertMessage(
                LocalMessage(
                    id = "failed-user-turn",
                    sessionId = session.id,
                    role = ChatRole.User,
                    content = "请继续刚才的任务",
                    status = MessageStatus.Complete,
                    createdAtEpochMs = 100,
                ),
            )
            container.sessionStore.upsertMessage(
                LocalMessage(
                    id = "failed-assistant-turn",
                    sessionId = session.id,
                    role = ChatRole.Assistant,
                    content = "",
                    status = MessageStatus.Error,
                    createdAtEpochMs = 101,
                    errorMessage = "电脑连接中断",
                ),
            )
            val viewModel = createViewModel(container)
            advanceUntilIdle()

            viewModel.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            assertEquals(
                listOf("failed-user-turn", "failed-assistant-turn"),
                container.sessionStore.getMessages(session.id).map { it.id },
            )
        }

    @Test
    fun delayedDesktopHistoryFailureDoesNotLeakIntoCloudChat() =
        runTest(dispatcher) {
            val pendingHistory = CompletableDeferred<List<RemoteDesktopHistoryMessage>>()
            val gateway = FakeRemoteConversationGateway().apply { pendingDesktopHistory = pendingHistory }
            val container = container(gateway)
            val desktopSession = container.sessionStore.createSession(
                title = "Remote session",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-desktop-session",
            )
            val cloudSession = container.sessionStore.createSession(
                title = "Cloud session",
                origin = ConversationOrigin.Cloud,
            )
            val viewModel = createViewModel(container)
            advanceUntilIdle()

            viewModel.openChat(desktopSession.id, ChatSurface.Desktop, desktopSession.title, "desktop-1")
            runCurrent()
            viewModel.openChat(cloudSession.id, ChatSurface.Cloud, cloudSession.title)
            pendingHistory.completeExceptionally(RemoteConversationException("无法连接桌面设备"))
            advanceUntilIdle()

            assertEquals(cloudSession.id, viewModel.state.value.currentSessionId)
            assertEquals(null, viewModel.state.value.chatError)
            assertEquals(null, viewModel.state.value.remoteError)
        }

    @Test
    fun refreshingDesktopSessionsDoesNotDeleteDesktopCreatedEmptySessions() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                desktopSessions = listOf(RemoteDesktopSessionSummary("desktop-created-empty", "Draft", 1_000))
            }
            val container = container(gateway)
            val session = container.sessionStore.createSession(
                title = "Draft",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "desktop-created-empty",
            )
            val viewModel = createViewModel(container)
            advanceUntilIdle()

            viewModel.openDesktopSessions()
            advanceUntilIdle()

            assertTrue(gateway.emptySessionDeleteCalls.isEmpty())
            assertEquals(session.id, container.sessionStore.getSession(session.id)?.id)
        }

    @Test
    fun refreshingDesktopSessionsDeletesOnlyMobileCreatedEmptyDraftMirrors() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                desktopSessions = listOf(RemoteDesktopSessionSummary("mobile-created-empty", "Draft", 1_000))
            }
            val container = container(gateway)
            val session = container.sessionStore.createSession(
                title = "Draft",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "mobile-created-empty",
                remoteSessionCreatedOnMobile = true,
            )
            val viewModel = createViewModel(container)
            advanceUntilIdle()

            viewModel.openDesktopSessions()
            advanceUntilIdle()

            assertEquals(listOf("mobile-created-empty"), gateway.emptySessionDeleteCalls)
            assertEquals(null, container.sessionStore.getSession(session.id))
        }

    @Test
    fun refreshingDesktopSessionsKeepsMobileDraftsThatHaveUnsentText() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                desktopSessions = listOf(RemoteDesktopSessionSummary("mobile-created-empty", "Draft", 1_000))
            }
            val container = container(gateway)
            val session = container.sessionStore.createSession(
                title = "Draft",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "mobile-created-empty",
                remoteSessionCreatedOnMobile = true,
            )
            val viewModel = createViewModel(container)
            advanceUntilIdle()
            viewModel.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()
            viewModel.onDraftChange("尚未发送的内容")
            viewModel.navigateBackFromSecondary()
            advanceUntilIdle()

            viewModel.openDesktopSessions()
            advanceUntilIdle()

            assertTrue(gateway.emptySessionDeleteCalls.isEmpty())
            assertEquals(session.id, container.sessionStore.getSession(session.id)?.id)
        }

    @Test
    fun retryingFailedDesktopTurnForwardsRetryAndTargetTurn() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                streamEvents = listOf(ChatStreamEvent.State("error", detail = "电脑端模型执行失败"))
            }
            val container = container(gateway)
            val viewModel = createViewModel(container)
            advanceUntilIdle()
            viewModel.startDesktopConversation("desktop-1")
            advanceUntilIdle()
            val sessionId = assertNotNull(viewModel.state.value.currentSessionId)
            viewModel.onDraftChange("请继续刚才的任务")
            viewModel.sendMessage()
            advanceUntilIdle()

            val failedAssistant = container.sessionStore.getMessages(sessionId).last { it.role == ChatRole.Assistant }
            assertEquals(MessageStatus.Error, failedAssistant.status)
            gateway.streamEvents = listOf(ChatStreamEvent.Delta("已重试"), ChatStreamEvent.Done)

            viewModel.retryLastError(failedAssistant.id)
            advanceUntilIdle()

            assertEquals(2, gateway.streamCalls.size)
            assertTrue(gateway.streamCalls.last().retryPreviousTurn)
            assertEquals("请继续刚才的任务", gateway.streamCalls.last().messages.single().textContent)
        }

    @Test
    fun pendingDesktopQuestionIsRestoredIntoMainShellAfterViewModelRecreation() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(title = "待确认", origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-1")
            store.upsertMessage(
                LocalMessage(
                    id = "assistant-pending",
                    sessionId = session.id,
                    role = ChatRole.Assistant,
                    content = "",
                    status = MessageStatus.Streaming,
                    createdAtEpochMs = 1,
                    pendingQuestion =
                        PendingQuestion(
                            sessionId = session.id,
                            requestId = "request-rehydrated",
                            questions = listOf(ChatQuestion("需要继续吗？")),
                        ),
                ),
            )
            val container =
                AppContainer(
                    preferences = AppPreferences(settings).withTestLogin(),
                    tokenStore = InMemoryTokenStore(),
                    sessionStore = store,
                    remoteConversationGateway = FakeRemoteConversationGateway(),
                )
            val viewModel = createViewModel(container)
            advanceUntilIdle()

            assertEquals("request-rehydrated", viewModel.state.value.pendingQuestion?.requestId)
        }

    @Test
    fun pendingRemoteTurnIsRecoveredAfterViewModelRecreationWithoutResendingPrompt() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                recoveryEvents = listOf(
                    ChatStreamEvent.Snapshot("已收到，正在继续", emptyList(), null, "running", null),
                    ChatStreamEvent.State("completed"),
                    ChatStreamEvent.Done,
                )
            }
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "待恢复",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-session",
            )
            val pending = PendingRemoteTurn("turn-1", "desktop-1", "remote-session", "assistant-1", 2)
            store.updateSession(session.copy(pendingRemoteTurn = pending))
            store.upsertMessage(LocalMessage("user-1", session.id, ChatRole.User, "执行任务", MessageStatus.Complete, 1))
            store.upsertMessage(LocalMessage("assistant-1", session.id, ChatRole.Assistant, "", MessageStatus.Aborted, 2))
            val appContainer = AppContainer(
                preferences = AppPreferences(settings).withTestLogin(),
                tokenStore = InMemoryTokenStore(),
                sessionStore = store,
                remoteConversationGateway = gateway,
            )
            val viewModel = createViewModel(appContainer)
            advanceUntilIdle()

            viewModel.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            assertEquals(1, gateway.recoverCalls.size)
            assertTrue(gateway.streamCalls.isEmpty())
            assertEquals("turn-1", gateway.recoverCalls.single().turnId)
            assertEquals("已收到，正在继续", store.getMessages(session.id).last().content)
            assertEquals(MessageStatus.Complete, store.getMessages(session.id).last().status)
            assertEquals(null, store.getSession(session.id)?.pendingRemoteTurn)
        }

    @Test
    fun unconfirmedRemoteTurnStaysPendingUntilUserCancels() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                recoveryError = RemoteConversationException("电脑未找到本次任务的恢复记录，请先查看电脑会话结果再决定是否重试")
            }
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "待确认",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-session",
            )
            val pending = PendingRemoteTurn("turn-2", "desktop-1", "remote-session", "assistant-2", 2)
            store.updateSession(session.copy(pendingRemoteTurn = pending))
            store.upsertMessage(LocalMessage("assistant-2", session.id, ChatRole.Assistant, "", MessageStatus.Aborted, 2))
            val viewModel = createViewModel(
                AppContainer(
                    preferences = AppPreferences(settings).withTestLogin(),
                    tokenStore = InMemoryTokenStore(),
                    sessionStore = store,
                    remoteConversationGateway = gateway,
                ),
            )
            advanceUntilIdle()
            viewModel.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            assertEquals(Str.remoteTurnUnconfirmedTitle, viewModel.state.value.chatError?.title)
            assertEquals(pending, store.getSession(session.id)?.pendingRemoteTurn)
            viewModel.cancelPendingRemoteTurn()
            advanceUntilIdle()
            assertEquals(null, store.getSession(session.id)?.pendingRemoteTurn)
            assertEquals(listOf("desktop-1"), gateway.aborted)
        }

    @Test
    fun unavailableDeviceDoesNotCreateMisleadingSession() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val container = container(gateway)
            val viewModel = createViewModel(container)
            advanceUntilIdle()

            viewModel.startDesktopConversation("missing")
            advanceUntilIdle()

            assertTrue(container.sessionStore.sessions.value.isEmpty())
            assertEquals("桌面设备不可用", viewModel.state.value.remoteError?.title)
        }

    @Test
    fun signedInDesktopBackReturnsToMainAfterDisconnect() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val viewModel = createViewModel(container(gateway))
            advanceUntilIdle()

            viewModel.startDesktopConversation("desktop-1")
            advanceUntilIdle()
            gateway.devices.value = emptyList()
            viewModel.navigateBackFromSecondary()

            assertEquals(AppRoute.NewChat, viewModel.state.value.route)
        }

    @Test
    fun systemBackFromDesktopChatReturnsToMain() =
        runTest(dispatcher) {
            val viewModel = createViewModel(container(FakeRemoteConversationGateway()))
            advanceUntilIdle()
            viewModel.startDesktopConversation("desktop-1")
            advanceUntilIdle()

            viewModel.handleSystemBack()

            assertEquals(AppRoute.NewChat, viewModel.state.value.route)
        }

    @Test
    fun systemBackClosesModelPickerBeforeLeavingChat() =
        runTest(dispatcher) {
            val viewModel = createViewModel(container(FakeRemoteConversationGateway()))
            advanceUntilIdle()
            viewModel.startDesktopConversation("desktop-1")
            advanceUntilIdle()
            val chatRoute = viewModel.state.value.route
            viewModel.setModelPicker(true)

            viewModel.handleSystemBack()

            assertEquals(chatRoute, viewModel.state.value.route)
            assertFalse(viewModel.state.value.modelPickerOpen)
        }

    @Test
    fun loggedOutCannotOpenPairedDevicesNotificationsOrAnIncomingInvitation() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway().apply { devices.value = emptyList() }
        val prefs = AppPreferences(MapSettings()).apply {
            welcomed = true
            rememberDesktop(PairedDesktopCredentials.enroll(requireNotNull(parsePairingInvite(pairingQr()))))
        }
        val store = SettingsSessionStore(MapSettings(), dispatcher)
        val session = store.createSession("private")
        val app = AppContainer(preferences = prefs, tokenStore = InMemoryTokenStore(), sessionStore = store,
            remoteConversationGateway = gateway)
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.handlePairingInvite(pairingQr())
        vm.connectDesktop("wss://relay.example.test/room")
        vm.openTaskNotification(session.id)
        vm.recoverConnections()
        vm.startDesktopConversation("desktop-1")
        vm.openDesktopSession("remote", "blocked", "desktop-1")
        vm.handleSystemBack()
        advanceUntilIdle()
        assertEquals(AppRoute.Login, vm.state.value.route)
        assertFalse(vm.state.value.canNavigateBack)
        assertFalse(vm.state.value.mainAccessGranted)
        assertNull(vm.state.value.currentSessionId)
        assertEquals(listOf(session.id), store.sessions.value.map { it.id })
        assertEquals(0, gateway.connectCalls)
        assertEquals(1, prefs.pairedDesktops.size)
    }

    @Test
    fun loggingOutDisconnectsTheDesktopAndPreventsReconnection() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val app = container(gateway)
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.handlePairingInvite(pairingQr())
        advanceUntilIdle()
        assertTrue(vm.state.value.mainAccessGranted)
        assertEquals(1, app.preferences.pairedDesktops.size)
        vm.logout(clearLocalSessions = false)
        vm.state.first { !it.authLoading && !it.mainAccessGranted }
        vm.recoverConnections()
        advanceUntilIdle()
        assertEquals(AppRoute.Login, vm.state.value.route)
        assertTrue(gateway.devices.value.isEmpty())
        assertEquals(1, gateway.connectCalls)
        assertEquals(1, app.preferences.pairedDesktops.size)
    }

    @Test
    fun pairingConnectionIsSingleFlightAndSurfacesFailure() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val pendingConnection = CompletableDeferred<Boolean>()
            gateway.pendingConnection = pendingConnection
            val viewModel = createViewModel(container(gateway))
            advanceUntilIdle()

            viewModel.connectDesktop("wss://relay.example.test/room")
            viewModel.connectDesktop("wss://relay.example.test/room")
            runCurrent()

            assertTrue(viewModel.state.value.remoteConnecting)
            assertEquals(1, gateway.connectCalls)

            pendingConnection.complete(false)
            advanceUntilIdle()

            assertFalse(viewModel.state.value.remoteConnecting)
            assertEquals(Str.remoteConnectFailed, viewModel.state.value.remoteError?.title)
            assertEquals(null, viewModel.state.value.chatError)
        }

    @Test
    fun openingComputerSessionsDuringFailedPairingStopsLoadingAndAllowsRefresh() = runTest(dispatcher) {
        val pending = CompletableDeferred<Boolean>()
        val gateway = FakeRemoteConversationGateway().apply {
            devices.value = emptyList()
            pendingConnection = pending
        }
        val vm = createViewModel(container(gateway))
        advanceUntilIdle()
        vm.connectDesktop("wss://relay.example.test/room")
        vm.openDesktopSessions()
        runCurrent()
        assertTrue(vm.state.value.desktopSessionsLoading)
        pending.complete(false)
        advanceUntilIdle()
        assertFalse(vm.state.value.desktopSessionsLoading)
        assertEquals(Str.desktopSessionConnectFirst, vm.state.value.desktopSessionsError)
        assertEquals(AppRoute.Sessions, vm.state.value.route)
    }

    @Test
    fun rescanFailureBelongsToTheSavedComputerAndClearsWhenThatComputerRecovers() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val vm = createViewModel(container(gateway))
        advanceUntilIdle()
        vm.handlePairingInvite(pairingQr())
        advanceUntilIdle()
        val computer = gateway.devices.value.single()
        vm.selectMainTab(MainTab.Devices)
        gateway.devices.value = emptyList()
        gateway.pendingConnection = CompletableDeferred(false)
        vm.handlePairingInvite(pairingQr(bootstrap = null))
        advanceUntilIdle()
        assertEquals(Str.remoteConnectFailed, vm.state.value.remoteError?.title)
        gateway.devices.value = listOf(computer.copy(id = "desktop-2"))
        advanceUntilIdle()
        assertEquals(computer.id, vm.state.value.remoteErrorDeviceId)
        gateway.devices.value = gateway.devices.value + computer
        advanceUntilIdle()
        assertNull(vm.state.value.remoteError)
        vm.handlePairingInvite(pairingQr(bootstrap = null))
        advanceUntilIdle()
        assertNull(vm.state.value.remoteError, "A failed rescan cannot turn a live connection into a global failure")
        vm.handlePairingInvite(pairingQr(fingerprint = "b".repeat(64), bootstrap = null))
        advanceUntilIdle()
        assertEquals(Str.remotePairingChangedHint, vm.state.value.remoteError?.message)
    }

    @Test
    fun failedEnrollmentIsClearedByAuthenticatedRecoveryAndManualErrorsExpireOnReentry() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val computer = gateway.devices.value.single()
        gateway.devices.value = emptyList()
        val vm = createViewModel(container(gateway))
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Devices)
        gateway.pendingConnection = CompletableDeferred(false)
        vm.handlePairingInvite(pairingQr())
        advanceUntilIdle()
        assertNotNull(vm.state.value.remoteError)
        gateway.pendingConnection = CompletableDeferred()
        vm.recoverConnections()
        runCurrent()
        gateway.devices.value = listOf(computer)
        gateway.pendingConnection!!.complete(true)
        advanceUntilIdle()
        assertNull(vm.state.value.remoteError)
        gateway.pendingConnection = CompletableDeferred(false)
        vm.connectDesktop("wss://relay.example.test/another")
        advanceUntilIdle()
        assertNotNull(vm.state.value.remoteError)
        vm.selectMainTab(MainTab.Programming)
        vm.openRemoteDevices()
        assertNull(vm.state.value.remoteError)
        vm.connectDesktop("wss://relay.example.test/another")
        advanceUntilIdle()
        vm.selectMainTab(MainTab.Sessions)
        vm.selectMainTab(MainTab.Devices)
        assertNull(vm.state.value.remoteError)
    }

    @Test
    fun retryingDesktopConnectionClearsPreviousRemoteError() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                connectResults = listOf(false, true)
            }
            val viewModel = createViewModel(container(gateway))
            advanceUntilIdle()

            viewModel.connectDesktop("wss://relay.example.test/room")
            advanceUntilIdle()
            assertEquals(Str.remoteConnectFailed, viewModel.state.value.remoteError?.title)
            assertEquals(null, viewModel.state.value.chatError)

            viewModel.connectDesktop("wss://relay.example.test/room")
            advanceUntilIdle()

            assertEquals(null, viewModel.state.value.remoteError)
            assertFalse(viewModel.state.value.remoteConnecting)
            assertEquals(2, gateway.connectCalls)
        }

    @Test
    fun invalidExternalPairingInviteIsRejectedBeforeNetworkAccess() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val viewModel = createViewModel(container(gateway))
            advanceUntilIdle()

            viewModel.handlePairingInvite("vetta://pair?relay=https%3A%2F%2Frelay.example&pairingId=short")
            advanceUntilIdle()

            assertEquals(0, gateway.connectCalls)
            assertEquals(AppRoute.RemoteDevices, viewModel.state.value.route)
            assertEquals(Str.invalidPairingInvite, viewModel.state.value.remoteError?.title)
            assertEquals(Str.invalidPairingInviteHint, viewModel.state.value.remoteError?.message)
        }

    @Test
    fun validExternalPairingInviteConnectsAndOpensDesktopDetail() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val viewModel = createViewModel(container(gateway))
            advanceUntilIdle()
            val inviteText =
                "vetta://pair?relay=https%3A%2F%2Frelay.example&pairingId=pairing_0123456789abcdefghijklmno&bootstrap=secret_0123456789abcdefghijklmnopqrstuvwxyz"

            viewModel.handlePairingInvite(inviteText)
            advanceUntilIdle()

            assertEquals(1, gateway.connectCalls)
            assertTrue(gateway.connectTargets.single().startsWith("wss://relay.example/v1/relay/"))
            assertEquals(AppRoute.DeviceDetail("desktop-1"), viewModel.state.value.route)
            assertTrue(viewModel.state.value.mainAccessGranted)
            assertEquals(null, viewModel.state.value.remoteError)
        }

    @Test
    fun resumeOnlyScanUpdatesLanAddressAndRestoresUsingTheSameProtectedCredential() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val encryptedStoreFixture = MapSettings()
            fun preferences() = AppPreferences(settings, SettingsSecretStore(encryptedStoreFixture))
            val original = requireNotNull(parsePairingInvite(pairingQr()))
            val gateway = FakeRemoteConversationGateway()
            val vm = createViewModel(container(gateway, preferences()))
            advanceUntilIdle()

            vm.handlePairingInvite(pairingQr())
            advanceUntilIdle()
            val paired = assertNotNull(preferences().pairedDesktop)
            assertEquals(buildMobileBootstrapTarget(original.copy(relayBaseUrl = original.lanBaseUrl!!), paired.resumeSecret), gateway.connectTargets.single())
            assertTrue(settings.keys.none { settings.getStringOrNull(it)?.contains(paired.resumeSecret) == true })
            assertTrue(settings.keys.none { settings.getStringOrNull(it)?.contains(PAIRING_BOOTSTRAP) == true })
            assertEquals(setOf(PairingRoute.Relay), paired.bootstrapRoutes)

            val refreshedQr = pairingQr(lanHost = "192.0.2.11", bootstrap = null)
            val refreshed = requireNotNull(parsePairingInvite(refreshedQr))
            vm.connectDesktop(refreshedQr)
            advanceUntilIdle()
            val restored = assertNotNull(preferences().pairedDesktop)
            val refreshedLan = buildMobileResumeTarget(refreshed.copy(relayBaseUrl = refreshed.lanBaseUrl!!), paired.resumeSecret)
            assertEquals(refreshedLan, gateway.connectTargets.last())
            assertEquals(paired.resumeSecret, restored.resumeSecret)
            assertEquals(paired.mobileDeviceId, restored.mobileDeviceId)
            assertEquals(refreshed.lanBaseUrl, restored.invite.lanBaseUrl)
            assertNull(vm.state.value.remoteError)

            // A new process outside the LAN tries both resume routes before enrolling the alternate relay.
            val restartGateway = FakeRemoteConversationGateway().apply {
                devices.value = emptyList()
                connectResults = listOf(false, false, true)
            }
            createViewModel(container(restartGateway, preferences()))
            advanceUntilIdle()
            val cloud = original.copy(lanCertificateFingerprint = null)
            assertEquals(listOf(refreshedLan, buildMobileResumeTarget(cloud, paired.resumeSecret), buildMobileBootstrapTarget(cloud, paired.resumeSecret)), restartGateway.connectTargets)
            val afterRelay = assertNotNull(preferences().pairedDesktop)
            assertEquals(paired.mobileDeviceId, afterRelay.mobileDeviceId)
            assertEquals(paired.resumeSecret, afterRelay.resumeSecret)
            assertTrue(afterRelay.bootstrapRoutes.isEmpty())
            assertNull(afterRelay.invite.bootstrapSecret)
        }

    @Test
    fun resumeOnlyScanRejectsAnUnpairedDeviceChangedTrustOrForgottenPairing() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val preferences = AppPreferences(MapSettings())
            val vm = createViewModel(container(gateway, preferences))
            advanceUntilIdle()

            vm.connectDesktop(pairingQr(bootstrap = null))
            advanceUntilIdle()
            assertTrue(gateway.connectTargets.isEmpty())
            assertEquals(Str.remoteResumeInviteNeedsPairing, vm.state.value.remoteError?.message)
            vm.handlePairingInvite(pairingQr())
            advanceUntilIdle()
            val paired = assertNotNull(preferences.pairedDesktop)

            for (qr in listOf(pairingQr(fingerprint = "b".repeat(64), bootstrap = null), pairingQr(relay = "other.example", bootstrap = null))) {
                vm.handlePairingInvite(qr)
                advanceUntilIdle()
                assertEquals(Str.remotePairingChangedHint, vm.state.value.remoteError?.message)
                assertEquals(1, gateway.connectCalls)
            }
            vm.handlePairingInvite(pairingQr(id = "another_pairing_0123456789abcdefghijklmnopqrstuvwxyz", bootstrap = null))
            advanceUntilIdle()
            assertEquals(Str.remoteResumeInviteNeedsPairing, vm.state.value.remoteError?.message)
            assertEquals(1, gateway.connectCalls)
            assertEquals(paired.resumeSecret, preferences.pairedDesktop?.resumeSecret)

            vm.disconnectDesktop("desktop-1")
            advanceUntilIdle()
            assertNull(preferences.pairedDesktop)
            assertNull(preferences.pendingDesktopPairing)
            vm.handlePairingInvite(pairingQr(bootstrap = null))
            advanceUntilIdle()
            assertEquals(1, gateway.connectCalls)
            assertEquals(Str.remoteResumeInviteNeedsPairing, vm.state.value.remoteError?.message)

            vm.handlePairingInvite(pairingQr(fingerprint = "b".repeat(64), id = LEGACY_PAIRING_ID))
            advanceUntilIdle()
            val reauthorized = assertNotNull(preferences.pairedDesktop)
            assertEquals(2, gateway.connectCalls)
            assertTrue(gateway.connectTargets.last().contains("&resume="))
            assertTrue(reauthorized.resumeSecret != paired.resumeSecret)
        }

    @Test
    fun legacyPairingRefreshMigratesCredentialAndPreservesItsColdStartIdentity() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val secrets = SettingsSecretStore(MapSettings())
            val original = assertNotNull(parsePairingInvite(pairingQr(id = LEGACY_PAIRING_ID)))
            settings.putString("agent567.prefs.remote_pairing_id", LEGACY_PAIRING_ID)
            settings.putString("agent567.prefs.remote_relay_url", original.relayBaseUrl)
            settings.putString("agent567.prefs.remote_lan_url", original.lanBaseUrl!!)
            settings.putString("agent567.prefs.remote_lan_fingerprint", original.lanCertificateFingerprint!!)
            secrets.put("agent567.prefs.remote_resume", LEGACY_RESUME)
            val oldLan = original.copy(relayBaseUrl = original.lanBaseUrl)
            val previousId = "mobile-${buildMobileResumeTarget(oldLan, LEGACY_RESUME).hashCode().toUInt().toString(16)}"
            val gateway = FakeRemoteConversationGateway()
            val vm = createViewModel(container(gateway, AppPreferences(settings, secrets)))
            advanceUntilIdle()

            vm.handlePairingInvite(pairingQr(id = LEGACY_PAIRING_ID, lanHost = "192.0.2.11", bootstrap = null))
            advanceUntilIdle()

            val migrated = assertNotNull(AppPreferences(settings, secrets).pairedDesktop)
            assertEquals(previousId, migrated.mobileDeviceId)
            assertEquals(LEGACY_RESUME, migrated.resumeSecret)
            assertEquals("https://192.0.2.11:9443", migrated.invite.lanBaseUrl)
            assertEquals(migrated.targets().first().resume, gateway.connectTargets.single())
            assertNull(secrets.get("agent567.prefs.remote_resume"))
            assertNull(migrated.invite.bootstrapSecret)
        }

    @Test
    fun failedNewPairingKeepsTheLegacyCredentialAndRetriesEnrollmentWithTheSameProposedSecret() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply { connectResults = listOf(false, false, true) }
            val settings = MapSettings()
            val secrets = SettingsSecretStore(MapSettings())
            settings.putString("agent567.prefs.remote_pairing_id", LEGACY_PAIRING_ID)
            settings.putString("agent567.prefs.remote_relay_url", "https://relay.example")
            secrets.put("agent567.prefs.remote_resume", LEGACY_RESUME)
            val preferences = AppPreferences(settings, secrets)
            val vm = createViewModel(container(gateway, preferences))
            advanceUntilIdle()

            vm.connectDesktop(pairingQr())
            advanceUntilIdle()
            assertEquals(LEGACY_PAIRING_ID, preferences.remotePairingId)
            assertEquals(LEGACY_RESUME, preferences.pairedDesktop?.resumeSecret)
            assertEquals(Str.remoteConnectFailed, vm.state.value.remoteError?.title)
            val proposed = assertNotNull(preferences.pendingDesktopPairing)

            // The relay may have consumed the code before its acknowledgement was lost.
            vm.handlePairingInvite(pairingQr(bootstrap = null))
            advanceUntilIdle()
            assertEquals(proposed.targets().first().resume, gateway.connectTargets.last())
            assertEquals(proposed.resumeSecret, preferences.pairedDesktop?.resumeSecret)
            assertEquals(proposed.mobileDeviceId, preferences.pairedDesktop?.mobileDeviceId)
            assertNull(preferences.pendingDesktopPairing)
            assertNull(secrets.get("agent567.prefs.remote_resume"))
        }

    @Test
    fun failedDesktopDeletionKeepsSessionAndCanRetryFromTheSameScreen() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway().apply { deletionFails = true }
        val container = container(gateway)
        val vm = createViewModel(container)
        advanceUntilIdle()
        val session = container.sessionStore.createSession(title = "keep on error", origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-1", remoteSessionId = "remote-1")
        vm.deleteSession(session.id)
        advanceUntilIdle()
        assertNotNull(vm.state.value.sessionDeletionError)
        assertNotNull(container.sessionStore.getSession(session.id))
        gateway.deletionFails = false
        vm.retryFailedSessionDeletion()
        advanceUntilIdle()
        assertEquals(null, vm.state.value.sessionDeletionError)
        assertEquals(null, container.sessionStore.getSession(session.id))
    }

    @Test
    fun sendingConsumesPersistedDraftOnlyAfterSavingTheUserMessage() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val preferences = AppPreferences(MapSettings())
        val container = container(gateway, preferences)
        val vm = createViewModel(container)
        advanceUntilIdle()
        preferences.authUserId = 7
        vm.startDesktopConversation("desktop-1")
        advanceUntilIdle()
        val sid = assertNotNull(vm.state.value.currentSessionId)
        vm.onDraftChange("persist then send")
        advanceUntilIdle()
        assertEquals("persist then send", container.sessionStore.getDraft(sid, "7").text)
        vm.sendMessage()
        advanceUntilIdle()
        assertEquals("persist then send", container.sessionStore.getMessages(sid).first { it.role == ChatRole.User }.content)
        assertEquals("", container.sessionStore.getDraft(sid, "7").text)
    }

    @Test
    fun restartingThenRefreshingDoesNotDeleteAnUnsentDesktopDraft() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway().apply {
            desktopSessions = listOf(RemoteDesktopSessionSummary(id = "remote-draft", title = "Draft", updatedAtEpochMs = 1))
        }
        val container = container(gateway)
        val session = container.sessionStore.createSession(title = "Draft", origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-1", remoteSessionId = "remote-draft", remoteSessionCreatedOnMobile = true)
        container.sessionStore.saveDraft(session.id, "7", org.agent567.android.domain.session.SessionDraft("not empty"))
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.refreshDesktopSessions()
        advanceUntilIdle()
        assertTrue(gateway.emptySessionDeleteCalls.isEmpty())
        assertNotNull(container.sessionStore.getSession(session.id))
    }

    @Test fun continuesTheExactConnectedComputerAndIgnoresStaleHandoff() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val second = gateway.devices.value.single().copy(id = "desktop-2", activeConversation = org.agent567.android.domain.device.DesktopActiveConversation("remote-active", "Active work", "waiting"))
        gateway.devices.value = gateway.devices.value + second
        val container = container(gateway)
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.continueDesktopConversation("desktop-2", "remote-active")
        advanceUntilIdle()
        val session = container.sessionStore.sessions.value.single { it.remoteSessionId == "remote-active" }
        assertEquals("desktop-2", session.remoteDeviceId)
        val count = container.sessionStore.sessions.value.size
        gateway.devices.value = gateway.devices.value.map { it.copy(status = DeviceStatus.Offline) }
        vm.continueDesktopConversation("desktop-2", "remote-active")
        advanceUntilIdle()
        assertEquals(count, container.sessionStore.sessions.value.size)
        vm.openTaskNotification(session.id)
        advanceUntilIdle()
        assertEquals(session.id, vm.state.value.currentSessionId)
    }

    @Test fun backgroundCertificateFailureIsScopedToTheOfflineComputerUntilRecoveryOrRemoval() = runTest(dispatcher) {
        val preferences = AppPreferences(MapSettings(), SettingsSecretStore(MapSettings()))
        val gateway = FakeRemoteConversationGateway()
        val vm = createViewModel(container(gateway, preferences))
        advanceUntilIdle()
        vm.handlePairingInvite(pairingQr())
        advanceUntilIdle()
        val first = gateway.devices.value.single()
        val second = first.copy(id = "desktop-2")
        val restarted = FakeRemoteConversationGateway().apply {
            devices.value = listOf(second)
            pendingConnection = CompletableDeferred<Boolean>().apply {
                completeExceptionally(org.agent567.android.domain.remote.connection.RemotePairingIdentityChanged())
            }
        }
        val restored = createViewModel(container(restarted, preferences))
        advanceUntilIdle()
        restored.openRemoteDevices()
        assertNull(restored.state.value.remoteError)
        assertEquals(setOf(first.id), restored.state.value.desktopIdentityWarnings)
        assertEquals(DeviceStatus.Online, restored.state.value.devices.single { it.id == second.id }.status)
        restarted.devices.value = listOf(first, second)
        advanceUntilIdle()
        assertTrue(restored.state.value.desktopIdentityWarnings.isEmpty())
        restarted.devices.value = listOf(second)
        restored.reconnectDesktop(first.id)
        advanceUntilIdle()
        assertEquals(setOf(first.id), restored.state.value.desktopIdentityWarnings)
        restored.disconnectDesktop(first.id)
        advanceUntilIdle()
        assertTrue(restored.state.value.desktopIdentityWarnings.isEmpty())
    }

    @Test fun twoPairedComputersRestoreIndependentlyAndRemovingOneKeepsTheOther() = runTest(dispatcher) {
        val settings = MapSettings()
        val secrets = SettingsSecretStore(MapSettings())
        val preferences = AppPreferences(settings, secrets)
        val gateway = FakeRemoteConversationGateway()
        val vm = createViewModel(container(gateway, preferences))
        advanceUntilIdle()
        val pc = gateway.devices.value.single()
        vm.handlePairingInvite(pairingQr())
        advanceUntilIdle()
        val draftOwner = assertNotNull(preferences.pairedDraftOwnerId)
        gateway.devices.value = listOf(pc.copy(id = "desktop-2"))
        vm.handlePairingInvite(pairingQr(id = LEGACY_PAIRING_ID))
        advanceUntilIdle()
        val paired = AppPreferences(settings, secrets).pairedDesktops
        assertEquals(setOf("desktop-1", "desktop-2"), paired.map { it.deviceId }.toSet())
        assertEquals(2, paired.map { it.mobileDeviceId }.distinct().size)
        assertEquals(2, paired.map { it.resumeSecret }.distinct().size)
        assertTrue(paired.all { record -> settings.keys.none { settings.getStringOrNull(it)?.contains(record.resumeSecret) == true } })

        val restarted = FakeRemoteConversationGateway().apply {
            devices.value = emptyList()
            pendingConnection = CompletableDeferred(false)
        }
        val restored = createViewModel(container(restarted, AppPreferences(settings, secrets)))
        advanceUntilIdle()
        assertEquals(2, restored.state.value.devices.size)
        assertTrue(restored.state.value.devices.all { it.status == DeviceStatus.Offline })
        for (record in paired) assertTrue(restarted.connectTargets.contains(record.targets().first().resume))
        restored.openRemoteDevices()
        assertNull(restored.state.value.remoteError, "Automatic recovery should only mark the saved computers offline")
        restored.openDeviceDetail(pc.id)
        restored.disconnectDesktop(pc.id)
        advanceUntilIdle()
        assertEquals(AppRoute.RemoteDevices, restored.state.value.route)
        assertEquals("desktop-2", restored.state.value.devices.single().id)
        assertEquals("desktop-2", preferences.pairedDesktops.single().deviceId)
        assertEquals(draftOwner, preferences.pairedDraftOwnerId)
        assertEquals(LEGACY_PAIRING_ID, preferences.remotePairingId)
        val calls = restarted.connectCalls
        restored.reconnectDesktop("desktop-2")
        advanceUntilIdle()
        assertTrue(restarted.connectCalls > calls)
        assertTrue(restarted.connectTargets.drop(calls).all { LEGACY_PAIRING_ID in it })
        assertEquals(Str.remoteConnectFailed, restored.state.value.remoteError?.title)
        assertEquals("desktop-2", restored.state.value.remoteErrorDeviceId)
        restored.navigateBackFromSecondary()
        restored.openRemoteDevices()
        assertNull(restored.state.value.remoteError)
        assertNull(restored.state.value.remoteErrorDeviceId)
        assertEquals(DeviceStatus.Offline, restored.state.value.devices.single().status)
    }

    @Test fun sameSessionIdOnTwoComputersOpensAndDeletesOnlyTheSelectedCopy() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway().apply {
            devices.value = devices.value + devices.value.single().copy(id = "desktop-2")
            desktopSessions = listOf(RemoteDesktopSessionSummary("shared", "同名会话", 1_000))
        }
        val container = container(gateway)
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.openDesktopSessions()
        advanceUntilIdle()
        val entries = vm.sessionListItems()
        assertEquals(2, entries.map { it.id }.distinct().size)
        assertEquals(2, entries.map { it.sourceLabel }.distinct().size)
        vm.openSessionItem(entries.single { it.remoteDeviceId == "desktop-2" })
        advanceUntilIdle()
        assertEquals("desktop-2", container.sessionStore.sessions.value.single().remoteDeviceId)
        vm.navigateBackFromSecondary()
        assertEquals(AppRoute.Sessions, vm.state.value.route)
        vm.deleteSession(entries.single { it.remoteDeviceId == "desktop-1" }.id)
        advanceUntilIdle()
        assertEquals(listOf("desktop-1" to "shared"), gateway.deletions)
        assertEquals("desktop-2", vm.sessionListItems().single().remoteDeviceId)
    }

    @Test fun offlineDesktopHidesItsMirrorsAndCatalogOnlyAndReconnectReusesLocalIds() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val first = gateway.devices.value.single()
        val second = first.copy(id = "desktop-2")
        gateway.devices.value = listOf(first, second)
        gateway.desktopSessions = listOf(
            RemoteDesktopSessionSummary("shared", "同名会话", 1000),
            RemoteDesktopSessionSummary("dynamic", "电脑会话", 2000),
            RemoteDesktopSessionSummary("dynamic", "过期目录项", 1000),
        )
        val container = container(gateway)
        val store = container.sessionStore
        val phone = store.createSession(title = "同名会话")
        suspend fun mirror(device: DesktopDevice) = store.createSession(
            title = "同名会话", origin = ConversationOrigin.Desktop,
            remoteDeviceId = device.id, remoteSessionId = "shared",
        )
        val firstMirror = mirror(first)
        val secondMirror = mirror(second)
        val message = LocalMessage("saved", firstMirror.id, ChatRole.User, "手机缓存", MessageStatus.Complete, 1)
        store.upsertMessage(message)
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.openDesktopSessions()
        advanceUntilIdle()

        val initial = vm.sessionListItems()
        assertEquals(5, initial.size)
        assertEquals(5, initial.map { it.id }.distinct().size)
        assertEquals(2, initial.filterNot { it.isCloud }.map { it.sourceLabel }.distinct().size)
        assertEquals(setOf(firstMirror.id, secondMirror.id), initial.filter { it.remoteSessionId == "shared" }.map { it.id }.toSet())
        val otherDynamic = initial.single { it.remoteDeviceId == second.id && it.remoteSessionId == "dynamic" }
        assertEquals("电脑会话", otherDynamic.title)
        for (status in listOf(DeviceStatus.Connecting, DeviceStatus.Offline)) {
            gateway.devices.value = listOf(second, first.copy(status = status))
            advanceUntilIdle()
            assertEquals(setOf(phone.id, secondMirror.id, otherDynamic.id), vm.sessionListItems().map { it.id }.toSet())
            assertEquals(setOf(second.id), vm.state.value.remoteDesktopSessions.map { it.deviceId }.toSet())
            assertFalse(vm.state.value.desktopSessionsLoading)
            assertNull(vm.state.value.desktopSessionsError)
        }
        // Only the returning computer should refresh, even while viewing a child page.
        vm.openDeviceDetail(first.id)
        gateway.desktopSessions = listOf(RemoteDesktopSessionSummary("dynamic", "恢复后的会话", 3000))
        gateway.devices.value = listOf(second, first)
        advanceUntilIdle()
        vm.navigateBackFromSecondary()
        assertEquals(AppRoute.Sessions, vm.state.value.route)
        assertEquals("恢复后的会话", vm.sessionListItems().single { it.remoteDeviceId == first.id && it.remoteSessionId == "dynamic" }.title)
        assertEquals(otherDynamic.title, vm.sessionListItems().single { it.id == otherDynamic.id }.title)
        assertEquals(initial.map { it.id }.sorted(), vm.sessionListItems().map { it.id }.sorted())

        gateway.devices.value = emptyList()
        advanceUntilIdle()
        assertEquals(phone.id, vm.sessionListItems().single().id)
        assertEquals(Str.desktopSessionConnectFirst, vm.state.value.desktopSessionsError)
        assertEquals(listOf(message), store.getMessages(firstMirror.id))
        assertNotNull(store.getSession(secondMirror.id))

        gateway.devices.value = listOf(second, first)
        advanceUntilIdle()
        assertNull(vm.state.value.desktopSessionsError)
        assertEquals(initial.map { it.id }.sorted(), vm.sessionListItems().map { it.id }.sorted())
        assertEquals(listOf(message), store.getMessages(firstMirror.id))
        assertTrue(gateway.deletions.isEmpty())
    }

    @Test fun lateCatalogSuccessAndFailureCannotReplaceReconnectedDevices() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val first = gateway.devices.value.single()
        val second = first.copy(id = "desktop-2")
        val both = listOf(first, second)
        gateway.devices.value = both
        val pending = both.associate { it.id to CompletableDeferred<RemoteDesktopSessionCatalog>() }.toMutableMap()
        val stale = pending.toMap()
        val delayed = object : RemoteConversationGateway by gateway {
            override suspend fun readDesktopSessionCatalog(deviceId: String): RemoteDesktopSessionCatalog {
                // Model a transport which completes a request even after cancellation.
                val old = pending.remove(deviceId)
                if (old != null) return withContext(NonCancellable) { old.await() }
                return RemoteDesktopSessionCatalog(listOf(RemoteDesktopSessionSummary("shared", "新目录", 2000)))
            }
        }
        val container = container(delayed)
        val mirror = container.sessionStore.createSession(
            title = "缓存", origin = ConversationOrigin.Desktop, remoteDeviceId = first.id, remoteSessionId = "shared",
        )
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.openDesktopSessions()
        runCurrent()
        assertTrue(pending.isEmpty())
        assertTrue(vm.state.value.desktopSessionsLoading)
        gateway.devices.value = emptyList()
        runCurrent()
        assertFalse(vm.state.value.desktopSessionsLoading)
        gateway.devices.value = both
        runCurrent()
        assertEquals(2, vm.sessionListItems().size)
        assertFalse(vm.state.value.desktopSessionsLoading)

        stale.getValue(first.id).complete(RemoteDesktopSessionCatalog(listOf(
            RemoteDesktopSessionSummary("shared", "旧标题", 1000),
            RemoteDesktopSessionSummary("obsolete", "旧目录", 1000),
        ), failedDirectoryCount = 1))
        stale.getValue(second.id).completeExceptionally(RemoteConversationException("旧连接超时"))
        advanceUntilIdle()
        assertEquals("新目录", container.sessionStore.getSession(mirror.id)?.title)
        assertEquals(listOf("新目录", "新目录"), vm.sessionListItems().map { it.title })
        assertNull(vm.state.value.desktopSessionsError)
        assertNull(vm.state.value.desktopSessionsWarning)
        assertFalse(vm.state.value.desktopSessionsLoading)
    }

    @Test fun catalogErrorsAndPartialResultsFollowOnlyTheirOwnOnlineDesktop() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val first = gateway.devices.value.single()
        val second = first.copy(id = "desktop-2")
        gateway.devices.value = listOf(first, second)
        val catalogs = object : RemoteConversationGateway by gateway {
            override suspend fun readDesktopSessionCatalog(deviceId: String): RemoteDesktopSessionCatalog {
                if (deviceId == first.id) throw RemoteConversationException("目录读取失败")
                return RemoteDesktopSessionCatalog(listOf(RemoteDesktopSessionSummary("other", "可读", 1)), failedDirectoryCount = 1)
            }
        }
        val vm = createViewModel(container(catalogs))
        advanceUntilIdle()
        vm.openDesktopSessions()
        advanceUntilIdle()
        assertEquals("目录读取失败", vm.state.value.desktopSessionsError)
        assertEquals(Str.desktopSessionPartialLoadWarning, vm.state.value.desktopSessionsWarning)
        gateway.devices.value = listOf(second)
        advanceUntilIdle()
        assertNull(vm.state.value.desktopSessionsError)
        assertEquals(Str.desktopSessionPartialLoadWarning, vm.state.value.desktopSessionsWarning)
        assertEquals(second.id, vm.sessionListItems().single().remoteDeviceId)
        gateway.devices.value = listOf(first)
        advanceUntilIdle()
        assertNull(vm.state.value.desktopSessionsWarning)
        assertEquals("目录读取失败", vm.state.value.desktopSessionsError)
    }

    @Test
    fun unreadablePairingCollectionSurvivesRescan() = runTest(dispatcher) {
        for (key in listOf("agent567.prefs.remote_pairings.v3", "agent567.prefs.pending_remote_pairings.v3")) {
            val secrets = SettingsSecretStore(MapSettings())
            secrets.put(key, "[broken")
            val gateway = FakeRemoteConversationGateway()
            val vm = createViewModel(container(gateway, AppPreferences(MapSettings(), secrets)))
            advanceUntilIdle()
            vm.handlePairingInvite(pairingQr())
            advanceUntilIdle()
            assertEquals(0, gateway.connectCalls)
            assertEquals("[broken", secrets.get(key))
            assertTrue(vm.state.value.remoteError?.message.orEmpty().contains("配对记录"))
        }
    }

    @Test
    fun restartResumesPendingSecondComputerWithoutRequestingAnotherEnrollment() = runTest(dispatcher) {
        val prefs = AppPreferences(MapSettings())
        val gateway = FakeRemoteConversationGateway().apply { connectResults = listOf(true, false, false) }
        val vm = createViewModel(container(gateway, prefs))
        advanceUntilIdle()
        vm.handlePairingInvite(pairingQr())
        advanceUntilIdle()
        vm.handlePairingInvite(pairingQr(id = LEGACY_PAIRING_ID))
        advanceUntilIdle()
        val pending = assertNotNull(prefs.pendingDesktopPairing)
        val restarted = FakeRemoteConversationGateway().apply {
            devices.value = emptyList()
            connectResults = List(30) { false }
        }
        createViewModel(container(restarted, prefs))
        advanceUntilIdle()
        val attempts = restarted.connectTargets.filter { LEGACY_PAIRING_ID in it }
        assertEquals(pending.targets().map { it.resume }, attempts)
        assertEquals(1, prefs.pairedDesktops.size)
        assertEquals(pending.mobileDeviceId, prefs.pendingDesktopPairing?.mobileDeviceId)
    }

    @Test
    fun draftHandoffFollowsChosenComputerAcrossReorderAndOfflineRecovery() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val first = gateway.devices.value.single()
        val second = first.copy(id = "desktop-2")
        gateway.devices.value = listOf(first, second)
        gateway.desktopSessions = listOf(RemoteDesktopSessionSummary("shared", "同名会话", 1_000))
        val container = container(gateway)
        val session = container.sessionStore.createSession()
        container.sessionStore.upsertMessage(LocalMessage(
            id = "m1", sessionId = session.id, role = ChatRole.User, content = "仅移交到第二台",
            status = MessageStatus.Complete, createdAtEpochMs = 100,
        ))
        val vm = createViewModel(container)
        advanceUntilIdle()
        vm.openChat(session.id)
        advanceUntilIdle()
        vm.startDraftHandoff(session.id)
        vm.toggleDraftHandoffMessage("m1")
        vm.openDraftHandoffPreview()
        vm.setDraftHandoffTargetType(RemoteDraftTargetType.Existing)
        advanceUntilIdle()
        vm.setDraftHandoffTargetSession("shared")
        vm.setDraftHandoffDevice(second.id)
        advanceUntilIdle()
        assertNull(vm.state.value.draftHandoff.targetSessionId)
        vm.setDraftHandoffTargetSession("shared")
        gateway.devices.value = listOf(second, first)
        advanceUntilIdle()
        assertEquals(second.id, vm.state.value.draftHandoff.targetDeviceId)
        gateway.devices.value = listOf(first)
        advanceUntilIdle()
        vm.openDraftHandoffPreview()
        vm.sendDraftHandoff()
        advanceUntilIdle()
        assertEquals(second.id, vm.state.value.draftHandoff.targetDeviceId)
        assertTrue(vm.state.value.draftHandoff.availableSessions.isEmpty())
        assertTrue(gateway.draftTargets.isEmpty())
        gateway.devices.value = listOf(first, second)
        advanceUntilIdle()
        assertTrue(gateway.draftTargets.isEmpty())
        vm.sendDraftHandoff()
        advanceUntilIdle()
        val target = gateway.draftTargets.single()
        assertEquals(second.id, target.first)
        assertEquals("shared", target.second)
    }

    private fun reasoningCatalog(level: String?, supported: Boolean = true): RemoteSessionModelCatalog {
        val model = LlmModel(
            id = "provider/chat", modelId = "chat", name = "Chat", providerName = "Provider",
            reasoning = true, reasoningLevels = listOf("low", "medium", "high"), defaultReasoningLevel = "medium",
        )
        return RemoteSessionModelCatalog(
            currentModelId = model.id,
            models = listOf(model.copy(id = "other/chat", providerName = "Other"), model),
            currentReasoningLevel = level,
            supportsReasoningSelection = supported,
        )
    }

    @Test
    fun desktopReasoningUsesTheCurrentModelKeyAndReflectsTheConfirmedLevelAndReset() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val app = container(gateway)
        val session = app.sessionStore.createSession(
            origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-1", remoteSessionId = "existing",
        )
        gateway.modelCatalogs[session.id] = CompletableDeferred(reasoningCatalog("low"))
        app.preferences.setReasoningLevel(null, "provider/chat", "medium")
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop, deviceId = session.remoteDeviceId)
        advanceUntilIdle()
        vm.setModelPicker(true)
        advanceUntilIdle()
        fun current() = vm.state.value.desktopModels.single { it.id == vm.state.value.desktopSelectedModelId }
        assertTrue(vm.state.value.desktopReasoningSupported)
        assertEquals("provider/chat", current().id)
        assertEquals("low", current().selectedReasoningLevel)
        assertNull(vm.state.value.desktopModels.single { it.id == "other/chat" }.selectedReasoningLevel)

        vm.selectReasoningLevel(vm.state.value.desktopModels.single { it.id == "other/chat" }, "high")
        vm.selectReasoningLevel(current(), "unsupported")
        runCurrent()
        assertTrue(gateway.reasoningCalls.isEmpty())
        vm.selectReasoningLevel(current(), "high")
        runCurrent()
        assertTrue(vm.state.value.reasoningSaving)
        assertEquals("low", current().selectedReasoningLevel)
        val selection = gateway.reasoningCalls.single()
        assertEquals(session.id, selection.localSessionId)
        assertEquals("existing", selection.remoteSessionId)
        assertEquals("provider/chat", selection.modelKey)
        assertEquals("high", selection.level)
        selection.receipt.complete(reasoningCatalog("high"))
        advanceUntilIdle()
        assertFalse(vm.state.value.reasoningSaving)
        assertEquals("high", current().selectedReasoningLevel)
        assertNull(vm.state.value.desktopModels.single { it.id == "other/chat" }.selectedReasoningLevel)
        assertEquals("medium", app.preferences.reasoningLevel(null, "provider/chat"))

        vm.setModelPicker(true)
        advanceUntilIdle()
        vm.selectReasoningLevel(current(), null)
        runCurrent()
        assertEquals(2, gateway.reasoningCalls.size)
        val reset = gateway.reasoningCalls.last()
        assertEquals("provider/chat", reset.modelKey)
        assertNull(reset.level)
        reset.receipt.complete(reasoningCatalog("medium"))
        advanceUntilIdle()
        assertEquals("medium", current().selectedReasoningLevel)
        assertNull(vm.state.value.modelPickerNotice)
        assertEquals("medium", app.preferences.reasoningLevel(null, "provider/chat"))
        assertNull(vm.state.value.chatError)
        assertTrue(gateway.streamCalls.isEmpty())
    }

    @Test
    fun olderDesktopWithReasoningMetadataCannotChangeEffortOrInheritAnotherSessionsSelection() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        gateway.devices.value += gateway.devices.value.single().copy(id = "desktop-2")
        val app = container(gateway)
        val modern = app.sessionStore.createSession(
            origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-1", remoteSessionId = "shared",
        )
        val legacy = app.sessionStore.createSession(
            origin = ConversationOrigin.Desktop, remoteDeviceId = "desktop-2", remoteSessionId = "shared",
        )
        gateway.modelCatalogs[modern.id] = CompletableDeferred(reasoningCatalog("high"))
        gateway.modelCatalogs[legacy.id] = CompletableDeferred(reasoningCatalog(null, supported = false))
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.openChat(modern.id, ChatSurface.Desktop, deviceId = modern.remoteDeviceId)
        advanceUntilIdle()
        assertTrue(vm.state.value.desktopReasoningSupported)
        vm.openChat(legacy.id, ChatSurface.Desktop, deviceId = legacy.remoteDeviceId)
        advanceUntilIdle()
        assertFalse(vm.state.value.desktopReasoningSupported)
        val model = vm.state.value.desktopModels.single { it.id == "provider/chat" }
        assertTrue("high" in model.reasoningLevels)
        assertNull(model.selectedReasoningLevel)
        vm.selectReasoningLevel(model, "high")
        advanceUntilIdle()
        assertTrue(gateway.reasoningCalls.isEmpty())
        assertNull(app.preferences.reasoningLevel(null, model.id))
        assertNull(vm.state.value.desktopModels.single { it.id == model.id }.selectedReasoningLevel)
    }

    @Test
    fun lateReasoningSelectionCannotReplaceAnotherComputersLevel() = runTest(dispatcher) {
        checkLateReasoningReceipt { it.complete(reasoningCatalog("high")) }
    }

    @Test
    fun lateReasoningFailureCannotShowAnErrorOnAnotherComputer() = runTest(dispatcher) {
        checkLateReasoningReceipt { it.completeExceptionally(RemoteConversationException("电脑已断开")) }
    }

    private suspend fun TestScope.checkLateReasoningReceipt(
        finish: (CompletableDeferred<RemoteSessionModelCatalog>) -> Unit,
    ) {
        val gateway = FakeRemoteConversationGateway()
        gateway.devices.value += gateway.devices.value.single().copy(id = "desktop-2")
        val app = container(gateway)
        suspend fun desktop(id: String, level: String) = app.sessionStore.createSession(
            origin = ConversationOrigin.Desktop, remoteDeviceId = id, remoteSessionId = "shared",
        ).also { gateway.modelCatalogs[it.id] = CompletableDeferred(reasoningCatalog(level)) }
        val first = desktop("desktop-1", "low")
        val second = desktop("desktop-2", "medium")
        val vm = createViewModel(app)
        advanceUntilIdle()
        vm.openChat(first.id, ChatSurface.Desktop, deviceId = first.remoteDeviceId)
        advanceUntilIdle()
        vm.selectReasoningLevel(vm.state.value.desktopModels.single { it.id == "provider/chat" }, "high")
        runCurrent()
        val pending = gateway.reasoningCalls.single()
        assertEquals(first.id, pending.localSessionId)
        assertEquals("shared", pending.remoteSessionId)
        vm.openChat(second.id, ChatSurface.Desktop, deviceId = second.remoteDeviceId)
        advanceUntilIdle()
        vm.setModelPicker(true)
        advanceUntilIdle()
        val secondModel = vm.state.value.desktopModels.single { it.id == "provider/chat" }
        assertEquals("medium", secondModel.selectedReasoningLevel)
        assertFalse(vm.state.value.reasoningSaving)
        vm.selectReasoningLevel(secondModel, "low")
        runCurrent()
        val secondCall = gateway.reasoningCalls.single { it.localSessionId == second.id }
        assertTrue(vm.state.value.reasoningSaving)
        finish(pending.receipt)
        advanceUntilIdle()

        val state = vm.state.value
        assertEquals(second.id, state.currentSessionId)
        assertEquals("provider/chat", state.desktopSelectedModelId)
        assertEquals("medium", state.desktopModels.single { it.id == "provider/chat" }.selectedReasoningLevel)
        assertTrue(state.desktopReasoningSupported)
        assertTrue(state.modelPickerOpen)
        assertTrue(state.reasoningSaving)
        assertNull(state.modelPickerNotice)
        assertNull(state.chatError)
        assertNull(state.remoteError)
        secondCall.receipt.complete(reasoningCatalog("low"))
        advanceUntilIdle()
        assertFalse(vm.state.value.reasoningSaving)
        assertEquals("low", vm.state.value.desktopModels.single { it.id == "provider/chat" }.selectedReasoningLevel)
    }

    @Test
    fun delayedModelCatalogCannotReplaceAnotherComputersCurrentModel() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val container = container(gateway)
        suspend fun desktop(id: String) = container.sessionStore.createSession(
            origin = ConversationOrigin.Desktop, remoteDeviceId = id, remoteSessionId = "shared",
        )
        val first = desktop("desktop-1")
        val second = desktop("desktop-2")
        fun catalog(id: String) = RemoteSessionModelCatalog(
            currentModelId = id,
            models = listOf(LlmModel(id = id, modelId = id, name = id, providerName = "Provider")),
        )
        val vm = createViewModel(container)
        advanceUntilIdle()
        val delayed = CompletableDeferred<RemoteSessionModelCatalog>()
        gateway.modelCatalogs[first.id] = delayed
        gateway.modelCatalogs[second.id] = CompletableDeferred(catalog("second"))
        vm.openChat(first.id, ChatSurface.Desktop, deviceId = first.remoteDeviceId)
        advanceUntilIdle()
        assertTrue(vm.state.value.desktopCatalogLoading)
        vm.openChat(second.id, ChatSurface.Desktop, deviceId = second.remoteDeviceId)
        advanceUntilIdle()
        assertEquals("second", vm.state.value.desktopSelectedModelId)
        delayed.complete(catalog("first"))
        advanceUntilIdle()
        assertEquals("second", vm.state.value.desktopSelectedModelId)
        assertEquals("second", vm.state.value.desktopModels.single().id)
        assertEquals("first", container.sessionStore.getSession(first.id)?.modelId)
        assertFalse(vm.state.value.desktopCatalogLoading)
    }

    @Test fun onlineToolboxErrorSurvivesAnotherDesktopGoingOfflineAndCanRetry() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val first = gateway.devices.value.single()
        val second = first.copy(id = "desktop-2")
        gateway.devices.value = listOf(first, second)
        val vm = createViewModel(container(gateway))
        advanceUntilIdle()
        vm.openDeviceCapabilities(first.id)
        val failure = "暂时无法读取能力目录，请刷新重试"
        gateway.firstToolboxWait = CompletableDeferred<Unit>().apply {
            completeExceptionally(RemoteConversationException(failure))
        }
        vm.refreshToolbox(first.id)
        advanceUntilIdle()
        gateway.devices.value = listOf(first, second.copy(status = DeviceStatus.Offline))
        advanceUntilIdle()
        assertEquals(DeviceStatus.Online, vm.state.value.devices.single { it.id == first.id }.status)
        assertEquals(failure, vm.state.value.toolboxError)
        assertFalse(vm.state.value.toolboxLoading)
        assertNull(vm.state.value.remoteError)
        gateway.firstToolboxWait = null
        vm.refreshToolbox(first.id)
        advanceUntilIdle()
        assertEquals(first.id, vm.state.value.toolboxAbilities.single().slug)
        assertNull(vm.state.value.toolboxError)
        assertEquals(AppRoute.DeviceCapabilities(first.id), vm.state.value.route)
    }

    @Test
    fun toolboxFollowsItsOwnDesktopThroughReconnectWithoutRepeatingAnInstall() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val first = gateway.devices.value.single()
        val other = first.copy(id = "desktop-2")
        gateway.devices.value = listOf(first, other)
        val vm = createViewModel(container(gateway))
        advanceUntilIdle()
        vm.openDeviceCapabilities(first.id)
        vm.refreshToolbox(first.id)
        advanceUntilIdle()
        val original = vm.state.value.toolboxAbilities.single()
        gateway.firstToolboxWait = CompletableDeferred()
        vm.installToolboxAbility(first.id, original)
        runCurrent()
        gateway.devices.value = listOf(first.copy(status = DeviceStatus.Connecting), other)
        runCurrent()
        assertFalse(vm.state.value.toolboxLoading)
        assertTrue(vm.state.value.toolboxAbilities.isEmpty())
        gateway.devices.value = listOf(other)
        gateway.firstToolboxWait?.complete(Unit)
        advanceUntilIdle()
        assertTrue(vm.state.value.toolboxAbilities.isEmpty())
        gateway.devices.value = listOf(other, first)
        advanceUntilIdle()
        assertEquals(original, vm.state.value.toolboxAbilities.single())
        assertNull(vm.state.value.toolboxError)
        assertEquals(listOf(first.id to original.slug), gateway.installTargets)
    }

    @Test
    fun taskCenterRepopulatesAfterOfflineStartupAndTracksLostConnections() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val pc = gateway.devices.value.single()
        gateway.devices.value = emptyList()
        gateway.desktopSessions = listOf(RemoteDesktopSessionSummary("one", "任务", 1000))
        val vm = createViewModel(container(gateway))
        advanceUntilIdle()
        vm.openTaskCenter()
        advanceUntilIdle()
        gateway.devices.value = listOf(pc.copy(status = DeviceStatus.Connecting))
        advanceUntilIdle()
        assertNull(vm.state.value.desktopSessionsError)
        assertTrue(vm.state.value.desktopSessionsLoading)
        gateway.devices.value = listOf(pc)
        advanceUntilIdle()
        assertNull(vm.state.value.desktopSessionsError)
        assertFalse(vm.state.value.desktopSessionsLoading)
        assertEquals(pc.id, vm.state.value.remoteDesktopSessions.single().deviceId)
        gateway.devices.value = emptyList()
        advanceUntilIdle()
        assertTrue(vm.state.value.remoteDesktopSessions.isEmpty())
        assertFalse(vm.state.value.desktopSessionsLoading)
    }

    @Test
    fun lateToolboxAndStaleInstallCannotCrossComputers() = runTest(dispatcher) {
        val gateway = FakeRemoteConversationGateway()
        val first = gateway.devices.value.single()
        val second = first.copy(id = "desktop-2")
        gateway.devices.value = listOf(first, second)
        val vm = createViewModel(container(gateway))
        advanceUntilIdle()
        vm.openDeviceCapabilities(first.id)
        vm.refreshToolbox(first.id)
        advanceUntilIdle()
        val firstAbility = vm.state.value.toolboxAbilities.single()
        gateway.firstToolboxWait = CompletableDeferred()
        vm.refreshToolbox(first.id)
        runCurrent()
        vm.openDeviceCapabilities(second.id)
        vm.refreshToolbox(second.id)
        assertTrue(vm.state.value.toolboxAbilities.isEmpty())
        advanceUntilIdle()
        gateway.firstToolboxWait?.complete(Unit)
        advanceUntilIdle()
        val secondAbility = vm.state.value.toolboxAbilities.single()
        assertEquals(second.id, secondAbility.slug)
        vm.installToolboxAbility(first.id, firstAbility)
        vm.installToolboxAbility(second.id, firstAbility)
        vm.installToolboxAbility(second.id, secondAbility)
        advanceUntilIdle()
        assertEquals(listOf(second.id to secondAbility.slug), gateway.installTargets)
    }

    private fun pairingQr(
        lanHost: String = "192.0.2.10",
        bootstrap: String? = PAIRING_BOOTSTRAP,
        fingerprint: String = "a".repeat(64),
        relay: String = "relay.example",
        id: String = "pairing_0123456789abcdefghijklmno",
    ): String = "agent567://pair?relay=https%3A%2F%2F$relay&pairingId=$id&lan=https%3A%2F%2F$lanHost%3A9443&lanFingerprint=$fingerprint" +
        (bootstrap?.let { "&bootstrap=$it" } ?: "")

    private fun container(
        gateway: RemoteConversationGateway,
        preferences: AppPreferences = AppPreferences(MapSettings()),
        store: SessionStore = SettingsSessionStore(MapSettings(), dispatcher),
    ) =
        AppContainer(
            preferences = preferences.withTestLogin(),
            tokenStore = InMemoryTokenStore(),
            sessionStore = store,
            remoteConversationGateway = gateway,
        )
}

private const val PAIRING_BOOTSTRAP = "secret_0123456789abcdefghijklmnopqrstuvwxyz"
private const val LEGACY_PAIRING_ID = "legacy_pairing_0123456789abcdefghijklmnopqrstuvwxyz"
private const val LEGACY_RESUME = "legacy_resume_0123456789abcdefghijklmnopqrstuvwxyz"

private data class StreamCall(
    val deviceId: String,
    val remoteSessionId: String?,
    val messages: List<ChatMessage>,
    val retryPreviousTurn: Boolean,
)

private class ReasoningCall(
    val localSessionId: String,
    val remoteSessionId: String,
    val modelKey: String,
    val level: String?,
) {
    val receipt = CompletableDeferred<RemoteSessionModelCatalog>()
}

private class FakeRemoteConversationGateway : RemoteConversationGateway {
    override val devices =
        MutableStateFlow(
            listOf(
                DesktopDevice(
                    id = "desktop-1",
                    name = "DEV-PC",
                    osLabel = "Windows 11",
                    host = "fake-relay",
                    status = DeviceStatus.Online,
                    channel = ConnectChannel.Remote,
                ),
            ),
        )
    val streamCalls = mutableListOf<StreamCall>()
    val recoverCalls = mutableListOf<RecoverCall>()
    val respondCalls = mutableListOf<RespondCall>()
    val questions = mutableMapOf<String, kotlinx.coroutines.flow.MutableSharedFlow<DesktopQuestionUpdate>>()
    override fun observeDesktopQuestions(localSessionId: String, remoteSessionId: String) =
        questions.getOrPut(localSessionId) { kotlinx.coroutines.flow.MutableSharedFlow() }
    val aborted = mutableListOf<String>()
    var streamEvents: List<ChatStreamEvent> =
        listOf(
            ChatStreamEvent.Delta("桌面端"),
            ChatStreamEvent.Delta("回复"),
            ChatStreamEvent.Done,
        )
    var streamCompletion: CompletableDeferred<Unit>? = null
    var pendingConnection: CompletableDeferred<Boolean>? = null
    var connectResults: List<Boolean> = emptyList()
    var connectCalls = 0
    val connectTargets = mutableListOf<String>()
    var desktopHistory: List<RemoteDesktopHistoryMessage> = emptyList()
    var pendingDesktopHistory: CompletableDeferred<List<RemoteDesktopHistoryMessage>>? = null
    var desktopSessions: List<RemoteDesktopSessionSummary> = emptyList()
    val deletions = mutableListOf<Pair<String, String>>()
    var deletionFails = false
    var recoveryEvents: List<ChatStreamEvent> = emptyList()
    var recoveryError: Throwable? = null
    val draftTargets = mutableListOf<Pair<String, String?>>()
    val installTargets = mutableListOf<Pair<String, String>>()
    var firstToolboxWait: CompletableDeferred<Unit>? = null
    val modelCatalogs = mutableMapOf<String, CompletableDeferred<RemoteSessionModelCatalog>>()
    val reasoningCalls = mutableListOf<ReasoningCall>()

    override suspend fun readDesktopSessionModels(localSessionId: String, remoteSessionId: String) =
        modelCatalogs[localSessionId]?.await()

    override suspend fun selectDesktopReasoning(
        localSessionId: String,
        remoteSessionId: String,
        modelKey: String,
        reasoningLevel: String?,
    ): RemoteSessionModelCatalog {
        val call = ReasoningCall(localSessionId, remoteSessionId, modelKey, reasoningLevel)
        reasoningCalls += call
        // The desktop may have applied the change even if the user has already left this chat.
        val catalog = withContext(NonCancellable) { call.receipt.await() }
        modelCatalogs[localSessionId] = CompletableDeferred(catalog)
        return catalog
    }

    override suspend fun supportsDesktopDraftAppend(deviceId: String) = true

    override suspend fun appendDesktopDraft(
        deviceId: String,
        idempotencyKey: String,
        targetType: RemoteDraftTargetType,
        remoteSessionId: String?,
        text: String,
    ): RemoteDesktopDraftAppendResult {
        draftTargets += deviceId to remoteSessionId
        return RemoteDesktopDraftAppendResult(true, false, targetType, remoteSessionId, text.length)
    }

    override suspend fun readDesktopToolbox(deviceId: String): List<RemoteToolboxAbility> {
        if (deviceId == "desktop-1") firstToolboxWait?.await()
        return listOf(RemoteToolboxAbility(deviceId, "skill", deviceId, "", "1", "", "", emptyList(), true, false))
    }

    override suspend fun installDesktopToolboxAbility(deviceId: String, type: String, slug: String): Boolean {
        installTargets += deviceId to slug
        return true
    }

    override suspend fun deleteDesktopSession(deviceId: String, remoteSessionId: String): Boolean {
        deletions += deviceId to remoteSessionId
        if (deletionFails) throw RemoteConversationException("Computer is offline")
        return true
    }

    val emptySessionDeleteCalls = mutableListOf<String>()

    override suspend fun connect(target: String): Boolean {
        connectTargets += target
        connectCalls += 1
        return pendingConnection?.await() ?: connectResults.getOrNull(connectCalls - 1) ?: true
    }

    override suspend fun disconnect(deviceId: String) {
        devices.value = emptyList()
    }

    override suspend fun listDesktopSessions(deviceId: String): List<RemoteDesktopSessionSummary> = desktopSessions

    override suspend fun deleteEmptyDesktopSession(deviceId: String, remoteSessionId: String): Boolean {
        emptySessionDeleteCalls += remoteSessionId
        return true
    }

    override suspend fun createDesktopSession(
        localSessionId: String,
        deviceId: String,
    ): Pair<String, RemoteSessionModelCatalog> =
        "remote-$localSessionId" to
            RemoteSessionModelCatalog(
                currentModelId = null,
                models = listOf(
                    LlmModel(
                        id = "provider/model",
                        modelId = "model",
                        name = "Model",
                        providerName = "Provider",
                    ),
                ),
            )

    override suspend fun readDesktopSessionHistory(
        localSessionId: String,
        remoteSessionId: String,
    ): List<RemoteDesktopHistoryMessage> = pendingDesktopHistory?.await() ?: desktopHistory

    override fun stream(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        messages: List<ChatMessage>,
        retryPreviousTurn: Boolean,
    ): Flow<ChatStreamEvent> =
        flow {
            streamCalls += StreamCall(deviceId, remoteSessionId, messages, retryPreviousTurn)
            for (event in streamEvents) emit(event)
            streamCompletion?.await()
        }

    override fun resolvedRemoteSessionId(localSessionId: String): String? = "remote-$localSessionId"

    override fun recoverRemoteTurn(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        turnId: String,
    ): Flow<ChatStreamEvent> = flow {
        recoverCalls += RecoverCall(deviceId, remoteSessionId, turnId)
        recoveryError?.let { throw it }
        recoveryEvents.forEach { emit(it) }
    }

    override suspend fun abort(localSessionId: String, deviceId: String, remoteSessionId: String?) {
        aborted += deviceId
    }

    override suspend fun respond(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        requestId: String,
        answers: List<Pair<String, List<String>>>,
        cancelled: Boolean,
    ) {
        respondCalls += RespondCall(requestId, remoteSessionId, answers)
        streamCompletion?.complete(Unit)
    }
}

private data class RespondCall(
    val requestId: String,
    val remoteSessionId: String?,
    val answers: List<Pair<String, List<String>>>,
)

private data class RecoverCall(
    val deviceId: String,
    val remoteSessionId: String?,
    val turnId: String,
)
