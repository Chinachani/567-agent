package org.agent567.android.ui

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.agent567.android.app.AppContainer
import org.agent567.android.app.AppPreferences
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.model.ChatMessage
import org.agent567.android.core.model.ChatRole
import org.agent567.android.core.model.ChatStreamEvent
import org.agent567.android.core.model.LlmModel
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.domain.conversation.RemoteConversationException
import org.agent567.android.domain.conversation.RemoteConversationGateway
import org.agent567.android.domain.conversation.RemoteDesktopHistoryMessage
import org.agent567.android.domain.conversation.RemoteDesktopSessionSummary
import org.agent567.android.domain.conversation.RemotePromptFileAttachment
import org.agent567.android.domain.conversation.RemoteSessionModelCatalog
import org.agent567.android.domain.conversation.RemoteTurnUnresolvedException
import org.agent567.android.domain.device.ConnectChannel
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.error.UiErrorAction
import org.agent567.android.domain.session.ConversationOrigin
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.PendingRemoteTurn
import org.agent567.android.domain.session.ToolTrace
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.ChatSurface
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class AppViewModelRemoteTurnRecoveryTest : AppViewModelTestFixture() {
    @Test
    fun completedRecoveryPersistsFinalMessageEvenAfterRestartReconcilesRowAsAborted() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val initialStore = SettingsSessionStore(settings, dispatcher)
            val session = initialStore.createSession(
                title = "重启续接",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-1",
            )
            val pending = PendingRemoteTurn("turn-complete", "desktop-1", "remote-1", "a1", 2L)
            initialStore.updateSession(session.copy(pendingRemoteTurn = pending))
            initialStore.upsertMessage(LocalMessage("u1", session.id, ChatRole.User, "继续构建", MessageStatus.Complete, 1L))
            initialStore.upsertMessage(LocalMessage("a1", session.id, ChatRole.Assistant, "", MessageStatus.Streaming, 2L))

            // Recreate store to mimic process restart where Streaming rows reconcile to Aborted.
            val restartedStore = SettingsSessionStore(settings, dispatcher)
            assertEquals(MessageStatus.Aborted, restartedStore.getMessages(session.id).last().status)

            val gateway = RecoveryGateway().apply {
                recoverHandler = {
                    listOf(
                        ChatStreamEvent.Snapshot(
                            text = "已全部恢复完毕",
                            tools = emptyList(),
                            input = null,
                            state = "completed",
                            usage = null,
                        ),
                        ChatStreamEvent.State("completed"),
                        ChatStreamEvent.Done,
                    )
                }
            }
            val vm = createViewModel(container(settings, restartedStore, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            val diskStore = SettingsSessionStore(settings, dispatcher)
            val recoveredMsg = diskStore.getMessages(session.id).single { it.id == "a1" }
            assertEquals(MessageStatus.Complete, recoveredMsg.status)
            assertEquals("已全部恢复完毕", recoveredMsg.content)
            assertNull(diskStore.getSession(session.id)?.pendingRemoteTurn)
            assertTrue(gateway.streamCalls.isEmpty())
        }


    @Test
    fun openingUncachedDesktopHistoryRetainsToolOnlyRowsAndSummary() = runTest(dispatcher) {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings, dispatcher)
        val session = store.createSession(title = "历史", origin = ConversationOrigin.Desktop,
            remoteDeviceId = "desktop-1", remoteSessionId = "remote-1")
        val gateway = RecoveryGateway().apply {
            history = listOf(
                RemoteDesktopHistoryMessage("u", ChatRole.User, "读取", 1L),
                RemoteDesktopHistoryMessage("a", ChatRole.Assistant, "", 2L,
                    thinking = "公开摘要",
                    tools = listOf(ChatStreamEvent.Tool("completed", "call", "read_file", result = "结果"))),
            )
        }
        val vm = createViewModel(container(settings, store, gateway))
        advanceUntilIdle()
        vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
        advanceUntilIdle()
        val rows = SettingsSessionStore(settings, dispatcher).getMessages(session.id)
        assertEquals(2, rows.size)
        assertEquals("", rows.last().content)
        assertEquals("公开摘要", rows.last().thinking)
        assertEquals("call", rows.last().toolEvents.single().toolCallId)
        assertEquals("结果", rows.last().toolEvents.single().result)
        assertTrue(rows.last().hasVisualContent)
    }

    @Test
    fun desktopExecutionErrorDuringRecoveryClearsPendingTurnWithoutShowingUnconfirmedError() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "桌面报错",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-1",
            )
            store.updateSession(
                session.copy(pendingRemoteTurn = PendingRemoteTurn("turn-err", "desktop-1", "remote-1", "a1", 2L)),
            )
            store.upsertMessage(LocalMessage("u1", session.id, ChatRole.User, "运行测试", MessageStatus.Complete, 1L))
            store.upsertMessage(LocalMessage("a1", session.id, ChatRole.Assistant, "", MessageStatus.Aborted, 2L))

            val gateway = RecoveryGateway().apply {
                recoverHandler = {
                    listOf(
                        ChatStreamEvent.Snapshot("部分输出", emptyList(), null, "error", null),
                        ChatStreamEvent.State("error", detail = "模型配额不足"),
                    )
                }
            }
            val vm = createViewModel(container(settings, store, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            assertNull(store.getSession(session.id)?.pendingRemoteTurn)
            assertEquals("桌面执行失败", vm.state.value.chatError?.title)
            assertEquals(UiErrorAction.Retry, vm.state.value.chatError?.action)
            assertEquals(MessageStatus.Error, store.getMessages(session.id).single { it.id == "a1" }.status)
        }

    @Test
    fun missingReceiptKeepsOriginalTurnAndLegacyMarkerOnlyAllowsReadOnlyRecovery() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "回执未知",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-1",
            )
            val user = LocalMessage("u1", session.id, ChatRole.User, "执行任务", MessageStatus.Complete, 1L)
            val assistant = LocalMessage("a1", session.id, ChatRole.Assistant, "已收到部分回复", MessageStatus.Aborted, 2L)
            store.upsertMessage(user)
            store.upsertMessage(assistant)
            val pending = PendingRemoteTurn("turn-1", "desktop-1", "remote-1", "a1", 2L)
            store.updateSession(session.copy(pendingRemoteTurn = pending))
            val sessionIndex = "agent567.session.index"
            settings.putString(sessionIndex, settings.getString(sessionIndex, "").replace(
                "\"turnId\":\"turn-1\"",
                "\"turnId\":\"turn-1\",\"confirmedNotReceived\":true,\"retryPreviousTurn\":true",
            ))

            val restartedStore = SettingsSessionStore(settings, dispatcher)
            val gateway = RecoveryGateway().apply { recoverError = RemoteTurnUnresolvedException() }
            val vm = createViewModel(container(settings, restartedStore, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            assertEquals(1, gateway.recoverCalls.size)
            assertEquals(Str.remoteTurnUnconfirmedTitle, vm.state.value.chatError?.title)
            assertEquals(UiErrorAction.ResumeRemoteTurn, vm.state.value.chatError?.action)
            vm.retryLastError("a1")
            advanceUntilIdle()
            vm.handleErrorAction(assertNotNull(vm.state.value.chatError).action)
            advanceUntilIdle()

            assertTrue(gateway.recoverCalls.all { it.turnId == pending.turnId })
            assertEquals(3, gateway.recoverCalls.size)
            assertTrue(gateway.streamCalls.isEmpty())
            assertTrue(gateway.historyCalls.isEmpty())
            assertEquals(listOf(user, assistant), restartedStore.getMessages(session.id))
            assertEquals(pending.turnId, restartedStore.getSession(session.id)?.pendingRemoteTurn?.turnId)
        }

    @Test
    fun idlessRecoveryPersistsAnAcceptedSessionMappingWithoutReadingHistoryOrResending() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "会话身份未知",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionCreatedOnMobile = true,
            )
            val pending = PendingRemoteTurn("turn-unknown-session", "desktop-1", null, "a1", 2L)
            store.upsertMessage(LocalMessage("u1", session.id, ChatRole.User, "执行任务", MessageStatus.Complete, 1L))
            store.upsertMessage(LocalMessage("a1", session.id, ChatRole.Assistant, "", MessageStatus.Aborted, 2L))
            store.updateSession(session.copy(pendingRemoteTurn = pending))
            val gateway = RecoveryGateway().apply {
                resolvedRemoteId = null
                recoverError = RemoteTurnUnresolvedException()
            }
            val vm = createViewModel(container(settings, store, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            assertEquals(UiErrorAction.ResumeRemoteTurn, vm.state.value.chatError?.action)
            vm.handleErrorAction(assertNotNull(vm.state.value.chatError).action)
            advanceUntilIdle()

            assertEquals(UiErrorAction.ResumeRemoteTurn, vm.state.value.chatError?.action)
            assertEquals(pending, store.getSession(session.id)?.pendingRemoteTurn)
            assertNull(store.getSession(session.id)?.remoteSessionId)
            assertTrue(gateway.createdSessions.isEmpty())
            assertEquals(listOf(null, null), gateway.recoverCalls.map { it.remoteSessionId })

            gateway.recoverError = RemoteTurnUnresolvedException(accepted = true, remoteSessionId = "remote-admitted")
            vm.handleErrorAction(assertNotNull(vm.state.value.chatError).action)
            advanceUntilIdle()
            assertEquals(Str.remoteTurnAcceptedTitle, vm.state.value.chatError?.title)
            val persisted = SettingsSessionStore(settings, dispatcher).getSession(session.id)
            assertEquals("remote-admitted", persisted?.remoteSessionId)
            assertEquals(pending.copy(remoteSessionId = "remote-admitted"), persisted?.pendingRemoteTurn)

            vm.handleErrorAction(assertNotNull(vm.state.value.chatError).action)
            advanceUntilIdle()
            assertEquals(listOf(null, null, null, "remote-admitted"), gateway.recoverCalls.map { it.remoteSessionId })
            assertTrue(gateway.historyCalls.isEmpty())
            assertTrue(gateway.streamCalls.isEmpty())
        }

    @Test
    fun reconnectAndManualRecoveryOnlyReadTheOriginalTurn() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "重连恢复",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-1",
            )
            store.upsertMessage(LocalMessage("u1", session.id, ChatRole.User, "执行重连", MessageStatus.Complete, 1L))
            store.upsertMessage(LocalMessage("a1", session.id, ChatRole.Assistant, "", MessageStatus.Aborted, 2L))
            store.updateSession(
                session.copy(pendingRemoteTurn = PendingRemoteTurn("turn-net", "desktop-1", "remote-1", "a1", 2L)),
            )

            val gateway = RecoveryGateway().apply {
                devices.value = listOf(DesktopDevice("desktop-1", "Desk", "Linux", "host", DeviceStatus.Offline, ConnectChannel.Lan))
                recoverError = RemoteConversationException("等待桌面连接超时")
            }
            val vm = createViewModel(container(settings, store, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            assertEquals(UiErrorAction.ResumeRemoteTurn, vm.state.value.chatError?.action)

            // Reconnect resumes automatically without manual resend.
            gateway.recoverError = null
            gateway.recoverHandler = {
                listOf(
                    ChatStreamEvent.Snapshot("断线后继续完成", emptyList(), null, "completed", null),
                    ChatStreamEvent.State("completed"),
                    ChatStreamEvent.Done,
                )
            }
            gateway.devices.value = listOf(DesktopDevice("desktop-1", "Desk", "Linux", "host", DeviceStatus.Online, ConnectChannel.Lan))
            advanceUntilIdle()

            assertNull(store.getSession(session.id)?.pendingRemoteTurn)
            assertEquals("断线后继续完成", store.getMessages(session.id).single { it.id == "a1" }.content)

            // A later recovery lookup can miss even after a successful reconnect.
            store.upsertMessage(LocalMessage("u2", session.id, ChatRole.User, "查询回执", MessageStatus.Complete, 3L))
            store.upsertMessage(LocalMessage("a2", session.id, ChatRole.Assistant, "", MessageStatus.Aborted, 4L))
            store.updateSession(
                session.copy(pendingRemoteTurn = PendingRemoteTurn("turn-missing", "desktop-1", "remote-1", "a2", 4L)),
            )
            gateway.recoverHandler = { emptyList() }
            gateway.recoverError = RemoteConversationException("临时超时")
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()
            assertEquals(UiErrorAction.ResumeRemoteTurn, vm.state.value.chatError?.action)

            gateway.recoverError = RemoteTurnUnresolvedException()
            vm.handleErrorAction(UiErrorAction.ResumeRemoteTurn)
            advanceUntilIdle()

            assertEquals("turn-missing", gateway.recoverCalls.last().turnId)
            assertEquals("turn-missing", store.getSession(session.id)?.pendingRemoteTurn?.turnId)
            assertEquals(UiErrorAction.ResumeRemoteTurn, vm.state.value.chatError?.action)
            assertTrue(gateway.streamCalls.isEmpty())
            assertTrue(gateway.historyCalls.isEmpty())

            gateway.recoverError = RemoteTurnUnresolvedException(accepted = true)
            vm.handleErrorAction(assertNotNull(vm.state.value.chatError).action)
            advanceUntilIdle()
            assertEquals(Str.remoteTurnAcceptedTitle, vm.state.value.chatError?.title)
            assertEquals(UiErrorAction.ResumeRemoteTurn, vm.state.value.chatError?.action)
            assertEquals("turn-missing", store.getSession(session.id)?.pendingRemoteTurn?.turnId)
            assertTrue(gateway.streamCalls.isEmpty())
            assertTrue(gateway.historyCalls.isEmpty())

            // The OS can resume the app without any network or device state transitions.
            gateway.recoverError = null
            gateway.recoverHandler = {
                listOf(ChatStreamEvent.Snapshot("后台完成", emptyList(), null, "completed", null, thinking = "恢复摘要"), ChatStreamEvent.Done)
            }
            val attempts = gateway.recoverCalls.size
            vm.recoverConnections()
            vm.recoverConnections()
            advanceUntilIdle()
            assertEquals(attempts + 1, gateway.recoverCalls.size)
            assertEquals("恢复摘要", store.getMessages(session.id).last().thinking)
            assertEquals("turn-missing", gateway.recoverCalls.last().turnId)
            assertNull(store.getSession(session.id)?.pendingRemoteTurn)
            assertTrue(gateway.streamCalls.isEmpty())
        }

    @Test
    fun terminalReceiptUsesHistoryWithoutErasingLocalToolsWhenHistoryIsTemporarilyUnavailable() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "桌面重启",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
            )
            val tool = ToolTrace("completed", "tool-1", "read_file", result = "已读取")
            val pending = PendingRemoteTurn("turn-restart", "desktop-1", null, "a1", 2L)
            store.upsertMessage(LocalMessage("u1", session.id, ChatRole.User, "读取文件", MessageStatus.Complete, 1L))
            store.upsertMessage(LocalMessage(
                "a1", session.id, ChatRole.Assistant,
                "本机已有部分\n\n[恢复内容较长，任务结束后将读取完整记录]",
                MessageStatus.Aborted, 2L, toolEvents = listOf(tool), thinking = "缓存摘要",
            ))
            store.updateSession(session.copy(pendingRemoteTurn = pending))
            val gateway = RecoveryGateway().apply {
                resolvedRemoteId = null
                history = null
                recoverHandler = {
                    listOf(
                        ChatStreamEvent.Snapshot(
                            "", emptyList(), null, "completed", null,
                            truncated = true, historyRequired = true, remoteSessionId = "remote-1",
                        ),
                        ChatStreamEvent.State("completed"),
                        ChatStreamEvent.Done,
                    )
                }
            }
            val vm = createViewModel(container(settings, store, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            assertEquals(listOf("remote-1"), gateway.historyCalls)
            val cached = store.getMessages(session.id).single { it.id == "a1" }
            assertEquals("本机已有部分", cached.content)
            assertEquals(listOf(tool), cached.toolEvents)
            assertEquals(MessageStatus.Complete, cached.status)
            assertEquals(pending.copy(remoteSessionId = "remote-1"), store.getSession(session.id)?.pendingRemoteTurn)
            assertEquals("remote-1", store.getSession(session.id)?.remoteSessionId)
            assertEquals(Str.remoteTurnHistoryUnavailable, vm.state.value.chatError?.title)

            gateway.history = listOf(
                RemoteDesktopHistoryMessage("remote-user", ChatRole.User, "读取文件", 1L),
                RemoteDesktopHistoryMessage("remote-assistant", ChatRole.Assistant, "电脑历史中的完整回复", 5L),
            )
            vm.handleErrorAction(assertNotNull(vm.state.value.chatError).action)
            advanceUntilIdle()

            val finalRows = SettingsSessionStore(settings, dispatcher).getMessages(session.id)
            assertEquals(listOf("desktop-remote-1-remote-user", "desktop-remote-1-remote-assistant"), finalRows.map { it.id })
            assertEquals("电脑历史中的完整回复", finalRows.last().content)
            assertEquals(listOf(tool), finalRows.last().toolEvents)
            assertEquals("缓存摘要", finalRows.last().thinking)
            assertNull(store.getSession(session.id)?.pendingRemoteTurn)
            assertNull(vm.state.value.chatError)
            assertEquals(listOf(pending.turnId, pending.turnId), gateway.recoverCalls.map { it.turnId })
            assertEquals(listOf(null, "remote-1"), gateway.recoverCalls.map { it.remoteSessionId })
            assertEquals(listOf("remote-1", "remote-1"), gateway.historyCalls)
            assertTrue(gateway.streamCalls.isEmpty())
        }

    @Test
    fun liveRecoveryRetainsLocalOutputAcrossRestartUntilDesktopHistoryIncludesTheReply() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "任务中断后恢复",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-1",
            )
            val gateway = RecoveryGateway()
            val vm = createViewModel(container(settings, store, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()
            gateway.historyCalls.clear()
            gateway.streamHandler = {
                listOf(
                    ChatStreamEvent.State("thinking", detail = "公开"),
                    ChatStreamEvent.State("thinking", detail = "摘要"),
                    ChatStreamEvent.Delta("已收到的部分"),
                    ChatStreamEvent.Tool("completed", "tool-1", "read_file", result = "已读取"),
                    ChatStreamEvent.State("reconnecting"),
                    ChatStreamEvent.Snapshot("", emptyList(), null, "aborted", null, truncated = true, historyRequired = true),
                    ChatStreamEvent.State("aborted"),
                )
            }
            vm.onDraftChange("读取文件")
            vm.sendMessage()
            advanceUntilIdle()

            assertEquals(1, gateway.streamCalls.size)
            assertEquals(listOf("remote-1"), gateway.historyCalls)
            val cached = store.getMessages(session.id).single { it.role == ChatRole.Assistant }
            assertEquals("已收到的部分", cached.content)
            assertEquals("公开摘要", cached.thinking)
            assertEquals("tool-1", cached.toolEvents.single().toolCallId)
            assertEquals(MessageStatus.Aborted, cached.status)
            assertNull(store.getSession(session.id)?.pendingRemoteTurn)

            val restartedStore = SettingsSessionStore(settings, dispatcher)
            val restartedVm = createViewModel(container(settings, restartedStore, gateway))
            advanceUntilIdle()
            restartedVm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()
            assertEquals(cached, restartedStore.getMessages(session.id).single { it.role == ChatRole.Assistant })

            val prompt = restartedStore.getMessages(session.id).single { it.role == ChatRole.User }
            gateway.history = listOf(
                RemoteDesktopHistoryMessage("remote-user", ChatRole.User, prompt.content, prompt.createdAtEpochMs),
                RemoteDesktopHistoryMessage("remote-assistant", ChatRole.Assistant, "电脑上的部分回复", cached.createdAtEpochMs),
            )
            restartedVm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()
            val recovered = restartedStore.getMessages(session.id).single { it.role == ChatRole.Assistant }
            assertEquals("desktop-remote-1-remote-assistant", recovered.id)
            assertEquals("电脑上的部分回复", recovered.content)
            assertEquals(MessageStatus.Aborted, recovered.status)
            assertEquals(cached.toolEvents, recovered.toolEvents)
            assertFalse(recovered.awaitingDesktopHistory)
            assertTrue(gateway.recoverCalls.isEmpty())
            assertEquals(1, gateway.streamCalls.size)
        }

    @Test
    fun liveRecoveryLosingAnEarlierTruncatedSnapshotDoesNotReadHistory() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-1",
            )
            val gateway = RecoveryGateway().apply {
                streamHandlerWithEmit = { emit ->
                    emit(ChatStreamEvent.Snapshot("本地已有的片段", emptyList(), null, "running", null, truncated = true))
                    throw RemoteTurnUnresolvedException(accepted = true)
                }
            }
            val vm = createViewModel(container(settings, store, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()
            gateway.historyCalls.clear()

            vm.onDraftChange("运行任务")
            vm.sendMessage()
            advanceUntilIdle()

            assertTrue(gateway.historyCalls.isEmpty())
            val pending = assertNotNull(store.getSession(session.id)?.pendingRemoteTurn)
            assertEquals(gateway.streamCalls.single().remoteTurnId, pending.turnId)
            assertTrue(store.getMessages(session.id).single { it.id == pending.assistantMessageId }.content.startsWith("本地已有的片段"))
            assertEquals(Str.remoteTurnAcceptedTitle, vm.state.value.chatError?.title)
            assertEquals(UiErrorAction.ResumeRemoteTurn, vm.state.value.chatError?.action)
        }

    @Test
    fun mobileCreatedDesktopSessionPersistsResolvedRemoteIdBeforeFailureAndRecovers() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "新会话",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = null,
                remoteSessionCreatedOnMobile = true,
            )
            val gateway = RecoveryGateway().apply {
                resolvedRemoteId = "remote-created-1"
                streamHandler = { throw RemoteConversationException("网络中断") }
                // Ensure resolved id is exposed during stream emission by emitting one delta first
                streamHandlerWithEmit = { emit ->
                    emit(ChatStreamEvent.Delta("前半段"))
                    throw RemoteConversationException("网络中断")
                }
            }
            val vm = createViewModel(container(settings, store, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            vm.onDraftChange("新建任务")
            vm.sendMessage()
            advanceUntilIdle()

            val saved = store.getSession(session.id)
            assertNotNull(saved?.pendingRemoteTurn)
            assertEquals("remote-created-1", saved.remoteSessionId)
            assertEquals("remote-created-1", saved.pendingRemoteTurn.remoteSessionId)
            assertEquals(UiErrorAction.ResumeRemoteTurn, vm.state.value.chatError?.action)

            // Restart and verify recovery runs against resolved remoteSessionId using original turnId.
            val turnId = saved.pendingRemoteTurn.turnId
            val reloadedBeforeRestart = SettingsSessionStore(settings, dispatcher).getSession(session.id)?.pendingRemoteTurn
            assertEquals(turnId, reloadedBeforeRestart?.turnId)
            gateway.recoverHandler = {
                listOf(
                    ChatStreamEvent.Snapshot("完整恢复结果", emptyList(), null, "completed", null),
                    ChatStreamEvent.Done,
                )
            }
            val restartedStore = SettingsSessionStore(settings, dispatcher)
            val vm2 = createViewModel(container(settings, restartedStore, gateway))
            advanceUntilIdle()
            vm2.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            advanceUntilIdle()

            assertEquals("remote-created-1", gateway.recoverCalls.single().remoteSessionId)
            assertEquals(turnId, gateway.recoverCalls.single().turnId)
            assertNull(restartedStore.getSession(session.id)?.pendingRemoteTurn)
        }

    @Test
    fun stopStreamingCancelsActiveRecoveryAndLivePendingTurn() =
        runTest(dispatcher) {
            val settings = MapSettings()
            val store = SettingsSessionStore(settings, dispatcher)
            val session = store.createSession(
                title = "停止恢复",
                origin = ConversationOrigin.Desktop,
                remoteDeviceId = "desktop-1",
                remoteSessionId = "remote-1",
            )
            store.upsertMessage(LocalMessage("u1", session.id, ChatRole.User, "跑长任务", MessageStatus.Complete, 1L))
            store.upsertMessage(LocalMessage("a1", session.id, ChatRole.Assistant, "", MessageStatus.Aborted, 2L))
            store.updateSession(
                session.copy(pendingRemoteTurn = PendingRemoteTurn("turn-stop", "desktop-1", "remote-1", "a1", 2L)),
            )

            val gate = CompletableDeferred<Unit>()
            val gateway = RecoveryGateway().apply {
                recoverWait = gate
            }
            val vm = createViewModel(container(settings, store, gateway))
            advanceUntilIdle()
            vm.openChat(session.id, ChatSurface.Desktop, session.title, "desktop-1")
            runCurrent()
            assertTrue(vm.state.value.isStreaming)

            vm.stopStreaming()
            advanceUntilIdle()

            assertFalse(vm.state.value.isStreaming)
            assertNull(store.getSession(session.id)?.pendingRemoteTurn)
            assertEquals(listOf("desktop-1"), gateway.aborted)
        }

    private fun container(
        settings: MapSettings,
        store: SettingsSessionStore,
        gateway: RecoveryGateway,
    ): AppContainer =
        AppContainer(
            preferences = AppPreferences(settings).withTestLogin(),
            tokenStore = InMemoryTokenStore(),
            sessionStore = store,
            remoteConversationGateway = gateway,
        )
}

private data class RecordedStreamCall(
    val remoteSessionId: String?,
    val retryPreviousTurn: Boolean,
    val promptText: String,
    val remoteTurnId: String?,
)

private data class RecordedRecoverCall(
    val deviceId: String,
    val remoteSessionId: String?,
    val turnId: String,
)

private class RecoveryGateway : RemoteConversationGateway {
    override val devices = MutableStateFlow(
        listOf(DesktopDevice("desktop-1", "Desk", "Linux", "host", DeviceStatus.Online, ConnectChannel.Lan)),
    )
    var resolvedRemoteId: String? = "remote-1"
    var recoverError: Throwable? = null
    var recoverWait: CompletableDeferred<Unit>? = null
    var recoverHandler: (() -> List<ChatStreamEvent>)? = null
    var streamHandler: (() -> List<ChatStreamEvent>)? = null
    var streamHandlerWithEmit: (suspend (suspend (ChatStreamEvent) -> Unit) -> Unit)? = null
    val streamCalls = mutableListOf<RecordedStreamCall>()
    val recoverCalls = mutableListOf<RecordedRecoverCall>()
    val aborted = mutableListOf<String>()
    val createdSessions = mutableListOf<String>()
    val historyCalls = mutableListOf<String>()
    var history: List<RemoteDesktopHistoryMessage>? = emptyList()

    override suspend fun connect(target: String): Boolean = true
    override suspend fun disconnect(deviceId: String) = Unit
    override suspend fun listDesktopSessions(deviceId: String): List<RemoteDesktopSessionSummary> = emptyList()
    override suspend fun deleteEmptyDesktopSession(deviceId: String, remoteSessionId: String): Boolean = true
    override suspend fun deleteDesktopSession(deviceId: String, remoteSessionId: String): Boolean = true
    override suspend fun createDesktopSession(localSessionId: String, deviceId: String): Pair<String, RemoteSessionModelCatalog> {
        createdSessions += localSessionId
        return (resolvedRemoteId ?: "remote-1") to readDesktopSessionModels(localSessionId, resolvedRemoteId ?: "remote-1")
    }

    override suspend fun readDesktopSessionModels(localSessionId: String, remoteSessionId: String): RemoteSessionModelCatalog =
        RemoteSessionModelCatalog(currentModelId = null, models = listOf(LlmModel(id = "p/m", modelId = "m", name = "M", providerName = "P")))

    override suspend fun readDesktopSessionHistory(localSessionId: String, remoteSessionId: String): List<RemoteDesktopHistoryMessage>? {
        historyCalls += remoteSessionId
        return history
    }

    override fun stream(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        messages: List<ChatMessage>,
        retryPreviousTurn: Boolean,
    ): Flow<ChatStreamEvent> = streamWithAttachments(
        localSessionId = localSessionId,
        deviceId = deviceId,
        remoteSessionId = remoteSessionId,
        messages = messages,
        retryPreviousTurn = retryPreviousTurn,
        promptText = messages.lastOrNull()?.textContent.orEmpty(),
        files = emptyList(),
        remoteTurnId = null,
    )

    override fun streamWithAttachments(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        messages: List<ChatMessage>,
        retryPreviousTurn: Boolean,
        promptText: String,
        files: List<RemotePromptFileAttachment>,
        remoteTurnId: String?,
    ): Flow<ChatStreamEvent> = flow {
        streamCalls += RecordedStreamCall(remoteSessionId, retryPreviousTurn, promptText, remoteTurnId)
        val emitFn = streamHandlerWithEmit
        if (emitFn != null) {
            emitFn { event -> emit(event) }
        } else {
            streamHandler?.invoke()?.forEach { emit(it) }
        }
    }

    override fun resolvedRemoteSessionId(localSessionId: String): String? = resolvedRemoteId

    override fun recoverRemoteTurn(
        localSessionId: String,
        deviceId: String,
        remoteSessionId: String?,
        turnId: String,
    ): Flow<ChatStreamEvent> = flow {
        recoverCalls += RecordedRecoverCall(deviceId, remoteSessionId, turnId)
        recoverWait?.await()
        recoverError?.let { throw it }
        recoverHandler?.invoke()?.forEach { emit(it) }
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
    ) = Unit
}
