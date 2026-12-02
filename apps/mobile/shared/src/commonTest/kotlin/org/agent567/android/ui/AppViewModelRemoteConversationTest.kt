package org.agent567.android.ui

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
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
import org.agent567.android.domain.conversation.RemoteDesktopHistoryMessage
import org.agent567.android.domain.conversation.RemoteDesktopSessionSummary
import org.agent567.android.domain.conversation.RemoteSessionModelCatalog
import org.agent567.android.domain.device.ConnectChannel
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.remote.PairingRoute
import org.agent567.android.domain.remote.buildMobileBootstrapTarget
import org.agent567.android.domain.remote.buildMobileResumeTarget
import org.agent567.android.domain.remote.parsePairingInvite
import org.agent567.android.domain.session.ConversationOrigin
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.PendingQuestion
import org.agent567.android.domain.session.PendingRemoteTurn
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.AppRoute
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.navigation.MainTab
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class AppViewModelRemoteConversationTest {
    private val dispatcher = StandardTestDispatcher()

    @BeforeTest
    fun setUp() {
        Dispatchers.setMain(dispatcher)
    }

    @AfterTest
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun desktopConversationStreamsWithoutCloudModelOrPhysicalDevice() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val container = container(gateway)
            val viewModel = AppViewModel(container)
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
            val viewModel = AppViewModel(container)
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
            val viewModel = AppViewModel(container(gateway))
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
            val viewModel = AppViewModel(container)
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
            val viewModel = AppViewModel(container)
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
            val viewModel = AppViewModel(container)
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
            val viewModel = AppViewModel(container)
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
            val viewModel = AppViewModel(container)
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
            val viewModel = AppViewModel(container)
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
                    preferences = AppPreferences(settings),
                    tokenStore = InMemoryTokenStore(),
                    sessionStore = store,
                    remoteConversationGateway = FakeRemoteConversationGateway(),
                )
            val viewModel = AppViewModel(container)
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
                preferences = AppPreferences(settings),
                tokenStore = InMemoryTokenStore(),
                sessionStore = store,
                remoteConversationGateway = gateway,
            )
            val viewModel = AppViewModel(appContainer)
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
            val viewModel = AppViewModel(
                AppContainer(
                    preferences = AppPreferences(settings),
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
            val viewModel = AppViewModel(container)
            advanceUntilIdle()

            viewModel.startDesktopConversation("missing")
            advanceUntilIdle()

            assertTrue(container.sessionStore.sessions.value.isEmpty())
            assertEquals("桌面设备不可用", viewModel.state.value.remoteError?.title)
        }

    @Test
    fun connectedDesktopBackReturnsToMainWithoutLogin() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val viewModel = AppViewModel(container(gateway))
            advanceUntilIdle()

            viewModel.startDesktopConversation("desktop-1")
            advanceUntilIdle()
            gateway.devices.value = emptyList()
            viewModel.navigateBackFromSecondary()

            assertEquals(AppRoute.Main(MainTab.Home), viewModel.state.value.route)
        }

    @Test
    fun systemBackFromDesktopChatReturnsToMain() =
        runTest(dispatcher) {
            val viewModel = AppViewModel(container(FakeRemoteConversationGateway()))
            advanceUntilIdle()
            viewModel.startDesktopConversation("desktop-1")
            advanceUntilIdle()

            viewModel.handleSystemBack()

            assertEquals(AppRoute.Main(MainTab.Home), viewModel.state.value.route)
        }

    @Test
    fun systemBackClosesModelPickerBeforeLeavingChat() =
        runTest(dispatcher) {
            val viewModel = AppViewModel(container(FakeRemoteConversationGateway()))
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
    fun systemBackFromLoginReturnsToWelcome() =
        runTest(dispatcher) {
            val viewModel = AppViewModel(container(FakeRemoteConversationGateway()))
            advanceUntilIdle()
            viewModel.openLogin()

            viewModel.handleSystemBack()

            assertEquals(AppRoute.Welcome, viewModel.state.value.route)
        }

    @Test
    fun skipWelcomeOpensBrowsableMainShellWithoutCreatingLoginState() =
        runTest(dispatcher) {
            val viewModel = AppViewModel(container(FakeRemoteConversationGateway()))
            advanceUntilIdle()

            assertEquals(AppRoute.Welcome, viewModel.state.value.route)
            viewModel.skipWelcome()

            assertEquals(AppRoute.Main(MainTab.Home), viewModel.state.value.route)
            assertTrue(viewModel.state.value.mainAccessGranted)
            assertEquals(null, viewModel.state.value.user)
        }


    @Test
    fun pairingConnectionIsSingleFlightAndSurfacesFailure() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val pendingConnection = CompletableDeferred<Boolean>()
            gateway.pendingConnection = pendingConnection
            val viewModel = AppViewModel(container(gateway))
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
    fun retryingDesktopConnectionClearsPreviousRemoteError() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway().apply {
                connectResults = listOf(false, true)
            }
            val viewModel = AppViewModel(container(gateway))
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
            val viewModel = AppViewModel(container(gateway))
            advanceUntilIdle()

            viewModel.handlePairingInvite("vetta://pair?relay=https%3A%2F%2Frelay.example&pairingId=short")
            advanceUntilIdle()

            assertEquals(0, gateway.connectCalls)
            assertEquals(AppRoute.Welcome, viewModel.state.value.route)
            assertEquals(Str.invalidPairingInvite, viewModel.state.value.remoteError?.title)
            assertEquals(Str.invalidPairingInviteHint, viewModel.state.value.remoteError?.message)
        }

    @Test
    fun validExternalPairingInviteConnectsAndOpensDesktopDetail() =
        runTest(dispatcher) {
            val gateway = FakeRemoteConversationGateway()
            val viewModel = AppViewModel(container(gateway))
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
            val vm = AppViewModel(container(gateway, preferences()))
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
            AppViewModel(container(restartGateway, preferences()))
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
            val vm = AppViewModel(container(gateway, preferences))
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
            val vm = AppViewModel(container(gateway, AppPreferences(settings, secrets)))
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
            val vm = AppViewModel(container(gateway, preferences))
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
        val vm = AppViewModel(container)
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
        val vm = AppViewModel(container)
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
        val vm = AppViewModel(container)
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
        val vm = AppViewModel(container)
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
    ) =
        AppContainer(
            preferences = preferences,
            tokenStore = InMemoryTokenStore(),
            sessionStore = SettingsSessionStore(MapSettings(), dispatcher),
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
    var deletionFails = false
    var recoveryEvents: List<ChatStreamEvent> = emptyList()
    var recoveryError: Throwable? = null

    override suspend fun deleteDesktopSession(deviceId: String, remoteSessionId: String): Boolean {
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
