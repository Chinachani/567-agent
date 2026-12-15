package org.agent567.android.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.runtime.mutableStateOf
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.runner.RunWith
import org.agent567.android.app.StartupPage
import org.agent567.android.app.ThemeMode
import org.agent567.android.domain.device.SessionListItem
import org.agent567.android.domain.device.ConnectChannel
import org.agent567.android.domain.device.DesktopDevice
import org.agent567.android.domain.device.DeviceStatus
import org.agent567.android.domain.error.UiError
import org.agent567.android.ui.connect.DiscoverConnectScreen
import org.agent567.android.ui.connect.NewConversationScreen
import org.agent567.android.ui.i18n.Str
import org.agent567.android.ui.me.MeScreen
import org.agent567.android.ui.me.SettingsSection
import org.agent567.android.ui.me.SettingsScreen
import org.agent567.android.ui.sessions.SessionsScreen
import org.agent567.android.ui.theme.Agent567Theme
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@RunWith(AndroidJUnit4::class)
class MainScreenInteractionsTest {
    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun sessionListSurfacesPendingTasksAndKeepsNewConversationAvailable() {
        var taskCenter = false
        var started = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SessionsScreen(emptyList(), "", 0, {}, {}, {}, { started = true }, { _, _ -> }, {},
                    taskCount = 2, onOpenTaskCenter = { taskCenter = true })
            }
        }
        composeRule.onNodeWithText(Str.taskCenterTitle).performClick()
        assertTrue(taskCenter)
        composeRule.onAllNodesWithText(Str.newConversation).onFirst().performClick()
        assertTrue(started)
    }

    @Test
    fun sessionSearchFindsDraftAndProjectThenClearsWithoutChangingFilter() {
        val query = mutableStateOf("draftlab")
        val draft = SessionListItem(
            "project", "新对话", "", "手机", "刚刚", isCloud = true,
            workspaceProjectName = "DraftLab", draftPreview = "MapEditor",
        )
        val named = draft.copy(id = "named", title = "配色", workspaceProjectName = null, draftPreview = "ColorPicker")
        val remote = draft.copy(id = "remote", isCloud = false, title = "电脑记录", draftPreview = null)
        var refreshed = false
        var opened: SessionListItem? = null
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SessionsScreen(
                    sessions = listOf(draft, named, remote), query = query.value, filterIndex = 2,
                    onQueryChange = { query.value = it }, onFilterChange = {}, onOpenSession = { opened = it },
                    onNewConversation = {}, onRenameSession = { _, _ -> }, onDeleteSession = {},
                    onRefreshSessions = { refreshed = true },
                )
            }
        }
        composeRule.onNodeWithText("MapEditor").assertIsDisplayed()
        composeRule.onNodeWithText("配色").assertDoesNotExist()
        composeRule.runOnIdle { query.value = "  picker  " }
        composeRule.onNodeWithText("配色").performClick()
        assertEquals(named, opened)
        composeRule.onNodeWithContentDescription("清空搜索").performClick()
        composeRule.onNodeWithText("MapEditor").assertIsDisplayed()
        composeRule.onNodeWithText("电脑记录").assertDoesNotExist()
        composeRule.onNodeWithContentDescription(Str.refreshSessions).performClick()
        assertTrue(refreshed)
    }

    @Test
    fun sessionListItemOpensExistingConversation() {
        var opened: SessionListItem? = null
        val item =
            SessionListItem(
                id = "session-1",
                title = "项目检查",
                subtitle = "",
                sourceLabel = Str.filterDesktop,
                timeLabel = "刚刚",
                isCloud = false,
            )
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SessionsScreen(
                    sessions = listOf(item),
                    query = "",
                    filterIndex = 0,
                    onQueryChange = {},
                    onFilterChange = {},
                    onNewConversation = {},
                    onRenameSession = { _, _ -> },
                    onDeleteSession = {},
                    onOpenSession = { opened = it },
                )
            }
        }

        composeRule.onNodeWithText(item.title).performClick()
        assertEquals(item, opened)
    }

    @Test
    fun emptySessionsOffersNewConversationAction() {
        var opened = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SessionsScreen(
                    sessions = emptyList(),
                    query = "",
                    filterIndex = 0,
                    onQueryChange = {},
                    onFilterChange = {},
                    onNewConversation = { opened = true },
                    onRenameSession = { _, _ -> },
                    onDeleteSession = {},
                    onOpenSession = {},
                )
            }
        }

        composeRule.onNodeWithText(Str.newConversation).performClick()
        assertTrue(opened)
    }

    @Test
    fun sessionActionsRenameAndDeleteWithConfirmation() {
        val item =
            SessionListItem(
                id = "session-manage",
                title = "旧标题",
                subtitle = "",
                sourceLabel = Str.filterCloud,
                timeLabel = "刚刚",
                isCloud = true,
            )
        var renamed: Pair<String, String>? = null
        var deletedId: String? = null
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SessionsScreen(
                    sessions = listOf(item),
                    query = "",
                    filterIndex = 0,
                    onQueryChange = {},
                    onFilterChange = {},
                    onOpenSession = {},
                    onNewConversation = {},
                    onRenameSession = { id, title -> renamed = id to title },
                    onDeleteSession = { deletedId = it },
                )
            }
        }

        composeRule.onNodeWithContentDescription(Str.sessionActions).performClick()
        composeRule.onNodeWithText(Str.rename).performClick()
        composeRule.onNodeWithText(Str.sessionName).performTextClearance()
        composeRule.onNodeWithText(Str.sessionName).performTextInput("新标题")
        composeRule.onNodeWithText(Str.save).performClick()
        assertEquals(item.id to "新标题", renamed)

        composeRule.onNodeWithContentDescription(Str.sessionActions).performClick()
        composeRule.onNodeWithText(Str.delete).performClick()
        composeRule.onNodeWithText(Str.deleteSessionConfirm).assertIsDisplayed()
        composeRule.onNodeWithText(Str.delete).performClick()
        assertEquals(item.id, deletedId)
    }

    @Test
    fun sessionDeleteCanSkipConfirmationWhenPreferenceIsDisabled() {
        val item =
            SessionListItem(
                id = "session-direct-delete",
                title = "无需确认",
                subtitle = "",
                sourceLabel = Str.filterDesktop,
                timeLabel = "刚刚",
                isCloud = false,
            )
        var deletedId: String? = null
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SessionsScreen(
                    sessions = listOf(item),
                    query = "",
                    filterIndex = 0,
                    onQueryChange = {},
                    onFilterChange = {},
                    onOpenSession = {},
                    onNewConversation = {},
                    onRenameSession = { _, _ -> },
                    onDeleteSession = { deletedId = it },
                    confirmBeforeDelete = false,
                )
            }
        }

        composeRule.onNodeWithContentDescription(Str.sessionActions).performClick()
        composeRule.onNodeWithText(Str.delete).performClick()
        assertEquals(item.id, deletedId)
        assertEquals(0, composeRule.onAllNodesWithText(Str.deleteSessionConfirm).fetchSemanticsNodes().size)
    }

    @Test
    fun cloudConversationActionIsConnectedToCallback() {
        var started = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                NewConversationScreen(
                    devices = emptyList(),
                    channelIndex = 1,
                    onChannelChange = {},
                    onBack = {},
                    onStartDesktop = {},
                    onStartCloud = { started = true },
                    onConnectDesktop = {},
                )
            }
        }

        composeRule.onNodeWithText(Str.cloudToolsHint).assertIsDisplayed()
        composeRule.onNodeWithText(Str.startConversation).performClick()
        assertTrue(started)
    }

    @Test
    fun profileAppearanceButtonCyclesToNextTheme() {
        var selected: ThemeMode? = null
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                MeScreen(user = null, subscription = null, themeMode = ThemeMode.Light,
                    onlineDeviceCount = 0, onThemeMode = { selected = it })
            }
        }
        composeRule.onNodeWithText(Str.themeLight).performClick()
        assertEquals(ThemeMode.Dark, selected)
    }

    @Test
    fun settingsBehaviorSwitchesCallStateCallbacks() {
        val startup = mutableStateOf(StartupPage.LastSession)
        val rounds = mutableStateOf<Int?>(null)
        val values = mutableListOf<Boolean>()
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SettingsScreen(
                    section = SettingsSection.Behavior,
                    migrationBackupLimitMb = 50,
                    onMigrationBackupLimitMb = {},
                    onExportMigration = { _, _, _ -> },
                    onImportMigration = { _, _, _, _ -> },
                    startupPage = startup.value,
                    motionEnabled = true,
                    inputPredictionEnabled = true,
                    toolRoundLimit = rounds.value,
                    onToolRoundLimit = { rounds.value = it },
                    onStartupPage = { startup.value = it },
                    onMotionEnabled = { values += it },
                    onInputPredictionEnabled = {},
                    onClearLocalData = {},
                    onSendMigration = { _, _, _, _ -> },
                    onBack = {},
                    confirmBeforeDelete = true,
                    onConfirmBeforeDelete = { values += it },
                )
            }
        }

        composeRule.onNodeWithText(Str.startupLastSession).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(Str.startupPage).performScrollTo().performClick()
        composeRule.onNodeWithText(Str.tabAssistant).performScrollTo().performClick()
        composeRule.runOnIdle { assertEquals(StartupPage.Assistant, startup.value) }
        composeRule.onNodeWithText(Str.tabAssistant).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(Str.pageMotion).performScrollTo().performClick()

        assertEquals(listOf(false), values)
        composeRule.onNodeWithText("限制工具调用轮数").performScrollTo().performClick()
        val input = composeRule.onNodeWithText("每次提问最多（轮）")
        input.performTextClearance()
        input.performTextInput("0")
        composeRule.onNodeWithText(Str.save).assertIsNotEnabled()
        input.performTextClearance()
        input.performTextInput("15")
        composeRule.onNodeWithText(Str.save).assertIsEnabled().performClick()
        composeRule.runOnIdle { assertEquals(15, rounds.value) }
        composeRule.onNodeWithText("15 轮").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("限制工具调用轮数").performScrollTo().performClick()
        composeRule.runOnIdle { assertEquals(null, rounds.value) }
    }

    @Test
    fun newConversationKeepsTheInitialComputerUntilTheUserChangesIt() {
        val first = DesktopDevice("desktop-12a345", "工作电脑", "Windows", "", DeviceStatus.Online)
        val second = first.copy(id = "desktop-98b765")
        val devices = mutableStateOf(listOf(first, second))
        val started = mutableListOf<String>()
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                NewConversationScreen(
                    devices = devices.value,
                    channelIndex = 0,
                    onChannelChange = {},
                    onBack = {},
                    onStartDesktop = { started += it },
                    onStartCloud = {},
                    onConnectDesktop = {},
                )
            }
        }
        composeRule.runOnIdle { devices.value = listOf(second, first) }
        composeRule.onNodeWithText(Str.startConversation).performScrollTo().performClick()
        composeRule.runOnIdle {
            assertEquals(listOf(first.id), started)
            devices.value = listOf(second, first.copy(status = DeviceStatus.Offline))
        }
        composeRule.onNodeWithText(Str.startConversation).assertIsNotEnabled()
        composeRule.onNode(hasText("ID 12a345") and hasText(Str.offline)).assertIsNotEnabled()
        composeRule.onNodeWithText(Str.draftHandoffDeviceOffline, substring = true).assertDoesNotExist()
        composeRule.onNodeWithText("ID 98b765", substring = true).performScrollTo().performClick()
        composeRule.runOnIdle { devices.value = listOf(first, second) }
        composeRule.onNodeWithText(Str.startConversation).performScrollTo().performClick()
        composeRule.runOnIdle { assertEquals(listOf(first.id, second.id), started) }
    }

    @Test
    fun migrationUsesSelectedComputerAndDisablesSendWhenItGoesOffline() {
        val first = DesktopDevice("desktop-12a345", "工作电脑", "Windows", "", DeviceStatus.Online)
        val second = first.copy(id = "desktop-98b765")
        val devices = mutableStateOf(listOf(first, second))
        val sent = mutableListOf<String>()
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SettingsScreen(
                    section = SettingsSection.Data,
                    migrationBackupLimitMb = 50,
                    onMigrationBackupLimitMb = {},
                    onExportMigration = { _, _, _ -> },
                    onImportMigration = { _, _, _, _ -> },
                    startupPage = StartupPage.NewChat,
                    motionEnabled = true,
                    inputPredictionEnabled = true,
                    onStartupPage = {},
                    onMotionEnabled = {},
                    onInputPredictionEnabled = {},
                    onClearLocalData = {},
                    devices = devices.value,
                    onSendMigration = { id, _, _, _ -> sent += id },
                    onBack = {},
                    confirmBeforeDelete = true,
                    onConfirmBeforeDelete = {},
                )
            }
        }
        composeRule.onNodeWithText(Str.exportChatHistory).performScrollTo().performClick()
        composeRule.onNodeWithText(Str.migrationPasswordLabel).performScrollTo().performTextInput("test-only")
        composeRule.onNodeWithText(Str.migrationPasswordConfirmLabel).performScrollTo().performTextInput("test-only")
        composeRule.onNodeWithText(Str.migrationSendToDesktop).assertIsNotEnabled()
        composeRule.onNodeWithText("ID 98b765", substring = true).performScrollTo().performClick()
        composeRule.runOnIdle { devices.value = listOf(first) }
        composeRule.onNodeWithText(Str.migrationSendToDesktop).assertIsNotEnabled()
        composeRule.runOnIdle { devices.value = listOf(second, first) }
        composeRule.onNodeWithText(Str.migrationSendToDesktop).performClick()
        composeRule.runOnIdle { assertEquals(listOf(second.id), sent) }
    }

    @Test
    fun settingsClearLocalDataRequiresConfirmationAndCallsCallback() {
        var cleared = false
        var confirmDeletes = true
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SettingsScreen(
                    section = SettingsSection.Data,
                    migrationBackupLimitMb = 50,
                    onMigrationBackupLimitMb = {},
                    onExportMigration = { _, _, _ -> },
                    onImportMigration = { _, _, _, _ -> },
                    startupPage = StartupPage.NewChat,
                    motionEnabled = true,
                    inputPredictionEnabled = true,
                    onStartupPage = {},
                    onMotionEnabled = {},
                    onInputPredictionEnabled = {},
                    onClearLocalData = { cleared = true },
                    onSendMigration = { _, _, _, _ -> },
                    onBack = {},
                    confirmBeforeDelete = true,
                    onConfirmBeforeDelete = { confirmDeletes = it },
                )
            }
        }

        composeRule.onNodeWithText(Str.confirmDeleteSession).performScrollTo().performClick()
        assertEquals(false, confirmDeletes)
        composeRule.onNodeWithText(Str.clearLocalData).performScrollTo().performClick()
        composeRule.onNodeWithText(Str.clearLocalDataTitle).assertIsDisplayed()
        composeRule.onNodeWithText(Str.clearLocalDataAction).performClick()
        assertTrue(cleared)
    }

    @Test
    fun profileAboutRowCallsNavigationCallback() {
        var opened = false
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                MeScreen(user = null, subscription = null, themeMode = ThemeMode.Light,
                    onlineDeviceCount = 0, onOpenAbout = { opened = true })
            }
        }
        composeRule.onNodeWithText(Str.aboutUs).performScrollTo().performClick()
        assertTrue(opened)
    }

    @Test
    fun sessionFilterSelectionCallsStateCallback() {
        var selected = -1
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                SessionsScreen(
                    sessions = emptyList(),
                    query = "",
                    filterIndex = 0,
                    onQueryChange = {},
                    onFilterChange = { selected = it },
                    onOpenSession = {},
                    onNewConversation = {},
                    onRenameSession = { _, _ -> },
                    onDeleteSession = {},
                )
            }
        }

        composeRule.onNodeWithText(Str.filterCloud).performClick()
        assertEquals(2, selected)
    }

    @Test
    fun remoteDiscoverUsesScanActionWithoutExposingConnectionAddress() {
        val device =
            DesktopDevice(
                id = "remote-test",
                name = "Remote Desktop",
                osLabel = "Windows",
                host = "wss://relay.example.test/internal-token",
                status = DeviceStatus.Online,
                channel = ConnectChannel.Remote,
            )
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                DiscoverConnectScreen(
                    devices = listOf(device),
                    channelIndex = 1,
                    onChannelChange = {},
                    onOpenDevice = {},
                    onConnectManual = {},
                    onUseCloud = {},
                )
            }
        }

        composeRule.onNode(hasText(device.name) and hasText(device.osLabel) and hasText(Str.online)).assertIsDisplayed()
        composeRule.onAllNodesWithText(device.host, substring = true).assertCountEquals(0)
        composeRule.onAllNodesWithText("internal-token", substring = true).assertCountEquals(0)
        composeRule.onNodeWithText("添加设备").performClick()
        composeRule.onNodeWithText(Str.welcomeTaskDesktopDesc).performScrollTo().assertIsDisplayed()
        composeRule.onNode(hasText(Str.scanDesktop) and hasClickAction()).performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("internal-token", substring = true).assertCountEquals(0)
    }

    @Test
    fun offlineIdentityWarningStaysWithItsRowWhileAnotherComputerIsOnline() {
        val first = DesktopDevice("desktop-a", "在线电脑", "Windows", "", DeviceStatus.Online)
        val second = first.copy(id = "desktop-b", name = "另一台电脑", status = DeviceStatus.Offline)
        val devices = mutableStateOf(listOf(first, second))
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                DiscoverConnectScreen(
                    devices.value, 0, {}, {}, {}, {},
                    identityWarnings = setOf(second.id),
                    remoteConnecting = true,
                )
            }
        }
        composeRule.onNodeWithText(Str.connectingDesktop).assertDoesNotExist()
        composeRule.onNode(hasText(second.name) and hasText(Str.remoteIdentityReview)).assertIsDisplayed()
        composeRule.runOnIdle { devices.value = listOf(second.copy(status = DeviceStatus.Online), first) }
        composeRule.onNodeWithText(Str.remoteIdentityReview).assertDoesNotExist()
    }

    @Test
    fun sameNameDevicesOpenByIdEvenWhenTheListReorders() {
        val first = DesktopDevice("desktop-12a345", "工作电脑", "Windows", "", DeviceStatus.Online)
        val second = first.copy(id = "desktop-98b765", status = DeviceStatus.Offline)
        val devices = mutableStateOf(listOf(first, second))
        val opened = mutableListOf<String>()
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                DiscoverConnectScreen(
                    devices = devices.value,
                    channelIndex = 2,
                    onChannelChange = {},
                    onOpenDevice = { opened += it },
                    onConnectManual = {},
                    onUseCloud = {},
                )
            }
        }

        composeRule.onAllNodesWithText(first.name).assertCountEquals(2)
        val firstRow = hasText(first.name) and hasText("ID 12a345") and hasClickAction()
        val secondRow = hasText(second.name) and hasText("ID 98b765") and hasClickAction()
        composeRule.onNode(secondRow and hasText(Str.offline)).assertIsDisplayed().performClick()
        composeRule.runOnIdle {
            assertEquals(listOf(second.id), opened)
            devices.value = listOf(second.copy(status = DeviceStatus.Connecting), first)
        }
        composeRule.onNode(secondRow and hasText(Str.draftHandoffDeviceConnecting)).assertIsDisplayed()
        composeRule.onNode(firstRow and hasText(Str.online)).assertIsDisplayed().performClick()
        composeRule.runOnIdle { assertEquals(listOf(second.id, first.id), opened) }
    }

    @Test
    fun discoverCloudAndManualLanActionsUseCallbacks() {
        var cloudOpened = false
        var manualHost: String? = null
        val channelIndex = mutableStateOf(0)
        val connecting = mutableStateOf(false)
        val error = mutableStateOf<UiError?>(null)
        composeRule.setContent {
            Agent567Theme(ThemeMode.Light) {
                DiscoverConnectScreen(
                    devices = emptyList(),
                    channelIndex = channelIndex.value,
                    onChannelChange = { channelIndex.value = it },
                    onOpenDevice = {},
                    onConnectManual = { manualHost = it; connecting.value = true },
                    onUseCloud = { cloudOpened = true },
                    remoteConnecting = connecting.value,
                    error = error.value,
                    onClearError = { error.value = null },
                )
            }
        }

        composeRule.onNodeWithText(Str.noRemoteDevicesHint).assertIsDisplayed()
        composeRule.onNodeWithText("添加设备").performClick()
        composeRule.onNodeWithContentDescription(Str.scanPairingQr).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(Str.connectAction).assertIsNotEnabled()
        composeRule.onNodeWithText(Str.lanAddressHint).performTextInput(" 192.168.1.8 ")
        composeRule.onNodeWithText(Str.connectAction).assertIsEnabled().performScrollTo().assertIsDisplayed().performClick()
        composeRule.runOnIdle { assertEquals("192.168.1.8", manualHost) }
        composeRule.onNode(isDialog()).assertDoesNotExist()
        composeRule.onNodeWithText(Str.connectingDesktop).assertIsDisplayed()
        composeRule.runOnIdle {
            connecting.value = false
            error.value = UiError(Str.remoteConnectFailed, Str.remoteConnectFailedHint)
        }
        composeRule.onNodeWithText(Str.remoteConnectFailed).assertIsDisplayed()
        composeRule.onNodeWithText(Str.close).performClick()
        composeRule.onNodeWithText(Str.remoteConnectFailed).assertDoesNotExist()

        composeRule.onNodeWithText("添加设备").performClick()
        composeRule.onNode(hasText(Str.channelCloud) and isSelectable()).performClick()
        composeRule.onNodeWithText(Str.featureCloudDesc).performScrollTo().assertIsDisplayed()
        composeRule.onNode(hasText(Str.useCloudAi) and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button)).performScrollTo().performClick()
        assertTrue(cloudOpened)
        composeRule.onNode(isDialog()).assertDoesNotExist()
    }
}
