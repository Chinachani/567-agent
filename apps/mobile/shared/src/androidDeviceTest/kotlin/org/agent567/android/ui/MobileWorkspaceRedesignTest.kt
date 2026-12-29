package org.agent567.android.ui

import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import android.view.WindowManager
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.agent567.android.app.ThemeMode
import org.agent567.android.core.api.ApiGroupInfoDto
import org.agent567.android.core.model.ChatRole
import org.agent567.android.ui.components.ModelGroupsScreen
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.domain.session.LocalMessage
import org.agent567.android.domain.session.MessageStatus
import org.agent567.android.domain.workspace.LocalWorkspaceProject
import org.agent567.android.domain.workspace.WorkspaceTemplate
import org.agent567.android.ui.chat.ChatScreen
import org.agent567.android.ui.components.Agent567BottomBar
import org.agent567.android.ui.components.Agent567NavigationRail
import org.agent567.android.ui.components.FeatureGuideDialog
import org.agent567.android.ui.connect.DiscoverConnectScreen
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.navigation.ChatSurface
import org.agent567.android.ui.navigation.MainTab
import org.agent567.android.ui.navigation.PlatformBackHandler
import org.agent567.android.ui.sessions.SessionsScreen
import org.agent567.android.ui.theme.Agent567Theme
import org.junit.Rule
import org.junit.runner.RunWith
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class MobileWorkspaceRedesignTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test fun modelGroupsAreAPageWithPersistentBackAndSaveActions() {
        val groups = (1..12).associate { "分组 $it" to ApiGroupInfoDto("测试分组") }
        var saved: String? = null
        var backs = 0
        composeRule.setContent {
            Agent567Theme(ThemeMode.Dark) {
                Box(Modifier.size(320.dp, 360.dp)) {
                    ModelGroupsScreen(
                        loggedIn = true, availableGroups = groups, activeChatGroup = null, activeImageGroup = null,
                        imageGenEnabled = false, catalogLoading = false, directoryUnavailable = false,
                        onRetryCatalog = {}, onSignIn = {}, onApply = { chat, _, _ -> saved = chat }, onBack = { backs++ },
                    )
                }
            }
        }
        composeRule.onNode(isDialog()).assertDoesNotExist()
        composeRule.onNodeWithText("保存").assertIsNotEnabled()
        composeRule.onNodeWithText("分组 12").performScrollTo().assertIsDisplayed().performClick()
        composeRule.onNodeWithText("保存").assertIsDisplayed().performClick()
        composeRule.onNodeWithContentDescription("返回").assertIsDisplayed().performClick()
        composeRule.runOnIdle {
            assertEquals("分组 12", saved)
            assertEquals(1, backs)
        }
    }

    @Test fun deviceListKeepsAddReachableAndBackClosesItBeforeLeavingThePage() {
        val devices = (1..12).map { index ->
            DesktopDevice("device-$index", "工作电脑 $index", "Linux", "", DeviceStatus.Online)
        }
        var channelIndex by mutableStateOf(0)
        var pageBacks = 0
        var selectedId: String? = null
        composeRule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, 1.5f)) {
                Agent567Theme(ThemeMode.Dark) {
                    PlatformBackHandler(enabled = true) { pageBacks++ }
                    Box(Modifier.size(320.dp, 360.dp)) {
                        DiscoverConnectScreen(
                            devices = devices,
                            channelIndex = channelIndex,
                            onChannelChange = { channelIndex = it },
                            onOpenDevice = { selectedId = it },
                            onConnectManual = {},
                            onUseCloud = {},
                            onBack = { pageBacks++ },
                        )
                    }
                }
            }
        }

        composeRule.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(devices.last().name))
        composeRule.onNodeWithText(devices.last().name).assertIsDisplayed()
        composeRule.onNodeWithText("添加设备").assertIsDisplayed().assertHeightIsAtLeast(48.dp).performClick()
        composeRule.onNode(hasText("扫码连接") and isSelectable()).performScrollTo().performClick()
        composeRule.onNodeWithText(Str.scanDesktop).performScrollTo().assertIsDisplayed()
        Espresso.pressBack()
        composeRule.onNode(isDialog()).assertDoesNotExist()
        composeRule.runOnIdle { assertEquals(0, pageBacks) }
        composeRule.onNodeWithText(devices.last().name).assertIsDisplayed().performClick()
        composeRule.runOnIdle { assertEquals(devices.last().id, selectedId) }
        composeRule.onNodeWithContentDescription(Str.back).performClick()
        composeRule.runOnIdle { assertEquals(1, pageBacks) }
    }

    @Test fun smallScreenWithLargeTextCanStartWriteAndSendAConversation() {
        var page by mutableStateOf("sessions")
        var draft by mutableStateOf("")
        var sent by mutableStateOf("")
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().runOnMainSync {
            composeRule.activity.enableEdgeToEdge()
            composeRule.activity.window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        composeRule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, 1.5f)) {
                Agent567Theme(ThemeMode.Dark) {
                    Box(Modifier.fillMaxSize()) {
                        if (page == "sessions") SessionsScreen(emptyList(), "", 0, {}, {}, {},
                            onNewConversation = { page = "chat" }, onRenameSession = { _, _ -> }, onDeleteSession = {})
                        else ChatScreen(
                            title = "Small screen conversation", surface = ChatSurface.Desktop,
                            messages = if (sent.isEmpty()) emptyList() else listOf(LocalMessage(
                                id = "sent", sessionId = "test", role = ChatRole.User,
                                content = sent, status = MessageStatus.Complete, createdAtEpochMs = 1)),
                            draft = draft, pendingImages = emptyList(), isStreaming = false,
                            models = emptyList(), selectedModel = null, modelPickerOpen = false, chatError = null,
                            onDraftChange = { draft = it }, onSend = { sent = draft; draft = "" }, onStop = {}, onBack = { page = "sessions" },
                            onOpenModelPicker = {}, onCloseModelPicker = {}, onSelectModel = {}, onErrorAction = {},
                            onDismissError = {}, onImagesPicked = {}, onRemovePendingImage = {},
                        )
                    }
                }
            }
        }
        composeRule.onAllNodesWithText(Str.newConversation).onFirst().performClick()
        composeRule.onNode(hasSetTextAction()).performTextInput("A task from the phone")
        composeRule.onNodeWithContentDescription(Str.attach).assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithContentDescription(Str.send).assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp).performClick()
        composeRule.waitUntil(5_000) { composeRule.onNodeWithText("A task from the phone").isDisplayed() }
        val instrumentation = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
        java.io.File(instrumentation.targetContext.getExternalFilesDir(null), "large-text-semantics.txt").writeText(composeRule.onRoot(useUnmergedTree = true).printToString())
        java.io.File(instrumentation.targetContext.getExternalFilesDir(null), "large-text-after-send.png").outputStream().use {
            checkNotNull(instrumentation.uiAutomation.takeScreenshot()).compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
        composeRule.onNodeWithText("A task from the phone").assertIsDisplayed()
        composeRule.runOnIdle { assertEquals("A task from the phone", sent); assertEquals("", draft) }
    }

    @Test fun systemIconsFollowTheAppThemeAndRestoreWhenItCloses() {
        var theme by mutableStateOf(ThemeMode.Light)
        var showing by mutableStateOf(true)
        val controller = androidx.core.view.WindowCompat.getInsetsController(composeRule.activity.window, composeRule.activity.window.decorView)
        var originalLightStatus = false
        composeRule.runOnUiThread { originalLightStatus = controller.isAppearanceLightStatusBars }
        composeRule.setContent { if (showing) Agent567Theme(theme) { androidx.compose.material3.Text("Theme") } }
        composeRule.runOnIdle { assertEquals(true, controller.isAppearanceLightStatusBars); theme = ThemeMode.Dark }
        composeRule.runOnIdle { assertEquals(false, controller.isAppearanceLightStatusBars); showing = false }
        composeRule.runOnIdle { assertEquals(originalLightStatus, controller.isAppearanceLightStatusBars) }
    }

    @Test fun populatedSessionListKeepsTheNewConversationEntry() {
        var opened = 0
        val session = SessionListItem("session", "Existing task", "", Str.filterCloud, "now", true)
        composeRule.setContent { Agent567Theme(ThemeMode.Light) {
            SessionsScreen(listOf(session), "", 0, {}, {}, {}, { opened++ }, { _, _ -> }, {})
        } }
        composeRule.onNodeWithText(session.title).assertIsDisplayed()
        composeRule.onNodeWithText(Str.newConversation).performClick()
        assertEquals(1, opened)
    }

    @Test fun chatCanChooseSwitchAndUnbindProjectsBeforeExplicitlyOpeningTheWorkspace() {
        var openedWorkspace = false
        val projects = listOf(
            LocalWorkspaceProject("web", "网页", WorkspaceTemplate.Html, 1, 1),
            LocalWorkspaceProject("api", "服务端", WorkspaceTemplate.Node, 2, 2),
        )
        var selected by mutableStateOf<String?>(null)
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                ChatScreen(
                    title = "手机对话",
                    surface = ChatSurface.Cloud,
                    messages = emptyList(),
                    draft = "",
                    pendingImages = emptyList(),
                    isStreaming = false,
                    models = emptyList(),
                    selectedModel = null,
                    modelPickerOpen = false,
                    chatError = null,
                    onDraftChange = {},
                    onSend = {},
                    onStop = {},
                    onBack = {},
                    onOpenModelPicker = {},
                    onCloseModelPicker = {},
                    onSelectModel = {},
                    onErrorAction = {},
                    onDismissError = {},
                    onImagesPicked = {},
                    onRemovePendingImage = {},
                    workspaceProjects = projects,
                    workspaceProject = projects.firstOrNull { it.id == selected },
                    onSelectProject = { selected = it },
                    onOpenWorkspace = { openedWorkspace = true },
                )
            }
        }

        fun openPicker() {
            composeRule.onNodeWithContentDescription("对话选项").performClick()
            composeRule.onNodeWithText("绑定项目").performScrollTo().performClick()
        }
        fun option(label: String): SemanticsNodeInteraction {
            composeRule.onNode(hasScrollToIndexAction() and hasAnyAncestor(isDialog())).performScrollToNode(hasText(label))
            return composeRule.onNode(hasText(label) and hasAnyAncestor(isDialog())).assertIsDisplayed()
        }
        openPicker()
        option("不绑定项目").assertIsSelected()
        option("网页").performClick()
        composeRule.runOnIdle { assertEquals("web", selected) }
        composeRule.onNodeWithText("网页").assertIsDisplayed()
        composeRule.onNodeWithText("输入 @ 选择项目文件").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("切换绑定项目，当前为网页").assertIsDisplayed().performClick()
        option("网页").assertIsSelected()
        option("服务端").performClick()
        composeRule.runOnIdle { assertEquals("api", selected) }
        composeRule.onNodeWithText("服务端").assertIsDisplayed()
        openPicker()
        option("不绑定项目").performClick()
        composeRule.onNodeWithText("今天想聊点什么？").assertIsDisplayed()
        composeRule.onNodeWithText("输入 @ 选择项目文件").assertDoesNotExist()
        composeRule.runOnIdle {
            assertEquals(null, selected)
            assertEquals(false, openedWorkspace)
        }
        openPicker()
        composeRule.onNodeWithText("打开工作台").performClick()
        composeRule.runOnIdle { assertEquals(true, openedWorkspace) }
    }

    @Test fun bottomNavigationExposesOneSelectedDestinationWithAndWithoutLabels() {
        var labels by mutableStateOf(true)
        var selected by mutableStateOf(MainTab.Devices)
        composeRule.setContent { Agent567Theme(ThemeMode.Light) {
            Agent567BottomBar(selected, { selected = it }, showLabels = labels)
        } }
        composeRule.onNodeWithText(Str.tabAssistant).performClick().assertIsSelected()
        assertEquals(MainTab.Assistant, selected)
        composeRule.onNodeWithText(Str.tabSessions).performClick().assertIsSelected()
        assertEquals(MainTab.Sessions, selected)
        composeRule.runOnIdle { labels = false }
        composeRule.onNodeWithContentDescription(Str.tabDevelopment).performClick().assertIsSelected()
        assertEquals(MainTab.Programming, selected)
        composeRule.onNodeWithContentDescription(Str.tabDevices).performClick().assertIsSelected()
    }

    @Test fun rotatingAPhoneKeepsBottomTabsAndResizingATabletPreservesSelection() {
        var window by mutableStateOf(DpSize(360.dp, 800.dp))
        var selected by mutableStateOf(MainTab.Assistant)
        composeRule.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(window)) {
                Agent567Theme(ThemeMode.Light) {
                    MobileNavigationFrame(selected, { selected = it }) {}
                }
            }
        }

        fun assertBottomTabs() {
            val first = composeRule.onNodeWithText(Str.tabAssistant).assertIsDisplayed().getUnclippedBoundsInRoot()
            val last = composeRule.onNodeWithText(Str.tabDevices).assertIsDisplayed().getUnclippedBoundsInRoot()
            assertTrue(first.right < last.left && first.bottom > last.top, "Expected horizontal tabs at $window")
        }

        assertBottomTabs()
        composeRule.runOnIdle { window = DpSize(800.dp, 360.dp) }
        assertBottomTabs()
        composeRule.onNodeWithText(Str.tabSessions).performClick().assertIsSelected()

        composeRule.runOnIdle { window = DpSize(960.dp, 720.dp) }
        val first = composeRule.onNodeWithText(Str.tabAssistant).assertIsDisplayed().getUnclippedBoundsInRoot()
        val last = composeRule.onNodeWithText(Str.tabDevices).assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(first.bottom < last.top, "Expected a side rail at $window")
        composeRule.onNodeWithText(Str.tabSessions).assertIsSelected()

        composeRule.runOnIdle { window = DpSize(480.dp, 720.dp) }
        assertBottomTabs()
        composeRule.onNodeWithText(Str.tabSessions).assertIsSelected()
    }

    @Test fun tabletNavigationRailExposesTheSameCoreDestinations() {
        var selected by mutableStateOf(MainTab.Devices)
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                Agent567NavigationRail(
                    selected = selected,
                    onSelect = { selected = it },
                )
            }
        }
        composeRule.onNodeWithText(Str.tabSessions).performScrollTo().performClick()
        composeRule.runOnIdle { assertEquals(MainTab.Sessions, selected) }
        composeRule.onNodeWithText(Str.tabAssistant).performScrollTo().performClick()
        composeRule.runOnIdle { assertEquals(MainTab.Assistant, selected) }
        composeRule.onNodeWithText(Str.tabDevelopment).performScrollTo().performClick()
        composeRule.runOnIdle { assertEquals(MainTab.Programming, selected) }
        composeRule.onNodeWithText(Str.tabDevices).performScrollTo().performClick().assertIsSelected()
    }

    @Test fun guideHasFullRowTopicsAndReadableSteps() {
        composeRule.setContent { Agent567Theme(ThemeMode.Dark) { FeatureGuideDialog {} } }
        composeRule.onNodeWithText("直接在手机对话").assertIsDisplayed()
        composeRule.onNodeWithText("从左侧菜单进入「模型分组」", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("随时回到「助理」继续这段对话", substring = true).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("从侧栏的「会话记录」继续", substring = true).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("远程控制与输入").performScrollTo().performClick()
        composeRule.onNodeWithText("在电脑确认共享画面，远程输入需单独开启并同意系统授权。").performScrollTo().assertIsDisplayed()
    }
}
