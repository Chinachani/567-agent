package org.agent567.android.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.runBlocking
import org.agent567.android.AppVersion
import org.agent567.android.app.AppContainer
import org.agent567.android.app.AppPreferences
import org.agent567.android.app.StartupPage
import org.agent567.android.core.auth.InMemoryTokenStore
import org.agent567.android.core.model.ChatRole
import org.agent567.android.data.session.SettingsSessionStore
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.session.SessionStore
import org.agent567.android.domain.session.ToolTrace
import org.agent567.android.domain.workspace.InMemoryLocalWorkspaceRepository
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.session.ChatSession
import org.agent567.android.ui.chat.AssistantSessionButton
import org.agent567.android.ui.chat.ChatScreen
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.navigation.MainTab
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals

@RunWith(AndroidJUnit4::class)
class AssistantSessionButtonTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun navigationLeavesRoomToTapOutsideAndDismiss() {
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                MobileNavigationFrame(
                    selected = MainTab.Programming,
                    onSelect = {},
                    drawer = { Box(Modifier.fillMaxSize().testTag("drawerContent")) },
                ) { open ->
                    Button(onClick = { open?.invoke() }) { Text("展开菜单") }
                }
            }
        }
        rule.onNodeWithText("展开菜单").performClick()
        val drawer = rule.onNodeWithTag("drawerContent")
        val bounds = rule.onRoot().getUnclippedBoundsInRoot()
        val expectedWidth = minOf((bounds.right - bounds.left) * 0.76f, 300.dp)
        drawer.assertIsDisplayed().assertWidthIsEqualTo(expectedWidth)
        rule.onRoot().performTouchInput { click(percentOffset(0.9f, 0.5f)) }
        drawer.assertIsNotDisplayed()
    }

    private fun testApp(settings: MapSettings, store: SessionStore) =
        AppContainer(
            preferences = AppPreferences(settings).withTestLogin().apply {
                updateCheckedForVersion = AppVersion.NAME
                lastUpdateCheckAt = System.currentTimeMillis()
            },
            tokenStore = InMemoryTokenStore(),
            sessionStore = store,
            localWorkspace = InMemoryLocalWorkspaceRepository(),
            loadServiceRoutes = { emptyList() },
        )

    @Test
    fun firstRunRequiresSignInBeforeShowingAnyWorkspaceOrTour() {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings)
        val app = testApp(settings, store)
        app.preferences.welcomed = false
        app.preferences.authToken = null
        try {
            rule.setContent { RootApp(app, pairingInvite = "agent567://pair?invalid", notificationSessionId = "private") }
            rule.waitUntil(5_000) { rule.onAllNodes(hasText(Str.loginAction)).fetchSemanticsNodes().isNotEmpty() }
            rule.onNodeWithText(Str.account).assertIsDisplayed()
            rule.onNodeWithText(Str.password).assertIsDisplayed()
            rule.onNodeWithText(Str.chatPlaceholder).assertDoesNotExist()
            rule.onNodeWithContentDescription(Str.back).assertDoesNotExist()
            rule.onNodeWithText("注册新账号").performScrollTo().performClick()
            rule.onNodeWithText("邮箱地址").performScrollTo().assertIsDisplayed()
            rule.runOnIdle { rule.activity.onBackPressedDispatcher.onBackPressed() }
            rule.onNodeWithText(Str.loginAction).assertIsDisplayed()
            rule.runOnIdle { kotlin.test.assertFalse(app.preferences.welcomed) }
            rule.onNodeWithText("扫码连接电脑").assertDoesNotExist()
            rule.onNodeWithText("以访客身份体验").assertDoesNotExist()
            rule.onNodeWithText(Str.tabDevices).assertDoesNotExist()
            rule.onNodeWithText("从一句话开始").assertDoesNotExist()
            rule.runOnIdle { kotlin.test.assertTrue(store.sessions.value.isEmpty()) }
        } finally { app.close() }
    }

    @Test
    fun firstRunTourVisitsActualDestinationsAndDemoWithoutLeavingAnySession() {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings)
        val app = testApp(settings, store)
        app.preferences.welcomed = false
        fun click(label: String) { rule.onNodeWithText(label).performScrollTo().performClick() }
        try {
            rule.setContent { RootApp(app) }
            rule.waitUntil(5_000) { rule.onAllNodes(hasText("从一句话开始")).fetchSemanticsNodes().isNotEmpty() }
            rule.onNodeWithText("从一句话开始").assertIsDisplayed()
            // Click the highlighted composer through the overlay. It must advance without opening login.
            val phone = rule.onNodeWithText(Str.chatPlaceholder, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
            rule.onRoot().performTouchInput { click(phone.center) }
            rule.onNodeWithText("随时回到助理").assertIsDisplayed()
            rule.onNodeWithText("上一步").performClick()
            rule.onNodeWithText("下一步").performClick()
            rule.onNodeWithText("下一步").performClick()
            click("模拟发送")
            click("拒绝")
            click("下一步")
            val remaining = org.agent567.android.ui.components.TourStep.entries.drop(3)
            for (step in remaining) {
                rule.onNodeWithText(step.title).assertIsDisplayed()
                rule.onNodeWithText(if (step == remaining.last()) "完成" else "下一步").performClick()
            }
            rule.onNodeWithText(Str.chatPlaceholder).assertIsDisplayed()
            rule.onNodeWithText(Str.tabSessions).performClick()
            rule.onNodeWithText(Str.searchSessions).assertIsDisplayed()
            rule.onNodeWithText(Str.tabDevices).performClick()
            rule.onNodeWithContentDescription("打开导航").performClick()
            click(Str.me)
            click(Str.welcomeReplayTitle)
            rule.onNodeWithText("从一句话开始").assertIsDisplayed()
            rule.onNodeWithText("跳过").performClick()
            rule.onNodeWithText(Str.welcomeReplayTitle).performScrollTo().assertIsDisplayed()
            rule.runOnIdle {
                kotlin.test.assertFalse(app.preferences.tourPending)
                kotlin.test.assertTrue(store.sessions.value.isEmpty())
            }
        } finally { app.close() }
    }

    @Test
    fun startupAssistantOpensSelectedThreadEvenAfterAnOrdinaryChatWasLastUsed() {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings)
        val app = testApp(settings, store)
        val assistant = runBlocking {
            val selected = store.createSession("读书笔记", assistantOwnerId = 0)
            store.createSession("旅行计划", assistantOwnerId = 0, createAdditionalAssistant = true)
            store.selectAssistant(0, selected.id)
            app.preferences.lastSessionId = store.createSession("临时问题").id
            selected
        }
        val ordinaryId = app.preferences.lastSessionId
        app.preferences.setStartupPage(StartupPage.Assistant)
        try {
            rule.setContent { RootApp(app) }
            rule.waitUntil(5_000) { rule.onAllNodes(hasContentDescription("切换助理对话")).fetchSemanticsNodes().isNotEmpty() }
            rule.onNodeWithText("读书笔记").assertIsDisplayed()
            rule.onNodeWithText(Str.tabAssistant).assertIsSelected()
            rule.runOnIdle {
                assertEquals(assistant.id, store.selectedAssistant(0)?.id)
                assertEquals(ordinaryId, app.preferences.lastSessionId)
                assertEquals(3, store.sessions.value.size)
            }
        } finally { app.close() }
    }

    @Test
    fun assistantOpensAtTheLatestMessageWithoutFlashingTheEmptyGreeting() = verifyFirstHistoryFrame(assistant = true)

    @Test
    fun recentChatOpensAtTheLatestMessageWithoutFlashingTheEmptyGreeting() = verifyFirstHistoryFrame(assistant = false)

    @Test
    fun longMarkdownReplyIsVisibleFromTheFirstHistoryFrame() =
        verifyFirstHistoryFrame(assistant = false, lastReplyPrefix = "出行前请核对车票、天气和住宿。\n\n".repeat(100))

    @Test
    fun assistantOpensWithLongMarkdownBeforeAnInlineToolAlreadyLaidOut() {
        val prefix = "请核对出发时间和目的地。\n\n".repeat(100) + "准备就绪\n\n"
        verifyFirstHistoryFrame(
            assistant = true,
            lastReplyPrefix = prefix,
            tools = listOf(ToolTrace("completed", "tool", "workspace_project_info", textOffset = prefix.length)),
        )
    }

    @OptIn(ExperimentalTestApi::class)
    private fun verifyFirstHistoryFrame(assistant: Boolean, lastReplyPrefix: String = "", tools: List<ToolTrace> = emptyList()) {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings)
        val ready = CompletableDeferred<Unit>()
        val session = runBlocking {
            store.createSession("行程安排", assistantOwnerId = if (assistant) 0L else null)
        }
        val app = testApp(settings, object : SessionStore by store {
            override fun observeMessages(sessionId: String) = store.observeMessages(sessionId).onStart {
                if (sessionId == session.id) ready.await()
            }
        })
        runBlocking {
            store.replaceMessages(session.id, List(50) { index ->
                val role = if (index % 2 == 0) ChatRole.User else ChatRole.Assistant
                val text = when {
                    role == ChatRole.User -> "行程第 ${index + 1} 天"
                    index == 49 -> "$lastReplyPrefix**行程第 50 天**"
                    else -> "**行程第 ${index + 1} 天**"
                }
                LocalMessage(
                    "q$index", session.id, role, text, MessageStatus.Complete, index.toLong(),
                    toolEvents = if (index == 49) tools else emptyList(),
                )
            })
        }
        try {
            rule.setContent { RootApp(app) }
            rule.waitUntilAtLeastOneExists(hasText(Str.tabDevelopment), 5_000)
            rule.onNodeWithText(Str.tabDevelopment).performClick()
            rule.onNodeWithText(Str.tabAssistant).performClick()
            rule.waitUntilAtLeastOneExists(hasContentDescription("切换助理对话"), 5_000)
            if (!assistant) {
                rule.onNodeWithContentDescription("打开导航").performClick()
                rule.onNodeWithText("行程安排").performScrollTo().performClick()
                rule.waitUntilAtLeastOneExists(hasContentDescription(Str.back), 5_000)
            }
            rule.onNodeWithText("行程安排").assertIsDisplayed()
            rule.onNodeWithText("今天想聊点什么？").assertDoesNotExist()
            rule.mainClock.autoAdvance = false
            ready.complete(Unit)
            rule.waitUntil(5_000) {
                rule.mainClock.advanceTimeByFrame()
                rule.onAllNodes(hasText("行程第", substring = true)).fetchSemanticsNodes().isNotEmpty()
            }
            rule.onNodeWithText("行程第 50 天").assertIsDisplayed()
            rule.onNodeWithText("行程第 1 天").assertIsNotDisplayed()
            if (tools.isNotEmpty()) {
                rule.onNodeWithText("准备就绪").assertExists()
                rule.onNodeWithText("查看项目状态", substring = true, useUnmergedTree = true).assertIsDisplayed()
            }
        } finally {
            rule.mainClock.autoAdvance = true
            ready.complete(Unit)
            app.close()
        }
    }

    @OptIn(ExperimentalTestApi::class)
    @Test
    fun recentChatReturnsToTheOpenAssistantDrawerForBothBackActions() {
        val settings = MapSettings()
        val store = SettingsSessionStore(settings)
        val app = testApp(settings, store)
        runBlocking {
            val session = store.createSession("旅行预算")
            store.upsertMessage(LocalMessage("question", session.id, ChatRole.User, "估算交通费", MessageStatus.Complete, 1))
        }
        try {
            rule.setContent { RootApp(app) }
            rule.waitUntilAtLeastOneExists(hasText(Str.tabAssistant), 5_000)
            rule.onNodeWithText(Str.tabAssistant).performClick()
            rule.waitUntilAtLeastOneExists(hasContentDescription("切换助理对话"), 5_000)
            rule.onNodeWithContentDescription("打开导航").performClick()
            repeat(2) { attempt ->
                rule.onNodeWithText("旅行预算").performScrollTo().assertIsDisplayed().performClick()
                rule.waitUntilAtLeastOneExists(hasText("估算交通费"), 5_000)
                rule.onNodeWithText("旅行预算").assertIsDisplayed()
                if (attempt == 0) rule.runOnIdle { rule.activity.onBackPressedDispatcher.onBackPressed() }
                else rule.onNodeWithContentDescription(Str.back).performClick()
                rule.waitUntilAtLeastOneExists(hasContentDescription("切换助理对话"), 5_000)
                rule.onNodeWithText("旅行预算").assertIsDisplayed()
            }
            rule.runOnIdle { rule.activity.onBackPressedDispatcher.onBackPressed() }
            rule.onNodeWithText("旅行预算").assertIsNotDisplayed()
            rule.onNodeWithContentDescription("切换助理对话").assertIsDisplayed()
        } finally {
            app.close()
        }
    }

    @Test
    fun topBarCreatesRenamesAndSwitchesWhileKeepingOrdinaryNewChatAvailable() {
        val first = ChatSession("first", "旅行", null, null, 1, 1, assistantOwnerId = 7)
        var sessions by mutableStateOf(listOf(first))
        var currentId by mutableStateOf(first.id)
        var ordinaryChats = 0
        rule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    sessionId = currentId, title = sessions.single { it.id == currentId }.title,
                    surface = ChatSurface.Cloud, messages = emptyList(), draft = "", pendingImages = emptyList(),
                    isStreaming = false, models = emptyList(), selectedModel = null, modelPickerOpen = false,
                    chatError = null, onErrorAction = {}, onDismissError = {}, onDraftChange = {},
                    onSend = {}, onStop = {}, onBack = {}, onOpenModelPicker = {}, onCloseModelPicker = {},
                    onSelectModel = {}, onImagesPicked = {}, onRemovePendingImage = {},
                    onNewChat = { ordinaryChats++ },
                    assistantAction = {
                        AssistantSessionButton(
                            currentId = currentId,
                            sessions = sessions,
                            onCreate = { name ->
                                sessions = sessions + first.copy(id = "second", title = name)
                                currentId = "second"
                            },
                            onSelect = { currentId = it },
                            onRename = { id, name ->
                                sessions = sessions.map { if (it.id == id) it.copy(title = name) else it }
                            },
                        )
                    },
                )
            }
        }
        rule.onNodeWithText("旅行").assertIsDisplayed()
        rule.onNodeWithContentDescription("切换助理对话").performClick()
        rule.onNodeWithText(Str.shareDestinationCurrent).assertIsDisplayed()
        rule.onNodeWithText("新建助理对话").performClick()
        rule.onNodeWithText(Str.save).assertIsNotEnabled()
        rule.onNode(hasSetTextAction() and hasAnyAncestor(isDialog())).performTextInput("读书")
        rule.onNodeWithText(Str.save).performClick()
        rule.onNodeWithText("读书").assertIsDisplayed()
        rule.onNodeWithContentDescription("切换助理对话").performClick()
        rule.onNodeWithContentDescription("重命名「读书」").performClick()
        rule.onNode(hasSetTextAction() and hasAnyAncestor(isDialog())).performTextReplacement("阅读")
        rule.onNodeWithText(Str.save).performClick()
        rule.onNodeWithText("阅读").assertIsDisplayed()
        rule.onNodeWithContentDescription("切换助理对话").performClick()
        rule.onNodeWithText("旅行").performScrollTo().performClick()
        rule.onNodeWithText("旅行").assertIsDisplayed()
        rule.onNodeWithContentDescription(Str.newConversation).assertDoesNotExist()
        rule.onNodeWithContentDescription("对话选项").performClick()
        rule.onNodeWithText("新建普通对话").performScrollTo().performClick()
        rule.runOnIdle {
            assertEquals(first.id, currentId)
            assertEquals(1, ordinaryChats)
        }
    }
}
